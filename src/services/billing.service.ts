/**
 * 计费/订阅业务：下单 → 支付 → 开通套餐。
 * 支付走 PaymentProvider 抽象(当前 mock 沙箱)；开通订阅含到期日。
 */
import { pool } from "../infra/db";
import * as orderRepo from "../repositories/order.repo";
import * as accountRepo from "../repositories/account.repo";
import { loadAccount } from "./account.service";
import { getProvider } from "./payment/provider";
import { addAudit } from "../repositories/audit.repo";
import { Errors } from "../errors";

/** 下单：为某套餐建订单，返回支付参数(沙箱返回模拟支付地址)。 */
export async function createOrder(userId: string, planCode: string, provider = "mock") {
  const account = await loadAccount(userId);
  const plans = await accountRepo.listPlans();
  const plan = plans.find((p) => p.code === planCode);
  if (!plan) throw Errors.badRequest("套餐不存在");
  if (plan.price_cents <= 0) throw Errors.badRequest("免费套餐无需购买");

  const order = await orderRepo.createOrder({
    accountId: account.id,
    planId: plan.id,
    planCode: plan.code,
    amountCents: plan.price_cents,
    provider,
  });

  const pay = await getProvider(provider).createOrder({
    orderId: order.id,
    amountCents: plan.price_cents,
    subject: `${plan.name}套餐`,
  });
  await orderRepo.setProviderTxn(order.id, pay.providerTxn);

  return { orderId: order.id, amountCents: plan.price_cents, payUrl: pay.payUrl, provider };
}

/** 钱包充值（用于超量计费）：建一笔 plan_code='recharge' 的订单，支付成功后加到 balance_cents。 */
export async function createRechargeOrder(userId: string, amountCents: number, provider = "mock") {
  const amount = Math.floor(amountCents);
  if (!Number.isInteger(amount) || amount < 100) throw Errors.badRequest("充值金额至少 1 元");
  if (amount > 1_000_000) throw Errors.badRequest("单次充值金额过大");
  const account = await loadAccount(userId);

  const order = await orderRepo.createOrder({
    accountId: account.id,
    planId: null,
    planCode: "recharge",
    amountCents: amount,
    provider,
  });

  const pay = await getProvider(provider).createOrder({
    orderId: order.id,
    amountCents: amount,
    subject: `钱包充值 ¥${(amount / 100).toFixed(2)}`,
  });
  await orderRepo.setProviderTxn(order.id, pay.providerTxn);

  return { orderId: order.id, amountCents: amount, payUrl: pay.payUrl, provider };
}

/**
 * 支付成功处理（真实渠道由回调触发；沙箱由 mock-pay 触发）。
 * 安全：必须传入发起方 userId —— 校验订单归属，越权一律 404(不泄露订单是否存在)。
 * 幂等：标记已支付 + 开通套餐在同一事务内完成(防部分提交导致"付了钱没开通")，
 *       并发由 `UPDATE ... WHERE status='pending'` 的行级原子条件保证只开通一次(BR-计费2)。
 */
export async function fulfillOrder(userId: string, orderId: string) {
  const account = await loadAccount(userId);
  const id = Number(orderId);
  if (!Number.isInteger(id) || id <= 0) throw Errors.notFound("订单不存在");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const o = await client.query<{
      id: string;
      account_id: string;
      plan_id: string | null;
      plan_code: string;
      amount_cents: string;
      status: string;
    }>("SELECT id, account_id, plan_id, plan_code, amount_cents, status FROM orders WHERE id=$1", [id]);
    const order = o.rows[0];
    // 越权防护：订单不存在 或 不属于当前账户 → 统一 404
    if (!order || String(order.account_id) !== String(account.id)) {
      throw Errors.notFound("订单不存在");
    }

    // 原子幂等：仅当仍是 pending 才置为 paid；并发下只有一个请求拿到该行
    const upd = await client.query(
      "UPDATE orders SET status='paid', paid_at=now() WHERE id=$1 AND status='pending' RETURNING id",
      [id],
    );
    if ((upd.rowCount ?? 0) === 0) {
      await client.query("ROLLBACK");
      return { alreadyProcessed: true };
    }

    if (order.plan_code === "recharge") {
      // 钱包充值：同事务内把金额加到余额（用于超量计费）
      await client.query("UPDATE accounts SET balance_cents = balance_cents + $1 WHERE id = $2", [
        Number(order.amount_cents),
        order.account_id,
      ]);
      await client.query("COMMIT");
      await addAudit(userId, "recharge", "order", String(orderId), { cents: Number(order.amount_cents) });
      return { alreadyProcessed: false, recharge: true, amountCents: Number(order.amount_cents) };
    }

    // 同事务内开通套餐：设置 plan + 到期日(+30 天) + 重置本周期已用
    await client.query(
      `UPDATE accounts
         SET plan_id = $1,
             plan_expires_at = now() + interval '30 days',
             month_used = 0,
             month_reset_at = date_trunc('month', now()) + interval '1 month'
       WHERE id = $2`,
      [order.plan_id, order.account_id],
    );
    await client.query("COMMIT");
    await addAudit(userId, "purchase", "order", String(orderId), { plan: order.plan_code });
    return { alreadyProcessed: false, plan: order.plan_code };
  } catch (e) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    throw e;
  } finally {
    client.release();
  }
}

/** 我的订阅信息。 */
export async function mySubscription(userId: string) {
  const account = await loadAccount(userId);
  return {
    plan: account.plan ? { code: account.plan.code, name: account.plan.name } : null,
    planExpiresAt: account.plan_expires_at,
    balanceCents: account.balance_cents,
    monthUsed: account.month_used,
    quotaTokens: account.plan?.quota_tokens ?? 0,
    // 超量单价(元/token，0=不可超量)；前端可据此提示“超出后按量计费”
    overagePricePerToken: Number(account.plan?.overage_price ?? 0),
    autoRenew: account.auto_renew,
  };
}

export async function myOrders(userId: string) {
  const account = await loadAccount(userId);
  const rows = await orderRepo.listOrdersByAccount(account.id);
  return rows.map((o) => ({
    id: o.id,
    planCode: o.plan_code,
    amountCents: o.amount_cents,
    status: o.status,
    provider: o.provider,
    createdAt: o.created_at,
    paidAt: o.paid_at,
  }));
}
