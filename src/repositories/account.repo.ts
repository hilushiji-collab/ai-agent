import { pool } from "../infra/db";

export interface PlanRow {
  id: string;
  code: string;
  name: string;
  price_cents: number;
  period: string;
  quota_tokens: number;
  overage_price: string;
  features: Record<string, any>;
  enabled: boolean;
}

export interface AccountWithPlan {
  id: string;
  owner_user_id: string;
  plan_id: string | null;
  plan_expires_at: Date | null;
  balance_cents: number;
  region: string;
  month_used: number;
  month_reset_at: Date;
  plan: PlanRow | null;
}

const SELECT_ACCOUNT = `
  SELECT a.*, row_to_json(p) AS plan
  FROM accounts a LEFT JOIN plans p ON p.id = a.plan_id`;

export async function getAccountByUser(userId: string): Promise<AccountWithPlan | null> {
  const r = await pool.query(`${SELECT_ACCOUNT} WHERE a.owner_user_id = $1`, [userId]);
  return r.rows[0] ?? null;
}

export async function getAccountById(id: string): Promise<AccountWithPlan | null> {
  const r = await pool.query(`${SELECT_ACCOUNT} WHERE a.id = $1`, [id]);
  return r.rows[0] ?? null;
}

/** 月窗到点 → 惰性重置已用并把重置日推到下月。返回是否重置。 */
export async function resetMonthIfDue(accountId: string): Promise<boolean> {
  const r = await pool.query(
    `UPDATE accounts
       SET month_used = 0,
           month_reset_at = date_trunc('month', now()) + interval '1 month'
     WHERE id = $1 AND month_reset_at <= now()
     RETURNING id`,
    [accountId],
  );
  return (r.rowCount ?? 0) > 0;
}

/** 原子累加月度已用(并发安全)。tokens 可正可负(负=对账退还)。 */
export async function addMonthUsed(accountId: string, tokens: number): Promise<void> {
  await pool.query("UPDATE accounts SET month_used = month_used + $1 WHERE id = $2", [tokens, accountId]);
}

/**
 * 原子条件预扣月额度（关闭配额竞态的核心）：
 * 仅当 预扣后不超上限 时才累加并返回 true；否则不动数据、返回 false。
 * limit<=0 视为不限量，直接累加。单条 UPDATE 由 PG 行锁保证并发下不会被穿透。
 */
export async function reserveMonthUsed(accountId: string, est: number, limit: number): Promise<boolean> {
  if (limit <= 0) {
    await addMonthUsed(accountId, est);
    return true;
  }
  const r = await pool.query(
    `UPDATE accounts SET month_used = month_used + $1
       WHERE id = $2 AND month_used + $1 <= $3
     RETURNING id`,
    [est, accountId, limit],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function listPlans(): Promise<PlanRow[]> {
  const r = await pool.query<PlanRow>("SELECT * FROM plans WHERE enabled = true ORDER BY price_cents ASC");
  return r.rows;
}

export async function setAccountPlanByUser(userId: string, planCode: string): Promise<void> {
  await pool.query(
    `UPDATE accounts SET plan_id = (SELECT id FROM plans WHERE code = $1)
     WHERE owner_user_id = $2`,
    [planCode, userId],
  );
}

/** 为新用户创建账户(B2C 1:1)。幂等。 */
export async function createAccountForUser(userId: string, planCode = "free"): Promise<void> {
  await pool.query(
    `INSERT INTO accounts(owner_user_id, plan_id)
     VALUES($1, (SELECT id FROM plans WHERE code = $2))
     ON CONFLICT (owner_user_id) DO NOTHING`,
    [userId, planCode],
  );
}
