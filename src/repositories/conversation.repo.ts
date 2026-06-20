/**
 * 会话数据访问层（仅 SQL）：conversations 表。
 * createConversation / getConversation / deleteConversation，listConversations（按用户隔离分页）。
 * touchConversation（刷新 updated_at）/ setConversationModel（记录当前模型）/ maybeSetTitle（首条消息自动取标题）。
 */
import { pool } from "../infra/db";

export interface ConversationRow {
  id: string;
  user_id: string | null;
  title: string;
  model: string | null;
  created_at: Date;
  updated_at: Date;
}

export async function createConversation(userId: string, title = "新会话"): Promise<ConversationRow> {
  const r = await pool.query<ConversationRow>(
    "INSERT INTO conversations(user_id, title) VALUES($1,$2) RETURNING *",
    [userId, title],
  );
  return r.rows[0];
}

/** 仅列出某用户的会话（数据隔离）。 */
export async function listConversations(userId: string, page: number, pageSize: number) {
  const offset = (page - 1) * pageSize;
  const items = await pool.query<ConversationRow>(
    "SELECT * FROM conversations WHERE user_id=$1 ORDER BY updated_at DESC LIMIT $2 OFFSET $3",
    [userId, pageSize, offset],
  );
  const total = await pool.query<{ count: string }>(
    "SELECT count(*) FROM conversations WHERE user_id=$1",
    [userId],
  );
  return { items: items.rows, total: Number(total.rows[0].count) };
}

export async function getConversation(id: string): Promise<ConversationRow | null> {
  const r = await pool.query<ConversationRow>("SELECT * FROM conversations WHERE id=$1", [id]);
  return r.rows[0] ?? null;
}

export async function deleteConversation(id: string): Promise<boolean> {
  const r = await pool.query("DELETE FROM conversations WHERE id=$1", [id]);
  return (r.rowCount ?? 0) > 0;
}

export async function touchConversation(id: string): Promise<void> {
  await pool.query("UPDATE conversations SET updated_at=now() WHERE id=$1", [id]);
}

/** 记录会话当前模型（切换模型时更新）。 */
export async function setConversationModel(id: string, model: string): Promise<void> {
  await pool.query("UPDATE conversations SET model=$1 WHERE id=$2", [model, id]);
}

export async function maybeSetTitle(id: string, firstUserText: string): Promise<void> {
  const title = firstUserText.slice(0, 20);
  await pool.query("UPDATE conversations SET title=$1 WHERE id=$2 AND title='新会话'", [title, id]);
}
