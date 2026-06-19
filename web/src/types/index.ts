/** 前端共享类型，与后端契约对齐（见 docs/WEB_TECH_DESIGN.md §9）。 */

export type Role = "superadmin" | "user";

/** 单个额度窗口（5h / 周 / 月）。 */
export interface QuotaWindow {
  limit: number; // 上限，0=不限
  used: number; // 已用
  resetAt: string | null; // 重置时间
}

export interface CurrentUser {
  id: string;
  username: string;
  role: Role;
  quota: {
    fiveHour: QuotaWindow;
    week: QuotaWindow;
    month: QuotaWindow;
    // 超量计费状态：月额度用尽后可按 pricePerToken 从钱包余额继续使用
    overage?: { enabled: boolean; pricePerToken: number; balanceCents: number };
  };
}

export interface Conversation {
  id: string;
  title: string;
  model: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MsgRole = "user" | "assistant" | "tool";

export interface Message {
  id: string;
  role: MsgRole;
  content: string | null;
  createdAt: string;
}

export interface ModelOption {
  id: string;
  name: string; // API 模型名
  alias: string; // 展示名
}

/** 统一错误结构。 */
export interface ApiError {
  code: string;
  message: string;
  traceId?: string;
}
