/**
 * 超量计费单元测试（余额扣费 + 对账退差 + 充值闭环）。
 * 用法：npx tsx tests/overage-billing.ts   (需 docker PG/Redis 在跑，不打 LLM)
 *
 * 验证：
 *   ① 配额内：正常预扣，不动余额
 *   ② 超量放行：月额度用尽后从余额按超量单价原子扣费，month_used 允许超过 quota
 *   ③ 对账退差：真实用量 < 预扣 → 多扣的余额退回
 *   ④ 余额不足：超量金额 > 余额 → 402，且不改账（month_used/余额不变）
 *   ⑤ 不可超量(overage_price=0)：月额度用尽即硬封顶 402，即使有余额（防滥用）
 *   ⑥ checkQuota：月额度用尽但具备超量条件时放行（与真实放行口径一致）
 *   ⑦ 充值闭环：下充值单 → 模拟支付 → 余额到账
 */
import { pool } from "../src/infra/db";
import { redis } from "../src/infra/redis";
import { getAccountByUser } from "../src/repositories/account.repo";
import { reserveQuota, settleQuota, checkQuota } from "../src/services/quota.service";
import { createRechargeOrder, fulfillOrder } from "../src/services/billing.service";

let pass = 0;
const fails: string[] = [];
const check = (name: string, cond: boolean, extra = "") => {
  if (cond) {
    pass++;
    console.log("  ✅ " + name);
  } else {
    fails.push(name);
    console.log("  ❌ " + name + (extra ? "  → " + extra : ""));
  }
};

const RATE = 0.0001; // 元/token：100 token 超量 = 100*0.0001*100 = 1 分（便于核对）
const LIMIT = 1000; // 月额度(token)

let userId = "";
let accountId = "";

/** 直接设定账户的月用量与余额（绕过业务，构造测试态）。 */
async function setState(monthUsed: number, balanceCents: number, overagePrice = RATE) {
  await pool.query("UPDATE accounts SET month_used=$1, balance_cents=$2 WHERE id=$3", [monthUsed, balanceCents, accountId]);
  await pool.query("UPDATE plans SET overage_price=$1 WHERE code='test_overage_plan'", [overagePrice]);
}
async function reload() {
  return (await getAccountByUser(userId))!;
}
async function balance() {
  const r = await pool.query<{ balance_cents: string; month_used: string }>(
    "SELECT balance_cents, month_used FROM accounts WHERE id=$1",
    [accountId],
  );
  return { cents: Number(r.rows[0].balance_cents), monthUsed: Number(r.rows[0].month_used) };
}

async function setup() {
  await pool.query(
    `INSERT INTO plans(code, name, price_cents, quota_tokens, overage_price, features)
     VALUES('test_overage_plan','超量测试套餐',100,$1,$2,'{"models":["*"]}')
     ON CONFLICT (code) DO UPDATE SET quota_tokens=$1, overage_price=$2`,
    [LIMIT, RATE],
  );
  const u = await pool.query<{ id: string }>(
    `INSERT INTO users(username, password_hash, role) VALUES($1,'x','user') RETURNING id`,
    ["__overage_test_" + Math.floor(Date.now() % 1e9)],
  );
  userId = u.rows[0].id;
  const a = await pool.query<{ id: string }>(
    `INSERT INTO accounts(owner_user_id, plan_id) VALUES($1,(SELECT id FROM plans WHERE code='test_overage_plan')) RETURNING id`,
    [userId],
  );
  accountId = a.rows[0].id;
}

async function cleanup() {
  if (accountId) {
    await redis.del(...(await redis.keys(`q:*:${accountId}:*`)).concat(["__noop__"]));
    await pool.query("DELETE FROM orders WHERE account_id=$1", [accountId]);
  }
  if (userId) await pool.query("DELETE FROM users WHERE id=$1", [userId]); // 级联删 account
  await pool.query("DELETE FROM plans WHERE code='test_overage_plan'");
}

async function main() {
  await setup();
  try {
    // ① 配额内：不动余额
    await setState(0, 100);
    let acc = await reload();
    let r = await reserveQuota(acc, 500);
    check("① 配额内放行(viaOverage=false)", r.enforced && !r.viaOverage);
    await settleQuota(r, 400);
    let b = await balance();
    check("① 余额未变 & month_used=400", b.cents === 100 && b.monthUsed === 400, JSON.stringify(b));

    // ② 超量放行 + ③ 对账退差
    await setState(900, 100);
    acc = await reload();
    r = await reserveQuota(acc, 300); // 余 100 配额 + 200 超量 → 扣 ceil(200*0.0001*100)=2 分
    check("② 超量放行(viaOverage=true)", r.viaOverage && r.overageEstTokens === 200, JSON.stringify(r));
    b = await balance();
    check("② 预扣 2 分(100→98) & month_used=1200", b.cents === 98 && b.monthUsed === 1200, JSON.stringify(b));
    await settleQuota(r, 150); // 真实 150：超量真实=50 → 1 分；退回 1 分；month_used -=150
    b = await balance();
    check("③ 对账退差(98→99) & month_used=1050", b.cents === 99 && b.monthUsed === 1050, JSON.stringify(b));

    // ④ 余额不足 → 402，不改账
    await setState(900, 1); // 超量需 2 分，仅 1 分
    acc = await reload();
    let threw = false;
    try {
      await reserveQuota(acc, 300);
    } catch {
      threw = true;
    }
    b = await balance();
    check("④ 余额不足抛 402", threw);
    check("④ 不改账(余额=1, month_used=900)", b.cents === 1 && b.monthUsed === 900, JSON.stringify(b));

    // ⑤ 不可超量(overage_price=0)：硬封顶
    await setState(1000, 100, 0);
    acc = await reload();
    threw = false;
    try {
      await reserveQuota(acc, 100);
    } catch {
      threw = true;
    }
    check("⑤ 不可超量套餐月度用尽即 402(有余额也不放行)", threw);

    // ⑥ checkQuota：用尽但可超量 → 放行；不可超量 → 拦截
    await setState(1000, 100, RATE);
    acc = await reload();
    let deferOk = true;
    try {
      await checkQuota(acc);
    } catch {
      deferOk = false;
    }
    check("⑥ checkQuota 对可超量账户放行", deferOk);
    await setState(1000, 0, RATE); // 无余额 → 不具备超量条件
    acc = await reload();
    threw = false;
    try {
      await checkQuota(acc);
    } catch {
      threw = true;
    }
    check("⑥ checkQuota 对无余额账户仍拦截", threw);

    // ⑦ 充值闭环：下单 → 模拟支付 → 到账
    await setState(0, 0, RATE);
    const order = await createRechargeOrder(userId, 5000);
    const res: any = await fulfillOrder(userId, order.orderId);
    b = await balance();
    check("⑦ 充值到账(0→5000 分)", res.recharge === true && b.cents === 5000, JSON.stringify({ res, b }));
    // 幂等：重复支付不重复入账
    const again: any = await fulfillOrder(userId, order.orderId);
    b = await balance();
    check("⑦ 重复支付幂等(余额仍 5000)", again.alreadyProcessed === true && b.cents === 5000, JSON.stringify(b));
  } finally {
    await cleanup();
  }

  console.log(`\n${pass} 通过, ${fails.length} 失败`);
  if (fails.length) {
    console.log("失败项: " + fails.join(", "));
    process.exit(1);
  }
  await pool.end();
  await redis.quit();
}

main().catch((e) => {
  console.error("测试异常:", e);
  process.exit(1);
});
