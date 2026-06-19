/** 计费/订阅路由（登录用户）。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import * as billing from "../services/billing.service";
import * as renewal from "../services/renewal.service";
import { listPlans } from "../services/account.service";
import { getProvider } from "../services/payment/provider";
import { config } from "../config";
import { Errors } from "../errors";

export const billingRouter = Router();

// 套餐列表(登录用户可见，用于购买页)
billingRouter.get("/billing/plans", async (_req, res) => {
  res.json(await listPlans());
});

// 我的订阅 + 订单
billingRouter.get("/billing/subscription", async (req, res) => {
  res.json(await billing.mySubscription(req.user!.uid));
});
billingRouter.get("/billing/orders", async (req, res) => {
  res.json(await billing.myOrders(req.user!.uid));
});

// 下单
const orderSchema = z.object({ planCode: z.string().min(1), provider: z.string().optional() });
billingRouter.post("/billing/orders", validateBody(orderSchema), async (req, res) => {
  res.status(201).json(await billing.createOrder(req.user!.uid, req.body.planCode, req.body.provider));
});

// 钱包充值下单（用于超量计费）：支付成功后金额进入 balance_cents
const rechargeSchema = z.object({ amountCents: z.number().int().positive(), provider: z.string().optional() });
billingRouter.post("/billing/recharge", validateBody(rechargeSchema), async (req, res) => {
  res.status(201).json(await billing.createRechargeOrder(req.user!.uid, req.body.amountCents, req.body.provider));
});

// 自动续费开关（开启时若渠道支持会签约免密代扣；沙箱直接生效）
const autoRenewSchema = z.object({ enabled: z.boolean(), planCode: z.string().optional() });
billingRouter.post("/billing/auto-renew", validateBody(autoRenewSchema), async (req, res) => {
  res.json(await renewal.setAutoRenew(req.user!.uid, req.body.enabled, req.body.planCode));
});

// 沙箱"模拟支付"：等价于真实渠道的支付完成回调，便于无商户号时演示全流程。
// 安全：仅非生产可用(生产必须走真实渠道回调)；只能支付本人订单(归属校验在 service 内)。
billingRouter.post("/billing/orders/:id/mock-pay", async (req, res) => {
  if (config.nodeEnv === "production") throw Errors.notFound(); // 生产禁用沙箱支付
  const result = await billing.fulfillOrder(req.user!.uid, req.params.id);
  res.json({ ok: true, ...result });
});

// 真实渠道回调入口(预留)：验签 → 幂等开通
billingRouter.post("/billing/callback/:provider", async (req, res) => {
  const v = await getProvider(req.params.provider).verifyCallback(req.body);
  if (!v.ok || !v.providerTxn) return res.status(400).send("invalid");
  // 真实渠道：用 providerTxn 反查订单再 fulfill（此处略，沙箱用 mock-pay 路径）
  res.json({ ok: true });
});
