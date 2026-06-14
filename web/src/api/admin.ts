/** 超管接口：用户管理、模型管理、用量看板。 */
import { api } from "./client";

// ===== 用户管理 =====
export interface AdminUser {
  id: string;
  username: string;
  role: "superadmin" | "user";
  status: "active" | "disabled";
  plan: string | null; // 套餐 code
  createdAt: string;
}

export interface Plan {
  id: string;
  code: string;
  name: string;
  price_cents: number;
  quota_tokens: number;
}

export const adminUsers = {
  list: (page = 1, pageSize = 20, keyword = "") =>
    api.get<{ items: AdminUser[]; total: number }>("/admin/users", {
      params: { page, pageSize, keyword },
    }).then((r) => r.data),
  create: (body: Partial<AdminUser> & { password: string }) =>
    api.post("/admin/users", body).then((r) => r.data),
  update: (id: string, body: Partial<AdminUser>) =>
    api.patch(`/admin/users/${id}`, body).then((r) => r.data),
  remove: (id: string) => api.delete(`/admin/users/${id}`),
  resetPassword: (id: string, newPasswordMd5: string) =>
    api.post(`/admin/users/${id}/password`, { newPassword: newPasswordMd5 }),
  recharge: (id: string) => api.post(`/admin/users/${id}/recharge`),
};

// ===== 套餐 =====
export const adminPlans = {
  list: () => api.get<Plan[]>("/admin/plans").then((r) => r.data),
};

// ===== 营收 =====
export interface Revenue {
  revenueYuan: number;
  costYuan: number;
  grossYuan: number;
  payingUsers: number;
  paidOrders: number;
  totalTokens: number;
  byPlan: { plan: string; count: number; yuan: number }[];
}
export const adminRevenue = {
  get: () => api.get<Revenue>("/admin/revenue").then((r) => r.data),
};

// ===== 模型管理 =====
export interface AdminModel {
  id: string;
  name: string;
  alias: string;
  enabled: boolean;
  inputPrice: number;
  outputPrice: number;
  baseUrl?: string | null; // 服务地址(空=用后端默认 DeepSeek)
  hasKey?: boolean; // 是否已配置密钥(不回传密钥本身)
  apiKey?: string; // 仅提交时用(新增/更新密钥)
}

export const adminModels = {
  list: () => api.get<AdminModel[]>("/admin/models").then((r) => r.data),
  create: (body: Partial<AdminModel>) => api.post("/admin/models", body).then((r) => r.data),
  update: (id: string, body: Partial<AdminModel>) =>
    api.patch(`/admin/models/${id}`, body).then((r) => r.data),
  remove: (id: string) => api.delete(`/admin/models/${id}`),
};

// ===== 用量 =====
export const adminUsage = {
  get: (params: { from?: string; to?: string; groupBy?: "day" | "user" | "model" }) =>
    api.get("/admin/usage", { params }).then((r) => r.data),
};
