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

/** 单段文本审核（带 fail-closed 与留痕）。
 * logPass=false 时不为“通过”写日志——流式输出会逐段审核，
 * 若每段都落一行 pass 会造成严重写放大；改由调用方在结束时聚合写一条。
 * 命中(block)与异常始终留痕，保证合规审计不丢。 */
export async function moderate(
  text: string,
  phase: "input" | "output",
  ctx: ModCtx,
  opts: { logPass?: boolean } = {},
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

  // 留痕：命中/异常必记；通过仅在 logPass!==false 时记（避免流式逐段写放大）
  const shouldLog = !result.ok || opts.logPass !== false;
  if (shouldLog) {
    await addModerationLog({
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      phase,
      verdict: result.ok ? "pass" : "block",
      categories: result.categories,
      snippet: result.ok ? undefined : text,
    }).catch(() => {}); // 写日志失败不应影响主判定
  }

  return result;
}

/** 输出被拦截时给用户的合规提示。 */
export const BLOCKED_OUTPUT_MESSAGE = "[该回复因包含不合规内容已被中断]";

/** 流式进度累加器：管道边跑边写，便于中途抛错时调用方仍能按已消耗计费。 */
export interface StreamProgress {
  full: string; // 已下发的输出
  usage?: any; // 上游已透传的真实用量(若有)
}

const FLUSH_SIZE = 80; // 攒够约 80 字或遇句末标点就审一段（调大以摊薄审核调用与下发次数）

/**
 * 可复用的“边审边发”输出审核漏斗。
 * 把零散的文本增量(push)缓冲成小段，逐段审核后才 send("delta")；命中即停（blocked=true）。
 * 普通流式对话与 Agent 真流式最终答案共用它，统一审核口径与下发节奏。
 * 传入 progress 时镜像已下发文本，供中途抛错时按已消耗计费(防成本泄漏)。
 * 通过的段落不逐条落库；end() 时若整体通过，聚合写一条 pass 审计记录。
 */
export function createModeratedSink(
  send: (event: string, data: unknown) => void,
  ctx: ModCtx,
  progress?: StreamProgress,
) {
  let full = "";
  let pending = "";
  let blocked = false;

  const flush = async (): Promise<boolean> => {
    if (blocked) return false;
    if (!pending) return true;
    const r = await moderate(pending, "output", ctx, { logPass: false }); // 段落级不写 pass，避免写放大
    if (!r.ok) {
      blocked = true;
      return false; // 命中 → 不下发
    }
    send("delta", { text: pending });
    full += pending;
    if (progress) progress.full = full; // 镜像，供抛错时计费
    pending = "";
    return true;
  };

  return {
    /** 喂入一段文本增量；满阈值或遇句末标点即审一段。返回 false 表示已命中拦截。 */
    async push(piece: string): Promise<boolean> {
      if (blocked || !piece) return !blocked;
      pending += piece;
      if (pending.length >= FLUSH_SIZE || /[。！？!?\n]/.test(piece)) return flush();
      return true;
    },
    /** 收尾：冲刷残留；若整体通过，聚合写一条 pass 审计记录（替代逐段 pass）。 */
    async end(): Promise<void> {
      await flush();
      if (!blocked && full.trim()) {
        await addModerationLog({
          userId: ctx.userId,
          conversationId: ctx.conversationId,
          phase: "output",
          verdict: "pass",
        }).catch(() => {});
      }
    },
    get full() {
      return full;
    },
    get blocked() {
      return blocked;
    },
  };
}

export type ModeratedSink = ReturnType<typeof createModeratedSink>;

/**
 * 流式输出分段审核管道（基于 createModeratedSink 的薄封装，保留原签名）。
 * 把上游的 delta 流缓冲成小段，逐段审核后才下发(send)；命中即停。
 * 同时透传上游末个 chunk 的真实 usage(精确计量)。
 * 返回 { full, blocked, usage }。
 */
export async function pipeModeratedStream(
  iter: AsyncIterable<{ content?: string; usage?: any }>,
  send: (event: string, data: unknown) => void,
  ctx: ModCtx,
  progress?: StreamProgress,
): Promise<{ full: string; blocked: boolean; usage?: any }> {
  const sink = createModeratedSink(send, ctx, progress);
  let usage: any;

  for await (const item of iter) {
    if (item.usage) {
      usage = item.usage; // 末个 chunk 的真实用量
      if (progress) progress.usage = usage;
    }
    if (item.content) {
      if (!(await sink.push(item.content))) {
        await sink.end();
        return { full: sink.full, blocked: true, usage };
      }
    }
  }
  await sink.end();
  return { full: sink.full, blocked: sink.blocked, usage };
}
