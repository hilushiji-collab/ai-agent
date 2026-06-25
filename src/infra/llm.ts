/**
 * DeepSeek 调用封装。
 * - OpenAI 兼容，只改 baseURL。
 * - 自己控制重试(指数退避)：仅对 429/5xx/超时重试，对 4xx(除 429) 不重试。
 */
import OpenAI from "openai";
import { config } from "../config";
import { logger } from "../logger";
import { Errors } from "../errors";

export const MODEL = config.deepseekModel;

/**
 * 按"服务地址 + 密钥"缓存 OpenAI 客户端（多供应商：DeepSeek / Kimi / GLM ...）。
 * 这些厂商都是 OpenAI 兼容接口，只是 baseURL 和 key 不同。
 */
const clients = new Map<string, OpenAI>();
function getClient(baseUrl?: string, apiKey?: string): OpenAI {
  const url = baseUrl || config.deepseekBaseUrl; // 留空回退到 .env 默认 DeepSeek
  const key = apiKey || config.deepseekApiKey;
  const cacheKey = `${url}|${key}`;
  let c = clients.get(cacheKey);
  if (!c) {
    c = new OpenAI({ baseURL: url, apiKey: key, timeout: config.llmTimeoutMs, maxRetries: 0 });
    clients.set(cacheKey, c);
  }
  return c;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= config.llmMaxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      const status: number | undefined = err?.status;
      // 4xx(除限流)是请求本身的问题，重试也没用
      if (status && status !== 429 && status < 500) throw err;
      const backoff = 1000 * 2 ** attempt + Math.floor(Math.random() * 200);
      logger.warn({ attempt, status, backoff }, "LLM 调用失败，准备重试");
      await sleep(backoff);
    }
  }
  throw lastErr;
}

export interface ChatOpts {
  messages: any[];
  model?: string; // 不传则用默认 MODEL
  baseUrl?: string; // 该模型的服务地址(多供应商)
  apiKey?: string; // 该模型的密钥
  tools?: any[];
  tool_choice?: any;
  response_format?: any;
  temperature?: number;
  signal?: AbortSignal; // 取消信号(客户端断开 → 主动中止上游调用，停止烧 token)
}

// 把供应商配置(baseUrl/apiKey)与取消信号从请求参数里拆出，剩下的传给 OpenAI SDK body
function splitOpts(opts: ChatOpts) {
  const { baseUrl, apiKey, model, signal, ...rest } = opts;
  return { client: getClient(baseUrl, apiKey), model: model || MODEL, rest, signal };
}

/** 把上游错误映射成对用户友好的文案（区分"繁忙"与"失败"）。 */
export function llmErrorMessage(err: any): string {
  const status = err?.status;
  if (status === 429 || (status && status >= 500)) {
    return "模型服务繁忙，请稍后重试"; // DeepSeek 高峰期偶发
  }
  return "模型调用失败";
}

// ============================================================
// Mock 视觉模型（2.0 图像识别 ¥0 跑通用）
// 后台加一个名字以 "mock" 开头、无需密钥的模型即走此短路：
// 不调任何上游，回个可证明"图片已送达后端"的文案；接真实 Qwen-VL 仅换模型，业务零改动。
// ============================================================
function isMockModel(model?: string): boolean {
  return !!model && /^mock/i.test(model);
}
function countImagesInMessages(messages: any[]): number {
  const lastUser = [...messages].reverse().find((m) => m?.role === "user");
  const c = lastUser?.content;
  return Array.isArray(c) ? c.filter((p: any) => p?.type === "image_url").length : 0;
}
function mockVisionReply(messages: any[]): { content: string; tokens: number } {
  const n = countImagesInMessages(messages);
  const content =
    n > 0
      ? `【mock-vision】我收到了 ${n} 张图片，已验证图片成功送达后端。这是模拟视觉模型，接入真实视觉模型（如通义千问 Qwen-VL）后即可真正识别图像内容。`
      : "【mock-vision】这是模拟模型的回复，本轮未检测到图片。";
  return { content, tokens: 30 + n * 1024 }; // 让计费可见：每图记 ~1024 token
}

/** 非流式对话。 */
export async function chat(opts: ChatOpts) {
  if (isMockModel(opts.model)) {
    const { content, tokens } = mockVisionReply(opts.messages);
    return {
      choices: [{ message: { role: "assistant", content } }],
      usage: { prompt_tokens: tokens, completion_tokens: 0, total_tokens: tokens },
    } as any;
  }
  const { client, model, rest, signal } = splitOpts(opts);
  try {
    return await withRetry(() => client.chat.completions.create({ model, stream: false, ...rest }, { signal }));
  } catch (err: any) {
    logger.error({ err: err?.message, status: err?.status, model }, "LLM chat 最终失败");
    throw Errors.llm(llmErrorMessage(err));
  }
}

/**
 * 流式对话：yield { content?, usage? }。
 * 开启 stream_options.include_usage → 末个 chunk 带**真实 usage**(精确计量, ADR-C2)。
 */
export async function* chatStream(opts: ChatOpts): AsyncGenerator<{ content?: string; usage?: any }> {
  if (isMockModel(opts.model)) {
    const { content, tokens } = mockVisionReply(opts.messages);
    // 分块吐出，模拟真流式逐字下发
    for (let i = 0; i < content.length; i += 12) yield { content: content.slice(i, i + 12) };
    yield { usage: { prompt_tokens: tokens, completion_tokens: 0, total_tokens: tokens } };
    return;
  }
  const { client, model, rest, signal } = splitOpts(opts);
  const stream = await client.chat.completions.create(
    {
      model,
      stream: true,
      stream_options: { include_usage: true },
      ...rest,
    },
    { signal },
  );
  for await (const chunk of stream) {
    const content = chunk.choices[0]?.delta?.content;
    const usage = (chunk as any).usage; // 仅末个 chunk 有
    if (content || usage) yield { content: content ?? undefined, usage };
  }
}

/**
 * 流式对话（工具感知版）：供 Agent 循环使用。
 * 边流边 yield 文本增量(contentDelta)，并在内部把分片的 tool_calls 增量按 index 拼装完整；
 * 流结束时 yield 一个 { final:true, toolCalls, usage } —— 据此决定“出最终答案”还是“调工具再循环”。
 * 这样 Agent 的最终答案能像普通对话一样真流式逐字下发(而非整段生成完再 slice 伪装)。
 */
export async function* chatStreamTools(
  opts: ChatOpts,
): AsyncGenerator<{ contentDelta?: string; final?: boolean; toolCalls?: any[]; usage?: any }> {
  const { client, model, rest, signal } = splitOpts(opts);
  const stream = await client.chat.completions.create(
    { model, stream: true, stream_options: { include_usage: true }, ...rest },
    { signal },
  );

  const acc: any[] = []; // 按 tool_call index 累积拼装
  let usage: any;
  for await (const chunk of stream) {
    if ((chunk as any).usage) usage = (chunk as any).usage;
    const delta = chunk.choices[0]?.delta as any;
    if (!delta) continue;
    if (delta.content) yield { contentDelta: delta.content };
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!acc[idx]) acc[idx] = { id: tc.id, type: "function", function: { name: "", arguments: "" } };
        const slot = acc[idx];
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.function.name += tc.function.name;
        if (tc.function?.arguments) slot.function.arguments += tc.function.arguments;
      }
    }
  }
  const toolCalls = acc.filter(Boolean);
  yield { final: true, toolCalls: toolCalls.length ? toolCalls : undefined, usage };
}
