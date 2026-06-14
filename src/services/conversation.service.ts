/**
 * 会话业务逻辑：新建 / 列表 / 详情 / 删除。
 * 所有操作都带 userId 做数据隔离——用户只能看/动自己的会话。
 */
import {
  createConversation,
  listConversations,
  getConversation,
  deleteConversation,
  type ConversationRow,
} from "../repositories/conversation.repo";
import { listMessages } from "../repositories/message.repo";
import { Errors } from "../errors";

export async function create(userId: string, title?: string) {
  const row = await createConversation(userId, title);
  return { id: row.id, title: row.title, model: row.model, createdAt: row.created_at };
}

export async function list(userId: string, page: number, pageSize: number) {
  const { items, total } = await listConversations(userId, page, pageSize);
  return {
    items: items.map((c) => ({
      id: c.id,
      title: c.title,
      model: c.model,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
    })),
    page,
    pageSize,
    total,
  };
}

export async function detail(userId: string, id: string) {
  const conv = await ensureOwned(userId, id);
  const messages = await listMessages(id);
  return {
    id: conv.id,
    title: conv.title,
    model: conv.model,
    messages: messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      toolCalls: m.tool_calls,
      createdAt: m.created_at,
    })),
  };
}

export async function remove(userId: string, id: string) {
  await ensureOwned(userId, id);
  await deleteConversation(id);
}

/**
 * 取会话并校验属主。查不到或不属于该用户都按 404（不暴露资源是否存在）。
 * 这是数据隔离 / 防越权的关键。
 */
export async function ensureOwned(userId: string, id: string): Promise<ConversationRow> {
  const conv = await getConversation(id);
  if (!conv || String(conv.user_id) !== String(userId)) throw Errors.notFound("会话不存在");
  return conv;
}
