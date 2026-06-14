/**
 * 内容审核主流程（对应 PRD F-C1 / 技术文档 §5.1 / BR-审核1）。
 * 要点：
 *  - fail-closed：审核服务异常 → 判定 block，绝不放行未审内容(ADR-C4)。
 *  - 输入同步审；输出流式分段审。
 *  - 命中/通过都写 moderation_logs 留痕。
 */
import { config } from "../../config";
import { logger } from "../../logger";
import { getProvider, type ModerationResult } from "./provider";
import { addModerationLog } from "../../repositories/moderation.repo";

export interface ModCtx {
  userId?: string | null;
  conversationId?: string | null;
}

/** 单段文本审核（带 fail-closed 与留痕）。 */
export async function moderate(
  text: string,
  phase: "input" | "output",
  ctx: ModCtx,
): Promise<ModerationResult> {
  // 总开关关闭（如海外地域可配置不审）→ 直接通过
  if (!config.moderationEnabled) return { ok: true };
  if (!text || !text.trim()) return { ok: true };

  let result: ModerationResult;
  try {
    result = await getProvider().check(text, phase);
  } catch (err) {
    // fail-closed：审核挂了就拒绝，不放行(BR-审核1)
    logger.error({ err, phase }, "内容审核服务异常，按 fail-closed 拒绝");
    result = { ok: false, categories: ["moderation_unavailable"] };
  }

  // 留痕（命中或异常时记录片段；通过的也记 verdict 便于统计）
  await addModerationLog({
    userId: ctx.userId,
    conversationId: ctx.conversationId,
    phase,
    verdict: result.ok ? "pass" : "block",
    categories: result.categories,
    snippet: result.ok ? undefined : text,
  }).catch(() => {}); // 写日志失败不应影响主判定

  return result;
}

/** 输出被拦截时给用户的合规提示。 */
export const BLOCKED_OUTPUT_MESSAGE = "[该回复因包含不合规内容已被中断]";

/** 流式进度累加器：管道边跑边写，便于中途抛错时调用方仍能按已消耗计费。 */
export interface StreamProgress {
  full: string; // 已下发的输出
  usage?: any; // 上游已透传的真实用量(若有)
}

/**
 * 流式输出分段审核管道。
 * 把上游的 delta 流缓冲成小段，逐段审核后才下发(send)；命中即停。
 * 同时透传上游末个 chunk 的真实 usage(精确计量)。
 * 传入 progress 时，已下发输出/usage 会实时镜像进去——即使中途抛错(LLM 报错/客户端断开)，
 * 调用方也能从 progress 读到"已消耗"，避免中断=免费(成本泄漏)。
 * 返回 { full, blocked, usage }。
 */
export async function pipeModeratedStream(
  iter: AsyncIterable<{ content?: string; usage?: any }>,
  send: (event: string, data: unknown) => void,
  ctx: ModCtx,
  progress?: StreamProgress,
): Promise<{ full: string; blocked: boolean; usage?: any }> {
  let full = "";
  let pending = "";
  let usage: any;
  const FLUSH_SIZE = 40; // 攒够约 40 字或遇句末标点就审一段

  const flush = async (): Promise<boolean> => {
    if (!pending) return true;
    const r = await moderate(pending, "output", ctx);
    if (!r.ok) return false; // 命中 → 不下发
    send("delta", { text: pending });
    full += pending;
    if (progress) progress.full = full; // 镜像，供抛错时计费
    pending = "";
    return true;
  };

  for await (const item of iter) {
    if (item.usage) {
      usage = item.usage; // 末个 chunk 的真实用量
      if (progress) progress.usage = usage;
    }
    const piece = item.content;
    if (!piece) continue;
    pending += piece;
    if (pending.length >= FLUSH_SIZE || /[。！？!?\n]/.test(piece)) {
      if (!(await flush())) return { full, blocked: true, usage };
    }
  }
  if (!(await flush())) return { full, blocked: true, usage };
  return { full, blocked: false, usage };
}
