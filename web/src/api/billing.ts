/** 计费相关后端接口封装：套餐/订阅/订单/下单支付/钱包充值/自动续费。 */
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
  overagePricePerToken: number; // 元/token，0=不可超量
  autoRenew: boolean;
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
  // 钱包充值（用于超量计费）：下单后同样走 mockPay 完成
  recharge: (amountCents: number) =>
    api.post<{ orderId: string; amountCents: number; payUrl: string }>("/billing/recharge", { amountCents }).then((r) => r.data),
  // 自动续费开关（沙箱即时生效；接入真实支付后会返回签约 signUrl 供用户授权）
  setAutoRenew: (enabled: boolean, planCode?: string) =>
    api.post<{ autoRenew: boolean; signUrl?: string }>("/billing/auto-renew", { enabled, planCode }).then((r) => r.data),
};
