/**
 * 账户与套餐数据访问层（仅 SQL）：accounts/plans 表。
 * 查询：getAccountByUser / getAccountById / listPlans，按用户设套餐 setAccountPlanByUser，建账户 createAccountForUser。
 * 配额：resetMonthIfDue（月窗重置）/ addMonthUsed / reserveMonthUsed（原子预扣）/ reserveOverage（超量扣余额）。
 * 计费与续费：adjustBalance（调余额）/ setAutoRenew / applyRenewal / findDueRenewals / findExpiringForReminder / markExpiryNotified。
 */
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
  auto_renew: boolean;
  pay_contract: string | null;
  expiry_notified_at: Date | null;
  plan: PlanRow | null;
}

/** 续费/提醒任务用的账户视图（联用户拿手机号、联套餐拿价格）。 */
export interface DueAccountRow {
  account_id: string;
  user_id: string;
  phone: string | null;
  plan_id: string;
  plan_code: string;
  plan_name: string;
  price_cents: number;
  pay_contract: string | null;
  plan_expires_at: Date;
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

/**
 * 超量原子预扣（月额度已满后的放行路径）：在一条 UPDATE 内完成
 *   ① 计算本次超出配额的 token 数 overage = max(0, est - max(0, limit - month_used))
 *   ② 按 overagePrice(元/token) 折算应扣余额(分，向上取整)
 *   ③ 仅当余额足够时：month_used += est 且 balance_cents -= 应扣分
 * 由 PG 行锁保证并发安全（与 reserveMonthUsed 同源思路）。
 * 返回 null = 余额不足（调用方应抛 402）；否则返回本次预扣的 token/分，供对账退差。
 */
export async function reserveOverage(
  accountId: string,
  est: number,
  limit: number,
  overagePrice: number,
): Promise<{ overageTokens: number; reservedCents: number } | null> {
  // 参数：$1=accountId  $2=est(本次预扣token)  $3=limit(月配额)  $4=overagePrice(元/token)
  // calc.overage_tokens = max(0, est - max(0, limit - month_used))
  //   内层 max(0, limit - month_used) = 还剩多少免费配额（用满时为 0，不会变负）
  //   外层 max(0, est - 剩余配额)      = 本次要花钱的超量 token（est 全落配额内时为 0）
  // 应扣分 = CEIL(overage_tokens × 单价 × 100)；WHERE 里同一表达式做“余额够才扣”的原子守卫：
  //   够 → 整条 UPDATE 生效（month_used+est、balance-应扣），返回 1 行；
  //   不够 → 0 行命中、数据不动，函数返回 null（调用方据此抛 402）。
  // 整体是单条语句，靠 PG 行锁保证并发下不会把余额扣穿（与 reserveMonthUsed 同源思路）。
  const r = await pool.query<{ overage_tokens: string; reserved_cents: string }>(
    `WITH calc AS (
       SELECT id,
              GREATEST(0, $2::bigint - GREATEST(0, $3::bigint - month_used)) AS overage_tokens
       FROM accounts WHERE id = $1
     )
     UPDATE accounts a
        SET month_used    = a.month_used + $2,
            balance_cents = a.balance_cents - CEIL(calc.overage_tokens * $4::numeric * 100)
       FROM calc
      WHERE a.id = calc.id
        AND a.balance_cents >= CEIL(calc.overage_tokens * $4::numeric * 100)
     RETURNING calc.overage_tokens AS overage_tokens,
               CEIL(calc.overage_tokens * $4::numeric * 100)::bigint AS reserved_cents`,
    [accountId, est, limit, overagePrice],
  );
  if ((r.rowCount ?? 0) === 0) return null;
  return {
    overageTokens: Number(r.rows[0].overage_tokens),
    reservedCents: Number(r.rows[0].reserved_cents),
  };
}

/** 原子调整余额(分)。cents 可正可负(正=充值/退差，负=扣费)。 */
export async function adjustBalance(accountId: string, cents: number): Promise<void> {
  if (cents === 0) return;
  await pool.query("UPDATE accounts SET balance_cents = balance_cents + $1 WHERE id = $2", [cents, accountId]);
}

/** 设置自动续费开关（可同时回填免密代扣签约号）。 */
export async function setAutoRenew(userId: string, enabled: boolean, contract?: string | null): Promise<void> {
  await pool.query(
    `UPDATE accounts
        SET auto_renew = $1,
            pay_contract = COALESCE($2, pay_contract)
      WHERE owner_user_id = $3`,
    [enabled, contract ?? null, userId],
  );
}

/** 待自动续费：已开启 auto_renew、付费套餐、将在 beforeMs 内到期。 */
export async function findDueRenewals(beforeMs: number): Promise<DueAccountRow[]> {
  const r = await pool.query<DueAccountRow>(
    `SELECT a.id AS account_id, a.owner_user_id AS user_id, u.phone,
            p.id AS plan_id, p.code AS plan_code, p.name AS plan_name, p.price_cents, a.pay_contract,
            a.plan_expires_at
       FROM accounts a
       JOIN plans p ON p.id = a.plan_id
       JOIN users u ON u.id = a.owner_user_id
      WHERE a.auto_renew = true
        AND p.price_cents > 0
        AND a.plan_expires_at IS NOT NULL
        AND a.plan_expires_at <= now() + ($1::bigint || ' milliseconds')::interval`,
    [Math.floor(beforeMs)],
  );
  return r.rows;
}

/** 待到期提醒：付费套餐、将在 withinMs 内到期、未开自动续费、本周期未提醒过。 */
export async function findExpiringForReminder(withinMs: number): Promise<DueAccountRow[]> {
  const r = await pool.query<DueAccountRow>(
    `SELECT a.id AS account_id, a.owner_user_id AS user_id, u.phone,
            p.id AS plan_id, p.code AS plan_code, p.name AS plan_name, p.price_cents, a.pay_contract,
            a.plan_expires_at
       FROM accounts a
       JOIN plans p ON p.id = a.plan_id
       JOIN users u ON u.id = a.owner_user_id
      WHERE a.auto_renew = false
        AND p.price_cents > 0
        AND a.plan_expires_at IS NOT NULL
        AND a.plan_expires_at > now()                                       -- 尚未过期
        AND a.plan_expires_at <= now() + ($1::bigint || ' milliseconds')::interval  -- 落在“到期前 N 天”窗口
        -- 去重：本计费周期没提醒过才发。正常续费/换套餐时 expiry_notified_at 会被清空(见 applyRenewal)。
        -- 第二个条件是兜底：若标记没清干净，但它早于“本期到期日-40天”，说明是上个周期(30天周期)留下的陈旧标记，
        -- 视为本期未提醒、允许再发。(reminder 只在到期前几天触发，故同期标记必然 > 到期日-40天。)
        AND (a.expiry_notified_at IS NULL OR a.expiry_notified_at < a.plan_expires_at - interval '40 days')`,
    [Math.floor(withinMs)],
  );
  return r.rows;
}

/** 标记“已发到期提醒”（本周期去重）。 */
export async function markExpiryNotified(accountId: string): Promise<void> {
  await pool.query("UPDATE accounts SET expiry_notified_at = now() WHERE id = $1", [accountId]);
}

/** 续费成功：延长到期 +30 天、重置本周期用量、清空到期提醒标记。原子。 */
export async function applyRenewal(accountId: string): Promise<void> {
  await pool.query(
    // GREATEST(plan_expires_at, now())+30天：从“当前到期日”和“现在”里取较晚者再加 30 天——
    //   未过期就提前续费 → 在原到期日上顺延(不丢已付天数)；已过期才续 → 从现在重新计 30 天。
    // expiry_notified_at 清空：进入新周期，到期提醒可重新触发(配合 findExpiringForReminder 去重)。
    `UPDATE accounts
        SET plan_expires_at = GREATEST(plan_expires_at, now()) + interval '30 days',
            month_used = 0,
            month_reset_at = date_trunc('month', now()) + interval '1 month',
            expiry_notified_at = NULL
      WHERE id = $1`,
    [accountId],
  );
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
