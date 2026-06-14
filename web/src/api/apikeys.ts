import { api } from "./client";

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  revoked: boolean;
  createdAt: string;
}

export const apikeys = {
  list: () => api.get<ApiKey[]>("/apikeys").then((r) => r.data),
  // 创建返回里含明文 key（仅此一次）
  create: (name: string) =>
    api.post<{ id: string; name: string; key: string; prefix: string }>("/apikeys", { name }).then((r) => r.data),
  revoke: (id: string) => api.delete(`/apikeys/${id}`),
};
