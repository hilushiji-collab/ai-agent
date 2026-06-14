/**
 * ============================================================
 * 上下文管理（AI 项目的关键，别小看）
 * ============================================================
 * 问题：对话越聊越长，但模型一次能"看"的内容（上下文窗口）是有限的，
 *       而且发得越多越花钱。所以不能把全部历史都塞给模型。
 *
 * 本模块做两件事：
 *   1) 加载最近 N 条历史（带 Redis 缓存，减少数据库查询）
 *   2) 在最前面拼上 system 提示词（给模型设定人设/规则）
 * ============================================================
 */
import { redis } from "../infra/redis";
import { config } from "../config";
import { listRecentForContext } from "../repositories/message.repo";
import type { ChatMessage } from "../types";

/** system 提示词：放在每段对话最前面，给模型设定身份与风格。 */
export const SYSTEM_PROMPT =
  "你是一个乐于助人、回答简洁准确的中文 AI 助手。当需要实时信息或精确计算时，请使用提供的工具。";

/** 缓存 key：每个会话一份最近消息缓存。 */
const cacheKey = (conversationId: string) => `conv:${conversationId}:messages`;

/**
 * 加载某会话最近的对话历史（不含 system）。
 * 流程：先查 Redis 缓存；没命中再查数据库，并回填缓存。
 */
export async function loadHistory(conversationId: string): Promise<ChatMessage[]> {
  // 1) 先看 Redis 有没有缓存（内存读取，很快）
  const cached = await redis.get(cacheKey(conversationId));
  if (cached) {
    return JSON.parse(cached) as ChatMessage[];
  }

  // 2) 缓存没命中 → 查数据库取最近 N 条
  const history = await listRecentForContext(conversationId, config.contextMaxMessages);

  // 3) 回填 Redis，设置过期时间（避免缓存永久占内存）
  await redis.set(cacheKey(conversationId), JSON.stringify(history), "EX", config.contextCacheTtl);

  return history;
}

/**
 * 让缓存失效。
 * 在写入了新消息后调用——下次 loadHistory 会重新从数据库取最新的。
 * （这里用"删除"最简单可靠；进阶可改为直接更新缓存内容。）
 */
export async function invalidateHistory(conversationId: string): Promise<void> {
  await redis.del(cacheKey(conversationId));
}

/** 把 system 提示词拼到历史最前面，得到可直接发给模型的完整 messages。 */
export function withSystem(history: ChatMessage[]): ChatMessage[] {
  return [{ role: "system", content: SYSTEM_PROMPT }, ...history];
}
