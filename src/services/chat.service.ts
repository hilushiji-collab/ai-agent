/**
 * ============================================================
 * 普通对话（非流式 + 流式）
 * ============================================================
 * 在原基础上接入：用户归属、模型选择、三层额度(校验+入账)。
 * ============================================================
 */
import { chat, chatStream, llmErrorMessage } from "../infra/llm";
import {
  addMessage,
  getMessage,
  deleteMessagesAfter,
  updateMessageContent,
} from "../repositories/message.repo";
import { recordUsage } from "../repositories/usage.repo";
import { maybeSetTitle, touchConversation, setConversationModel } from "../repositories/conversation.repo";
import { loadHistory, withSystem, invalidateHistory } from "./context";
import { ensureOwned } from "./conversation.service";
import { checkQuota, reserveQuota, settleQuota, estimateTokens } from "./quota.service";
import { resolveModel } from "./model.service";
import { loadAccount, assertModelAllowed } from "./account.service";
import { moderate, pipeModeratedStream, BLOCKED_OUTPUT_MESSAGE } from "./moderation";
import { buildUserContent, estimateImageTokens } from "./vision";
import { retrieveContext } from "./rag";
import { abortOnClientClose } from "../utils/sse";
import { Errors } from "../errors";
import type { Response } from "express";

/** 非流式对话。 */
export async function sendMessage(
  userId: string,
  conversationId: string,
  content: string,
  reqModel?: string,
  knowledgeBaseId?: string,
  images?: string[],
) {
  const conv = await ensureOwned(userId, conversationId);
  const account = await loadAccount(userId);
  await checkQuota(account); // 套餐三层额度预检（任一超限抛 402）

  // 输入审核（fail-closed）：违规直接拦截，不进入模型（图片仅审文字部分）
  const inMod = await moderate(content, "input", { userId, conversationId });
  if (!inMod.ok) throw Errors.contentBlocked();

  const provider = await resolveModel(reqModel, conv.model); // {name, baseUrl, apiKey}
  assertModelAllowed(account, provider.name); // 套餐功能门控(F-B2)

  const messages: any[] = withSystem(await loadHistory(conversationId));
  // RAG：挂载知识库时检索并注入上下文
  if (knowledgeBaseId) {
    const ctx = await retrieveContext(account.id, knowledgeBaseId, content);
    if (ctx) messages.push({ role: "system", content: ctx.contextText });
  }
  // 图像识别：有图 → 当轮拼图文数组(vision)；无图 → 纯文本(零回归)
  messages.push({ role: "user", content: buildUserContent(content, images) });

  // 原子预扣额度(关闭并发竞态)；结束后按真实 token 对账（图片按估值加扣）
  const reservation = await reserveQuota(account, estimateTokens(messages) + estimateImageTokens(images));
  let actualTokens = 0;
  try {
    const resp = await chat({ messages, model: provider.name, baseUrl: provider.baseUrl, apiKey: provider.apiKey });
    const raw = resp.choices[0]?.message?.content ?? "";

    // 输出审核：违规则替换为合规提示
    const outMod = await moderate(raw, "output", { userId, conversationId });
    const reply = outMod.ok ? raw : BLOCKED_OUTPUT_MESSAGE;

    await addMessage(conversationId, { role: "user", content });
    const saved = await addMessage(conversationId, { role: "assistant", content: reply });

    // 精确计量：优先用上游真实 usage，缺失才估算(不再 0 计费)
    const usage = resp.usage as any;
    actualTokens = usage?.total_tokens ?? Math.ceil((content.length + raw.length) / 1.5);
    await recordUsage(conversationId, provider.name, usage ?? ({ total_tokens: actualTokens } as any), userId, account.id);

    await setConversationModel(conversationId, provider.name);
    await touchConversation(conversationId);
    await maybeSetTitle(conversationId, content);
    await invalidateHistory(conversationId);

    return { messageId: saved.id, reply, usage };
  } finally {
    await settleQuota(reservation, actualTokens);
  }
}

/** 流式对话（SSE）。 */
export async function streamMessage(
  userId: string,
  conversationId: string,
  content: string,
  reqModel: string | undefined,
  res: Response,
  knowledgeBaseId?: string,
  images?: string[],
) {
  const conv = await ensureOwned(userId, conversationId);
  const account = await loadAccount(userId);
  await checkQuota(account);

  // 输入审核（在 writeHead 之前，便于以普通 JSON 返回 400；图片仅审文字部分）
  const inMod = await moderate(content, "input", { userId, conversationId });
  if (!inMod.ok) throw Errors.contentBlocked();

  const provider = await resolveModel(reqModel, conv.model);
  assertModelAllowed(account, provider.name);

  // RAG：检索在 writeHead 之前完成
  let ragContext: string | null = null;
  if (knowledgeBaseId) {
    const ctx = await retrieveContext(account.id, knowledgeBaseId, content);
    ragContext = ctx?.contextText ?? null;
  }

  const messages: any[] = withSystem(await loadHistory(conversationId));
  if (ragContext) messages.push({ role: "system", content: ragContext });
  // 图像识别：有图 → 当轮拼图文数组(vision，校验在 writeHead 之前可干净 400)；无图 → 纯文本
  messages.push({ role: "user", content: buildUserContent(content, images) });

  // 原子预扣额度——放在 writeHead 之前，超限可干净返回 402(而非污染已开始的 SSE)；图片按估值加扣
  const imageTokens = estimateImageTokens(images);
  const reservation = await reserveQuota(account, estimateTokens(messages) + imageTokens);
  const inputTokensEst = estimateTokens(messages, 0) + imageTokens; // 仅输入(上游一旦处理即计 prompt)

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (event: string, data: unknown) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  // 客户端断开 → 主动中止上游(不再继续烧 token)
  const { signal, done } = abortOnClientClose(res);
  let actualTokens = 0;
  const progress = { full: "", usage: undefined as any }; // 抛错也能读到已消耗
  try {
    const iter = chatStream({ messages, model: provider.name, baseUrl: provider.baseUrl, apiKey: provider.apiKey, signal });
    // 流式分段审核：逐段审核后才下发；同时拿到真实 usage
    const { full, blocked, usage } = await pipeModeratedStream(iter, send, { userId, conversationId }, progress);

    const stored = blocked ? BLOCKED_OUTPUT_MESSAGE : full;
    await addMessage(conversationId, { role: "user", content });
    const saved = await addMessage(conversationId, { role: "assistant", content: stored });

    // 精确计量：优先用上游真实 usage，缺失才估算
    actualTokens = usage?.total_tokens ?? Math.ceil((content.length + full.length) / 1.5);
    await recordUsage(conversationId, provider.name, usage ?? ({ total_tokens: actualTokens } as any), userId, account.id);

    await setConversationModel(conversationId, provider.name);
    await touchConversation(conversationId);
    await maybeSetTitle(conversationId, content);
    await invalidateHistory(conversationId);

    if (blocked) send("error", { code: "CONTENT_BLOCKED", message: "生成内容不合规，已中断" });
    send("done", { messageId: saved.id });
  } catch (err) {
    // 失败/中断：按"已消耗"计费，杜绝"断开/触发错误=免费"(成本泄漏)。
    // 收到过部分输出 → 计 输入+已下发；完全无产出 → 计 0(纯失败不冤枉用户)。
    actualTokens = settleOnInterrupt(progress, inputTokensEst);
    safeSend(res, "error", { code: "LLM_ERROR", message: llmErrorMessage(err) });
  } finally {
    done(); // 标记正常收尾，避免 res.end() 触发误取消
    await settleQuota(reservation, actualTokens); // 按真实用量对账
    res.end();
  }
}

/** 中断计费口径：有真实 usage 用之；收到过输出 → 输入+已收输出；否则 0。 */
function settleOnInterrupt(progress: { full: string; usage?: any }, inputTokensEst: number): number {
  if (progress.usage?.total_tokens) return progress.usage.total_tokens;
  if (progress.full) return inputTokensEst + Math.ceil(progress.full.length / 1.5);
  return 0;
}

/** 向可能已断开的连接发事件：socket 已销毁时静默忽略(避免二次抛错)。 */
function safeSend(res: Response, event: string, data: unknown) {
  try {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {}
}

/**
 * 重发 / 重新生成（流式）。
 * 语义：以某条 user 消息为起点 → 删除其之后的所有消息 → (可选)编辑该消息 → 重新生成回复。
 *   - "编辑重发"：传 newContent
 *   - "重新生成"：不传 newContent（前端用该回复对应的上一条 user 消息 id 调用）
 */
export async function resendStream(
  userId: string,
  conversationId: string,
  messageId: string,
  newContent: string | undefined,
  reqModel: string | undefined,
  res: Response,
) {
  const conv = await ensureOwned(userId, conversationId);
  const account = await loadAccount(userId);
  await checkQuota(account);
  const provider = await resolveModel(reqModel, conv.model);
  assertModelAllowed(account, provider.name);

  // 校验目标必须是本会话内的一条 user 消息
  const target = await getMessage(messageId, conversationId);
  if (!target || target.role !== "user") {
    res.status(400).json({ error: { code: "BAD_REQUEST", message: "只能对用户消息进行重发" } });
    return;
  }

  // 输入审核（编辑后的内容 or 原内容）；违规则在截断前拦截
  const effectiveContent = newContent?.trim() || target.content || "";
  const inMod = await moderate(effectiveContent, "input", { userId, conversationId });
  if (!inMod.ok) throw Errors.contentBlocked();

  // 截断该消息之后的所有消息；如编辑则更新内容
  await deleteMessagesAfter(conversationId, messageId);
  if (newContent && newContent.trim() && newContent !== target.content) {
    await updateMessageContent(messageId, newContent.trim());
  }
  await invalidateHistory(conversationId);

  // 此时历史的最后一条就是要重发的 user 消息，无需再追加 user 消息
  const messages = withSystem(await loadHistory(conversationId));
  // 原子预扣——writeHead 之前，超限干净返回 402
  const reservation = await reserveQuota(account, estimateTokens(messages));
  const inputTokensEst = estimateTokens(messages, 0);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (event: string, data: unknown) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const { signal, done } = abortOnClientClose(res);
  let actualTokens = 0;
  const progress = { full: "", usage: undefined as any };
  try {
    const iter = chatStream({ messages, model: provider.name, baseUrl: provider.baseUrl, apiKey: provider.apiKey, signal });
    const { full, blocked, usage } = await pipeModeratedStream(iter, send, { userId, conversationId }, progress);

    const stored = blocked ? BLOCKED_OUTPUT_MESSAGE : full;
    const saved = await addMessage(conversationId, { role: "assistant", content: stored });

    actualTokens = usage?.total_tokens ?? Math.ceil((effectiveContent.length + full.length) / 1.5);
    await recordUsage(conversationId, provider.name, usage ?? ({ total_tokens: actualTokens } as any), userId, account.id);

    await setConversationModel(conversationId, provider.name);
    await touchConversation(conversationId);
    await invalidateHistory(conversationId);

    if (blocked) send("error", { code: "CONTENT_BLOCKED", message: "生成内容不合规，已中断" });
    send("done", { messageId: saved.id });
  } catch (err) {
    actualTokens = settleOnInterrupt(progress, inputTokensEst); // 中断按已消耗计费
    safeSend(res, "error", { code: "LLM_ERROR", message: llmErrorMessage(err) });
  } finally {
    done();
    await settleQuota(reservation, actualTokens);
    res.end();
  }
}
