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

/** 自动续费免密代扣（off-session）：凭签约号在无用户在场时扣款。 */
export interface OffSessionChargeInput {
  contractId: string; // 用户签约时拿到的代扣协议号
  orderId: string;
  amountCents: number;
  subject: string;
}

export interface PaymentProvider {
  code: string;
  createOrder(input: CreateOrderInput): Promise<CreateOrderResult>;
  /** 校验回调真伪 + 解析出 providerTxn（真实渠道验签；mock 直接信任）。 */
  verifyCallback(payload: any): Promise<{ ok: boolean; providerTxn?: string }>;
  /**
   * 签约免密代扣（自动续费前置）：真实渠道返回签约跳转/参数，
   * 用户授权后得到 contractId；mock 直接发一个可用的本地签约号。
   * 可选：未实现的渠道（如仅一次性支付）可不提供。
   */
  signContract?(input: { userId: string; planCode: string }): Promise<{ contractId: string; signUrl?: string }>;
  /**
   * 用签约号发起免密扣款（续费时由定时任务调用，无用户在场）。
   * 真实渠道：微信「申请扣款」/支付宝「周期扣款」/Stripe off_session PaymentIntent。
   */
  chargeOffSession?(input: OffSessionChargeInput): Promise<{ ok: boolean; providerTxn?: string; reason?: string }>;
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
  // 沙箱：直接签发一个本地代扣协议号（真实渠道这里走签约授权）
  async signContract({ userId, planCode }) {
    return { contractId: `mock_contract_${planCode}_${userId}` };
  },
  // 沙箱：免密扣款总是成功（真实渠道这里发起 off-session 扣款并返回结果）
  async chargeOffSession({ orderId }) {
    return { ok: true, providerTxn: `mock_renew_${orderId}` };
  },
};

export function getProvider(code: string): PaymentProvider {
  // switch (code) { case 'wechat': return wechatProvider; case 'alipay': ...; case 'stripe': ... }
  return mockProvider;
}
