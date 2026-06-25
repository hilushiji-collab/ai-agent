/**
 * 消息数据访问层（仅 SQL）：messages 表。
 * addMessage / getMessage / listMessages，updateMessageContent（编辑后重发）。
 * deleteMessagesAfter（重发时截断后续）/ listRecentForContext（取最近 N 条 user/assistant 文本喂给模型）。
 */
import { pool } from "../infra/db";
import type { ChatMessage, Role, ToolCall } from "../types";

export interface MessageRow {
  id: string;
  conversation_id: string;
  role: Role;
  content: string | null;
  tool_calls: ToolCall[] | null;
  tool_call_id: string | null;
  created_at: Date;
}

export interface NewMessage {
  role: Role;
  content?: string | null;
  tool_calls?: ToolCall[] | null;
  tool_call_id?: string | null;
}

export async function addMessage(conversationId: string, msg: NewMessage): Promise<MessageRow> {
  const r = await pool.query<MessageRow>(
    `INSERT INTO messages(conversation_id, role, content, tool_calls, tool_call_id)
     VALUES($1, $2, $3, $4, $5) RETURNING *`,
    [
      conversationId,
      msg.role,
      msg.content ?? null,
      msg.tool_calls ? JSON.stringify(msg.tool_calls) : null,
      msg.tool_call_id ?? null,
    ],
  );
  return r.rows[0];
}

/**
 * 批量插入多条消息（一次 multi-row INSERT，替代逐条 await 的串行往返）。
 * 返回行按 VALUES 顺序（PG 保证），便于取末条 assistant 的 id。
 */
export async function addMessages(conversationId: string, msgs: NewMessage[]): Promise<MessageRow[]> {
  if (msgs.length === 0) return [];
  const values: string[] = [];
  const params: unknown[] = [conversationId];
  let p = 1;
  for (const m of msgs) {
    values.push(`($1, $${++p}, $${++p}, $${++p}, $${++p})`);
    params.push(
      m.role,
      m.content ?? null,
      m.tool_calls ? JSON.stringify(m.tool_calls) : null,
      m.tool_call_id ?? null,
    );
  }
  const r = await pool.query<MessageRow>(
    `INSERT INTO messages(conversation_id, role, content, tool_calls, tool_call_id)
     VALUES ${values.join(", ")} RETURNING *`,
    params,
  );
  return r.rows;
}

/** 取单条消息（校验属于某会话）。 */
export async function getMessage(id: string, conversationId: string): Promise<MessageRow | null> {
  const r = await pool.query<MessageRow>(
    "SELECT * FROM messages WHERE id=$1 AND conversation_id=$2",
    [id, conversationId],
  );
  return r.rows[0] ?? null;
}

/** 删除某会话中 id 大于给定值的所有消息（重发/重新生成时截断后续）。 */
export async function deleteMessagesAfter(conversationId: string, messageId: string): Promise<void> {
  await pool.query("DELETE FROM messages WHERE conversation_id=$1 AND id > $2", [conversationId, messageId]);
}

/** 更新某条消息的文本内容（编辑后重发）。 */
export async function updateMessageContent(id: string, content: string): Promise<void> {
  await pool.query("UPDATE messages SET content=$1 WHERE id=$2", [content, id]);
}

/** 取一个会话的全部消息（用于详情展示）。 */
export async function listMessages(conversationId: string): Promise<MessageRow[]> {
  const r = await pool.query<MessageRow>(
    "SELECT * FROM messages WHERE conversation_id = $1 ORDER BY id ASC",
    [conversationId],
  );
  return r.rows;
}

/**
 * 取用于"喂给模型"的最近 N 条普通对话(user/assistant 文本)。
 * 注意：刻意跳过 tool 内部消息，避免重建 tool_calls 结构的复杂度。
 */
export async function listRecentForContext(
  conversationId: string,
  limit: number,
): Promise<ChatMessage[]> {
  const r = await pool.query<MessageRow>(
    `SELECT * FROM (
       SELECT * FROM messages
       WHERE conversation_id = $1 AND role IN ('user','assistant') AND content IS NOT NULL
       ORDER BY id DESC LIMIT $2
     ) t ORDER BY id ASC`,
    [conversationId, limit],
  );
  return r.rows.map((m) => ({ role: m.role, content: m.content }));
}
