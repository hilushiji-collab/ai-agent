/**
 * 订单数据访问层（仅 SQL）：orders 表。
 * createOrder / getOrder / listOrdersByAccount，setProviderTxn（回填渠道流水号）。
 * markPaidIfPending（幂等置已支付，防回调重复入账）/ markFailedIfPending（幂等置失败）/ revenueStats（营收统计）。
 */
import { pool } from "../infra/db";

export interface OrderRow {
  id: string;
  account_id: string;
  plan_id: string | null;
  plan_code: string;
  amount_cents: number;
  provider: string;
  provider_txn: string | null;
  status: "pending" | "paid" | "refunded" | "failed";
  created_at: Date;
  paid_at: Date | null;
}

export async function createOrder(o: {
  accountId: string;
  planId: string | null;
  planCode: string;
  amountCents: number;
  provider: string;
}): Promise<OrderRow> {
  const r = await pool.query<OrderRow>(
    `INSERT INTO orders(account_id, plan_id, plan_code, amount_cents, provider)
     VALUES($1,$2,$3,$4,$5) RETURNING *`,
    [o.accountId, o.planId, o.planCode, o.amountCents, o.provider],
  );
  return r.rows[0];
}

export async function getOrder(id: string): Promise<OrderRow | null> {
  const r = await pool.query<OrderRow>("SELECT * FROM orders WHERE id=$1", [id]);
  return r.rows[0] ?? null;
}

export async function setProviderTxn(id: string, txn: string): Promise<void> {
  await pool.query("UPDATE orders SET provider_txn=$1 WHERE id=$2", [txn, id]);
}

/**
 * 幂等标记订单已支付：仅当当前是 pending 才更新（防回调重复入账，BR-计费2）。
 * 返回是否本次真正完成了支付（true=首次置为 paid）。
 */
export async function markPaidIfPending(id: string): Promise<boolean> {
  const r = await pool.query(
    "UPDATE orders SET status='paid', paid_at=now() WHERE id=$1 AND status='pending' RETURNING id",
    [id],
  );
  return (r.rowCount ?? 0) > 0;
}

/** 标记订单失败（如自动续费扣款失败）。仅对 pending 生效，幂等。 */
export async function markFailedIfPending(id: string): Promise<void> {
  await pool.query("UPDATE orders SET status='failed' WHERE id=$1 AND status='pending'", [id]);
}

export async function listOrdersByAccount(accountId: string): Promise<OrderRow[]> {
  const r = await pool.query<OrderRow>(
    "SELECT * FROM orders WHERE account_id=$1 ORDER BY created_at DESC LIMIT 50",
    [accountId],
  );
  return r.rows;
}

/** 营收统计（已支付订单）。 */
export async function revenueStats() {
  const total = await pool.query<{ paid_cents: string; paid_orders: string; paying_users: string }>(
    `SELECT coalesce(sum(amount_cents) FILTER (WHERE status='paid'),0) AS paid_cents,
            count(*) FILTER (WHERE status='paid') AS paid_orders,
            count(DISTINCT account_id) FILTER (WHERE status='paid') AS paying_users
     FROM orders`,
  );
  const byPlan = await pool.query<{ plan_code: string; cnt: string; cents: string }>(
    `SELECT plan_code,
            count(*) FILTER (WHERE status='paid') AS cnt,
            coalesce(sum(amount_cents) FILTER (WHERE status='paid'),0) AS cents
     FROM orders GROUP BY plan_code ORDER BY cents DESC`,
  );
  return {
    paidCents: Number(total.rows[0].paid_cents),
    paidOrders: Number(total.rows[0].paid_orders),
    payingUsers: Number(total.rows[0].paying_users),
    byPlan: byPlan.rows.map((r) => ({ plan: r.plan_code, count: Number(r.cnt), cents: Number(r.cents) })),
  };
}
