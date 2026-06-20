/** 会话相关后端接口封装：列表/创建/取详情(含消息)/删除。 */
import { api } from "./client";
import type { Conversation, Message } from "../types";

export async function listConversations(page = 1, pageSize = 50) {
  const { data } = await api.get<{ items: Conversation[]; total: number }>("/conversations", {
    params: { page, pageSize },
  });
  return data;
}

export async function createConversation(title?: string) {
  const { data } = await api.post<Conversation>("/conversations", { title });
  return data;
}

export async function getConversation(id: string) {
  // silent：拉消息是后台操作，失败由调用方处理，不弹全局 toast
  const { data } = await api.get<{ id: string; title: string; messages: Message[] }>(
    `/conversations/${id}`,
    { silent: true } as any,
  );
  return data;
}

export async function deleteConversation(id: string) {
  // silent：若会话已不存在(并发/重复删)，当作已删除处理，不弹 toast
  await api.delete(`/conversations/${id}`, { silent: true } as any);
}
