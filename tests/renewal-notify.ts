/**
 * 自动续费 + 到期提醒单元测试（mock 支付/通知 Provider，确定性，不外发、不打 LLM）。
 * 用法：npx tsx tests/renewal-notify.ts   (需 docker PG/Redis 在跑)
 *
 * 验证：
 *   ① 开启自动续费：写入 auto_renew + 免密代扣签约号(mock_contract_*)
 *   ② 到期续费成功：免密扣款 → 生成已支付订单 → 到期日 +30 天 → 月用量重置
 *   ③ 未签约：续费失败、不延期、不重置（提醒用户手动处理）
 *   ④ 到期提醒：给即将到期且未开续费者发提醒并打去重标记
 *   ⑤ 提醒去重：标记后同周期不再进入提醒队列
 *   ⑥ 关闭自动续费
 */
import { pool } from "../src/infra/db";
import { redis } from "../src/infra/redis";
import { getAccountByUser, findExpiringForReminder } from "../src/repositories/account.repo";
import { setAutoRenew, runDueRenewals, runExpiryReminders } from "../src/services/renewal.service";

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

const DAY = 24 * 60 * 60 * 1000;
let userId = "";
let accountId = "";

async function setExpiry(hoursFromNow: number) {
  await pool.query(`UPDATE accounts SET plan_expires_at = now() + ($1 || ' hours')::interval WHERE id=$2`, [
    hoursFromNow,
    accountId,
  ]);
}
async function reload() {
  return (await getAccountByUser(userId))!;
}
async function paidOrders() {
  const r = await pool.query("SELECT * FROM orders WHERE account_id=$1 AND status='paid'", [accountId]);
  return r.rowCount ?? 0;
}

async function setup() {
  await pool.query(
    `INSERT INTO plans(code, name, price_cents, quota_tokens, overage_price, features)
     VALUES('test_renew_plan','续费测试套餐',2900,2000000,0,'{"models":["*"]}')
     ON CONFLICT (code) DO UPDATE SET price_cents=2900`,
  );
  const phone = "13" + String(Date.now()).slice(-9);
  const u = await pool.query<{ id: string }>(
    `INSERT INTO users(username, password_hash, role, phone) VALUES($1,'x','user',$2) RETURNING id`,
    ["__renew_test_" + String(Date.now()).slice(-6), phone],
  );
  userId = u.rows[0].id;
  const a = await pool.query<{ id: string }>(
    `INSERT INTO accounts(owner_user_id, plan_id, plan_expires_at)
     VALUES($1,(SELECT id FROM plans WHERE code='test_renew_plan'), now() + interval '12 hours') RETURNING id`,
    [userId],
  );
  accountId = a.rows[0].id;
}

async function cleanup() {
  if (accountId) await pool.query("DELETE FROM orders WHERE account_id=$1", [accountId]);
  if (userId) await pool.query("DELETE FROM users WHERE id=$1", [userId]); // 级联删 account
  await pool.query("DELETE FROM plans WHERE code='test_renew_plan'");
}

async function main() {
  await setup();
  try {
    // ① 开启自动续费
    await setAutoRenew(userId, true, "test_renew_plan");
    let acc = await reload();
    check("① auto_renew 已开启 + 签约号已写入", acc.auto_renew === true && !!acc.pay_contract && acc.pay_contract.startsWith("mock_contract"), JSON.stringify({ ar: acc.auto_renew, c: acc.pay_contract }));

    // ② 到期续费成功
    await setExpiry(12); // 12 小时后到期，落在默认 1 天续费窗内
    await pool.query("UPDATE accounts SET month_used=123456 WHERE id=$1", [accountId]);
    const before = await reload();
    const r2 = await runDueRenewals(1 * DAY);
    const after = await reload();
    check("② 续费任务统计 renewed≥1", r2.renewed >= 1, JSON.stringify(r2));
    check(
      "② 到期日延长 ~30 天",
      new Date(after.plan_expires_at!).getTime() - new Date(before.plan_expires_at!).getTime() > 29 * DAY,
      `${before.plan_expires_at} → ${after.plan_expires_at}`,
    );
    check("② 月用量已重置(123456→0)", Number(after.month_used) === 0, String(after.month_used));
    check("② 生成已支付续费订单", (await paidOrders()) >= 1);

    // ③ 未签约 → 续费失败、不延期、不重置
    await pool.query("UPDATE accounts SET pay_contract=NULL, month_used=777 WHERE id=$1", [accountId]);
    await setExpiry(12);
    const beforeFail = await reload();
    const r3 = await runDueRenewals(1 * DAY);
    const afterFail = await reload();
    check("③ 未签约续费失败 failed≥1", r3.failed >= 1, JSON.stringify(r3));
    check(
      "③ 未续期(到期日未显著变化)",
      Math.abs(new Date(afterFail.plan_expires_at!).getTime() - new Date(beforeFail.plan_expires_at!).getTime()) < DAY,
    );
    check("③ 月用量未被重置(仍 777)", Number(afterFail.month_used) === 777, String(afterFail.month_used));

    // ④ 到期提醒（关掉自动续费，2 天后到期）
    await pool.query("UPDATE accounts SET auto_renew=false, expiry_notified_at=NULL WHERE id=$1", [accountId]);
    await setExpiry(48);
    const r4 = await runExpiryReminders(3 * DAY);
    const afterRemind = await reload();
    check("④ 提醒任务 reminded≥1", r4.reminded >= 1, JSON.stringify(r4));
    check("④ 已打到期提醒去重标记", afterRemind.expiry_notified_at !== null);

    // ⑤ 去重：本账户不再进入提醒队列
    const stillDue = (await findExpiringForReminder(3 * DAY)).some((x) => String(x.account_id) === String(accountId));
    check("⑤ 同周期不再重复提醒(已从队列剔除)", !stillDue);

    // ⑥ 关闭自动续费
    await setAutoRenew(userId, false);
    check("⑥ auto_renew 已关闭", (await reload()).auto_renew === false);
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
