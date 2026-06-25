/**
 * ============================================================
 * ★★★ Agent 工具调用循环（本项目灵魂）★★★
 * ============================================================
 * 模型决定调哪个工具 → 我们执行 → 结果回灌 → 循环，直到给出最终答案。
 * 本版接入：用户归属、模型选择、三层额度(每步入账)。
 * ============================================================
 */
import { chat, chatStreamTools } from "../infra/llm";
import { config } from "../config";
import { toolSchemas, execTool } from "../tools";
import { addMessage, addMessages } from "../repositories/message.repo";
import { recordUsage } from "../repositories/usage.repo";
import { maybeSetTitle, touchConversation, setConversationModel } from "../repositories/conversation.repo";
import { loadHistory, withSystem, invalidateHistory } from "./context";
import { ensureOwned } from "./conversation.service";
import { checkQuota, reserveQuota, settleQuota, estimateTokens } from "./quota.service";
import { resolveModel } from "./model.service";
import { loadAccount, assertModelAllowed } from "./account.service";
import { moderate, BLOCKED_OUTPUT_MESSAGE, createModeratedSink } from "./moderation";
import { abortOnClientClose } from "../utils/sse";
import { Errors } from "../errors";
import { logger } from "../logger";
import type { Response } from "express";

interface TraceItem {
  tool: string;
  args: unknown;
  result: unknown;
}

/** 达到步数/额度上限时给用户的兜底文案。 */
const AGENT_EXHAUSTED_MESSAGE =
  "未能在限定步数/额度内得到结果（可能是联网搜索未返回有效内容）。请把问题问得更具体，或稍后再试。";

/**
 * 带护栏地执行一次工具调用：
 *  - 重复调用检测：同一工具+参数已调过 → 不再执行，回个提示，阻止模型反复打转(如搜索空结果重搜)。
 *  - 扇出上限：超过每步上限的调用不真正执行，回 stub(仍占位返回，保证每个 tool_call_id 都有响应)。
 */
export async function execGuarded(
  seen: Set<string>,
  index: number,
  name: string,
  args: Record<string, any>,
): Promise<unknown> {
  if (index >= config.agentMaxToolCalls) {
    return { skipped: "本步工具调用数超过上限，未执行；请减少一次性调用的工具数量。" };
  }
  const sig = `${name}:${JSON.stringify(args ?? {})}`;
  if (seen.has(sig)) {
    return { note: "已用相同参数调用过该工具，结果同上。请勿重复调用；若信息不足，请直接基于现有信息回答用户，或如实说明无法获取。" };
  }
  seen.add(sig);
  return execTool(name, args);
}

export async function runAgent(userId: string, conversationId: string, content: string, reqModel?: string) {
  const conv = await ensureOwned(userId, conversationId);
  const account = await loadAccount(userId);
  await checkQuota(account);

  // 输入审核（fail-closed）
  const inMod = await moderate(content, "input", { userId, conversationId });
  if (!inMod.ok) throw Errors.contentBlocked();

  const provider = await resolveModel(reqModel, conv.model);
  assertModelAllowed(account, provider.name);

  const messages: any[] = withSystem(await loadHistory(conversationId));
  messages.push({ role: "user", content });
  await addMessage(conversationId, { role: "user", content });

  const trace: TraceItem[] = [];
  const seen = new Set<string>(); // 工具调用去重(防打转)
  let spentTokens = 0; // 整轮累计 token(成本封顶)

  for (let step = 1; step <= config.agentMaxSteps; step++) {
    if (spentTokens >= config.agentMaxTokens) break; // 整轮 token 超限 → 收口

    // 每一步都原子预扣 + 真实用量对账（关闭并发竞态）
    const reservation = await reserveQuota(account, estimateTokens(messages));
    let resp: any;
    let stepTokens = 0;
    try {
      resp = await chat({ messages, model: provider.name, baseUrl: provider.baseUrl, apiKey: provider.apiKey, tools: toolSchemas });
      const usage = resp.usage as any;
      stepTokens = usage?.total_tokens ?? reservation.est;
      await recordUsage(conversationId, provider.name, usage ?? ({ total_tokens: stepTokens } as any), userId, account.id);
    } finally {
      await settleQuota(reservation, stepTokens);
    }
    spentTokens += stepTokens;

    const msg = resp.choices[0]?.message;
    const toolCalls = msg?.tool_calls;

    // 模型给出最终答案
    if (!toolCalls || toolCalls.length === 0) {
      const raw = msg?.content ?? "";
      // 最终输出审核
      const outMod = await moderate(raw, "output", { userId, conversationId });
      const reply = outMod.ok ? raw : BLOCKED_OUTPUT_MESSAGE;
      const saved = await addMessage(conversationId, { role: "assistant", content: reply });
      await finalize(conversationId, content, provider.name);
      return { messageId: saved.id, reply, model: provider.name, steps: step, trace, usage: resp.usage };
    }

    // 模型要求调用工具：先存"发起调用"消息
    messages.push(msg);
    await addMessage(conversationId, {
      role: "assistant",
      content: msg?.content ?? null,
      tool_calls: toolCalls as any,
    });

    // 并行执行(带护栏：去重 + 扇出上限)；每个 tool_call_id 都必须有响应
    const results = await Promise.all(
      (toolCalls as any[]).map(async (call: any, i: number) => {
        let args: Record<string, any> = {};
        try {
          args = JSON.parse(call.function.arguments || "{}");
        } catch {
          args = {};
        }
        const out = await execGuarded(seen, i, call.function.name, args);
        trace.push({ tool: call.function.name, args, result: out });
        logger.info({ tool: call.function.name, step }, "Agent 调用工具");
        return { role: "tool" as const, tool_call_id: call.id, content: JSON.stringify(out) };
      }),
    );

    for (const r of results) {
      messages.push(r);
      await addMessage(conversationId, { role: "tool", content: r.content, tool_call_id: r.tool_call_id });
    }
  }

  const saved = await addMessage(conversationId, { role: "assistant", content: AGENT_EXHAUSTED_MESSAGE });
  await finalize(conversationId, content, provider.name);
  return {
    messageId: saved.id,
    reply: AGENT_EXHAUSTED_MESSAGE,
    model: provider.name,
    steps: config.agentMaxSteps,
    trace,
    usage: undefined,
  };
}

async function finalize(conversationId: string, firstUserText: string, model: string) {
  await setConversationModel(conversationId, model);
  await touchConversation(conversationId);
  await maybeSetTitle(conversationId, firstUserText);
  await invalidateHistory(conversationId);
}

/**
 * 流式 Agent：把"思考/工具调用过程"实时推给前端。
 * SSE 事件：
 *   step        {tool, args}     — 开始调用某工具
 *   tool_result {tool, ok, preview} — 工具返回
 *   delta       {text}           — 最终答案文本(分块)
 *   done        {messageId}
 *   error       {code, message}
 */
export async function runAgentStream(
  userId: string,
  conversationId: string,
  content: string,
  reqModel: string | undefined,
  res: Response,
) {
  const conv = await ensureOwned(userId, conversationId);
  const account = await loadAccount(userId);
  await checkQuota(account);

  const inMod = await moderate(content, "input", { userId, conversationId });
  if (!inMod.ok) throw Errors.contentBlocked();

  const provider = await resolveModel(reqModel, conv.model);
  assertModelAllowed(account, provider.name);

  const messages: any[] = withSystem(await loadHistory(conversationId));
  messages.push({ role: "user", content });
  await addMessage(conversationId, { role: "user", content });

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  // 客户端断开 → 主动中止：停止后续步骤、并中断进行中的上游调用
  const { signal, done } = abortOnClientClose(res);
  const seen = new Set<string>(); // 工具调用去重(防打转)
  let spentTokens = 0; // 整轮累计 token(成本封顶)

  try {
    for (let step = 1; step <= config.agentMaxSteps; step++) {
      if (signal.aborted) break; // 客户端已断开 → 不再发起新一步(止损)
      if (spentTokens >= config.agentMaxTokens) break; // 整轮 token 超限 → 收口
      // 每一步原子预扣 + 真实用量对账（关闭并发竞态）
      const reservation = await reserveQuota(account, estimateTokens(messages));

      // 真流式：边流边审边发。文本增量经审核漏斗逐字下发；tool_calls 增量在底层拼装，
      // 流结束时一次性给出。最终答案不再“整段生成完再 slice”，首字延迟≈普通对话。
      const sink = createModeratedSink(send, { userId, conversationId });
      let toolCalls: any[] | undefined;
      let usage: any;
      let stepTokens = 0;
      try {
        for await (const ev of chatStreamTools({
          messages,
          model: provider.name,
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey,
          tools: toolSchemas,
          signal,
        })) {
          if (ev.contentDelta) await sink.push(ev.contentDelta);
          if (ev.final) {
            toolCalls = ev.toolCalls;
            usage = ev.usage;
          }
        }
        stepTokens = usage?.total_tokens ?? reservation.est;
        await recordUsage(conversationId, provider.name, usage ?? ({ total_tokens: stepTokens } as any), userId, account.id);
      } finally {
        await settleQuota(reservation, stepTokens);
      }
      spentTokens += stepTokens;
      await sink.end(); // 冲刷残留 + 聚合写一条审计

      // 本步输出被审核拦截 → 作为最终答复收口（与普通流式对话口径一致）
      if (sink.blocked) {
        const saved = await addMessage(conversationId, { role: "assistant", content: BLOCKED_OUTPUT_MESSAGE });
        await finalize(conversationId, content, provider.name);
        send("error", { code: "CONTENT_BLOCKED", message: "生成内容不合规，已中断" });
        send("done", { messageId: saved.id });
        return;
      }

      // 无工具调用 → 最终答案（已逐字真流式下发，无需再 slice）
      if (!toolCalls || toolCalls.length === 0) {
        const saved = await addMessage(conversationId, { role: "assistant", content: sink.full });
        await finalize(conversationId, content, provider.name);
        send("done", { messageId: saved.id });
        return;
      }

      // 有工具调用：assistant 消息可能含前导文本(sink.full，已下发)+ tool_calls
      const preamble = sink.full || null;
      messages.push({ role: "assistant", content: preamble, tool_calls: toolCalls as any });

      // 并行执行工具(带护栏：去重 + 扇出上限)；每个 tool_call_id 都必须有响应
      const toolMsgs = await Promise.all(
        (toolCalls as any[]).map(async (call: any, i: number) => {
          let args: Record<string, any> = {};
          try {
            args = JSON.parse(call.function.arguments || "{}");
          } catch {
            args = {};
          }
          send("step", { tool: call.function.name, args }); // 实时：开始调用
          const out: any = await execGuarded(seen, i, call.function.name, args); // 护栏：去重 + 扇出上限
          send("tool_result", { tool: call.function.name, ok: !out?.error, preview: previewOf(out) });
          logger.info({ tool: call.function.name, step }, "Agent(stream) 调用工具");
          return { role: "tool" as const, tool_call_id: call.id, content: JSON.stringify(out) };
        }),
      );
      for (const r of toolMsgs) messages.push(r);

      // 批量入库：assistant(tool_calls) + 各 tool 结果，一次往返替代逐条 await
      await addMessages(conversationId, [
        { role: "assistant", content: preamble, tool_calls: toolCalls as any },
        ...toolMsgs.map((r) => ({ role: "tool" as const, content: r.content, tool_call_id: r.tool_call_id })),
      ]);
    }
    // 达到步数/额度上限(或客户端已断开)
    const fallback = AGENT_EXHAUSTED_MESSAGE;
    send("delta", { text: fallback });
    const saved = await addMessage(conversationId, { role: "assistant", content: fallback });
    await finalize(conversationId, content, provider.name);
    send("done", { messageId: saved.id });
  } catch (err: any) {
    if (!res.writableEnded && !res.destroyed) send("error", { code: "LLM_ERROR", message: "生成失败，请重试" });
  } finally {
    done();
    res.end();
  }
}

// 工具结果摘要(给前端展示，避免过长)
function previewOf(out: any): string {
  try {
    const s = typeof out === "string" ? out : JSON.stringify(out);
    return s.length > 160 ? s.slice(0, 160) + "…" : s;
  } catch {
    return "";
  }
}
