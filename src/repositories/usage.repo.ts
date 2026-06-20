/**
 * 用量数据访问层（仅 SQL）：usage_logs 表。
 * recordUsage（记一次模型调用的 token 消耗，带 user/account 维度）。
 * getAdminUsage（超管看板，按 day/user/model 聚合 + 费用估算）/ getUsage（用户用量，按 day/conversation/skill 聚合）。
 */
import { pool } from "../infra/db";
import type { Usage } from "../types";

/** 记录一次模型调用的 token 消耗（带 user_id / account_id 维度）。 */
export async function recordUsage(
  conversationId: string | null,
  model: string,
  usage: Usage | undefined,
  userId: string | null = null,
  accountId: string | null = null,
  skill: string | null = null,
): Promise<void> {
  if (!usage) return;
  await pool.query(
    `INSERT INTO usage_logs
       (conversation_id, user_id, account_id, model, skill, prompt_tokens, completion_tokens,
        cache_hit_tokens, cache_miss_tokens, total_tokens)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      conversationId,
      userId,
      accountId,
      model,
      skill,
      usage.prompt_tokens ?? 0,
      usage.completion_tokens ?? 0,
      usage.prompt_cache_hit_tokens ?? 0,
      usage.prompt_cache_miss_tokens ?? 0,
      usage.total_tokens ?? 0,
    ],
  );
}

/** 超管用量看板：按 day/user/model 聚合 token + 估算费用。 */
export async function getAdminUsage(from?: string, to?: string, groupBy: "day" | "user" | "model" = "day") {
  const where: string[] = [];
  const params: any[] = [];
  if (from) { params.push(from); where.push(`l.created_at >= $${params.length}`); }
  if (to) { params.push(to); where.push(`l.created_at <= $${params.length}`); }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const keyExpr =
    groupBy === "day"
      ? "to_char(l.created_at,'YYYY-MM-DD')"
      : groupBy === "user"
        ? "coalesce(u.username,'(已删除)')"
        : "l.model";

  // 费用 = 输入token*输入单价/1000 + 输出token*输出单价/1000（按模型价）
  const sql = `
    SELECT ${keyExpr} AS key,
           sum(l.total_tokens) AS total,
           coalesce(sum(l.prompt_tokens * coalesce(m.input_price,0) / 1000.0
                      + l.completion_tokens * coalesce(m.output_price,0) / 1000.0),0) AS cost
    FROM usage_logs l
    LEFT JOIN users u ON u.id = l.user_id
    LEFT JOIN models m ON m.name = l.model
    ${whereSql}
    GROUP BY key ORDER BY key DESC`;
  const groups = await pool.query<{ key: string; total: string; cost: string }>(sql, params);

  const totalTokens = groups.rows.reduce((s, g) => s + Number(g.total), 0);
  const totalCost = groups.rows.reduce((s, g) => s + Number(g.cost), 0);
  return {
    summary: { totalTokens, estimatedCost: Number(totalCost.toFixed(4)) },
    groups: groups.rows.map((g) => ({
      key: g.key,
      totalTokens: Number(g.total),
      estimatedCost: Number(Number(g.cost).toFixed(4)),
    })),
  };
}

export type GroupBy = "day" | "conversation" | "skill";

export async function getUsage(from?: string, to?: string, groupBy: GroupBy = "day") {
  const where: string[] = [];
  const params: any[] = [];
  if (from) { params.push(from); where.push(`created_at >= $${params.length}`); }
  if (to) { params.push(to); where.push(`created_at <= $${params.length}`); }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const keyExpr =
    groupBy === "day"
      ? "to_char(created_at, 'YYYY-MM-DD')"
      : groupBy === "conversation"
        ? "conversation_id::text"
        : "coalesce(skill, '(none)')";

  const summary = await pool.query<{ total: string }>(
    `SELECT coalesce(sum(total_tokens),0) AS total FROM usage_logs ${whereSql}`,
    params,
  );
  const groups = await pool.query<{ key: string; total: string }>(
    `SELECT ${keyExpr} AS key, sum(total_tokens) AS total
     FROM usage_logs ${whereSql}
     GROUP BY key ORDER BY key DESC`,
    params,
  );

  return {
    summary: { totalTokens: Number(summary.rows[0].total) },
    groups: groups.rows.map((g) => ({ key: g.key, totalTokens: Number(g.total) })),
  };
}
