/**
 * 支付 Provider 抽象（对应 ADR-C6）。
 * 真实渠道(微信/支付宝/Stripe)各实现一个；当前提供 mock 沙箱，便于无商户号时跑通全流程。
 * 接入真实渠道：实现 PaymentProvider 并在 getProvider() 注册，业务代码不变。
 */
export interface CreateOrderInput {
  orderId: string;
  amountCents: number;
  subject: string; // 商品说明，如"标准版套餐"
}

export interface CreateOrderResult {
  // 真实渠道这里返回二维码/跳转链接/支付参数；mock 直接给一个"模拟支付"端点提示
  payUrl?: string;
  providerTxn: string; // 三方流水号
  raw?: any;
}

export interface PaymentProvider {
  code: string;
  createOrder(input: CreateOrderInput): Promise<CreateOrderResult>;
  /** 校验回调真伪 + 解析出 providerTxn（真实渠道验签；mock 直接信任）。 */
  verifyCallback(payload: any): Promise<{ ok: boolean; providerTxn?: string }>;
}

/** 沙箱：不接真实支付，createOrder 返回可"一键模拟支付成功"的信息。 */
export const mockProvider: PaymentProvider = {
  code: "mock",
  async createOrder({ orderId }) {
    return {
      payUrl: `/api/billing/orders/${orderId}/mock-pay`, // 前端调它模拟支付
      providerTxn: `mock_${orderId}`,
    };
  },
  async verifyCallback(payload) {
    return { ok: true, providerTxn: payload?.providerTxn };
  },
};

export function getProvider(code: string): PaymentProvider {
  // switch (code) { case 'wechat': return wechatProvider; case 'alipay': ...; case 'stripe': ... }
  return mockProvider;
}
