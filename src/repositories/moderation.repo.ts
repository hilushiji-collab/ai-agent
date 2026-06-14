import { pool } from "../infra/db";

/** 写一条审核记录（命中/通过都记，便于合规追溯与风控）。 */
export async function addModerationLog(entry: {
  userId?: string | null;
  conversationId?: string | null;
  phase: "input" | "output";
  verdict: "pass" | "block";
  categories?: string[];
  snippet?: string;
}): Promise<void> {
  await pool.query(
    `INSERT INTO moderation_logs(user_id, conversation_id, phase, verdict, categories, snippet)
     VALUES($1,$2,$3,$4,$5,$6)`,
    [
      entry.userId ?? null,
      entry.conversationId ?? null,
      entry.phase,
      entry.verdict,
      entry.categories ? JSON.stringify(entry.categories) : null,
      entry.snippet?.slice(0, 200) ?? null, // 截断，避免存超长
    ],
  );
}
