import { api } from "./client";

export interface Plan {
  id: string;
  code: string;
  name: string;
  price_cents: number;
  quota_tokens: number;
  overage_price: string;
  features: Record<string, any>;
}

export interface Subscription {
  plan: { code: string; name: string } | null;
  planExpiresAt: string | null;
  balanceCents: number;
  monthUsed: number;
  quotaTokens: number;
}

export interface Order {
  id: string;
  planCode: string;
  amountCents: number;
  status: string;
  provider: string;
  createdAt: string;
  paidAt: string | null;
}

export const billing = {
  plans: () => api.get<Plan[]>("/billing/plans").then((r) => r.data),
  subscription: () => api.get<Subscription>("/billing/subscription").then((r) => r.data),
  orders: () => api.get<Order[]>("/billing/orders").then((r) => r.data),
  createOrder: (planCode: string) =>
    api.post<{ orderId: string; amountCents: number; payUrl: string }>("/billing/orders", { planCode }).then((r) => r.data),
  // 沙箱模拟支付（真实渠道由各自回调完成）
  mockPay: (orderId: string) => api.post(`/billing/orders/${orderId}/mock-pay`).then((r) => r.data),
};
