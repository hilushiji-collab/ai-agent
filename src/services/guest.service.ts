/**
 * 游客试用对话（未登录）：
 *  - 按 IP 每日限次（Redis），不落库（无历史持久化，由前端在内存维护）。
 *  - 仍走内容审核；只用默认模型（不可选付费模型）。
 *  - 用完提示注册。
 */
import type { Response } from "express";
import { redis } from "../infra/redis";
import { config } from "../config";
import { chatStream } from "../infra/llm";
import { resolveModel } from "./model.service";
import { moderate, pipeModeratedStream } from "./moderation";
import { SYSTEM_PROMPT } from "./context";
import { recordUsage } from "../repositories/usage.repo";
import { Errors } from "../errors";

// 每日制：每个 IP 每天计数(key 带日期、当日过期)，次日自动重置。与 GUEST_DAILY_LIMIT 命名一致。
const guestKey = (ip: string) => `guest:${ip}:${new Date().toISOString().slice(0, 10)}`;
// 旧实现（总量制：每个 IP 永久计数，不带日期、不设过期，用完需注册订阅）：
// const guestKey = (ip: string) => `guest:${ip}`;

/** 游客剩余试用次数（每日制，次日重置）。 */
export async function guestQuota(ip: string) {
  const used = Number((await redis.get(guestKey(ip))) ?? 0);
  return { limit: config.guestDailyLimit, used, remaining: Math.max(0, config.guestDailyLimit - used) };
}

/** 游客流式对话。messages 为前端维护的历史(仅 user/assistant)。 */
export async function guestStream(
  ip: string,
  messages: Array<{ role: string; content: string }>,
  res: Response,
) {
  const key = guestKey(ip);
  const used = Number((await redis.get(key)) ?? 0);
  if (used >= config.guestDailyLimit) {
    throw Errors.paymentRequired("免费体验已用完，注册并订阅套餐即可继续使用");
  }

  // 输入审核（最后一条用户消息）
  const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content || "";
  if (!lastUser.trim()) throw Errors.badRequest("内容不能为空");
  const inMod = await moderate(lastUser, "input", {});
  if (!inMod.ok) throw Errors.contentBlocked();

  // 游客固定用默认模型（忽略前端传的 model，防止白嫖付费模型）
  const provider = await resolveModel(undefined, null);

  // 计一次试用（每日制：incr 后对首次计数设当日过期 → 每个 IP 每天累计，次日重置）
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, 86400);
  // 旧实现（总量制：只 incr，不设过期 → 每个 IP 永久累计）：
  // const n = await redis.incr(key);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const recent = messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .slice(-config.contextMaxMessages)
    .map((m) => ({ role: m.role, content: m.content }));
  const full = [{ role: "system", content: SYSTEM_PROMPT }, ...recent];

  try {
    const iter = chatStream({ messages: full, model: provider.name, baseUrl: provider.baseUrl, apiKey: provider.apiKey });
    const { blocked, usage } = await pipeModeratedStream(iter, send, {});
    await recordUsage(null, provider.name, usage as any, null); // 仅统计，不计费到账户
    if (blocked) send("error", { code: "CONTENT_BLOCKED", message: "生成内容不合规，已中断" });
    send("done", { remaining: Math.max(0, config.guestDailyLimit - n) });
  } catch {
    send("error", { code: "LLM_ERROR", message: "生成失败，请重试" });
  } finally {
    res.end();
  }
}
