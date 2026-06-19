/**
 * 定时任务入口（由系统 cron / k8s CronJob / 平台 routine 调用）。
 * 用法：
 *   npx tsx scripts/cron.ts renewals    # 发起到期自动续费（免密代扣）
 *   npx tsx scripts/cron.ts reminders   # 给即将到期、未开续费的用户发提醒
 *   npx tsx scripts/cron.ts all         # 两者都跑
 * 生产建议每日各跑一次，例如 crontab：
 *   30 9 * * *  cd /app && node dist/cron.mjs reminders
 *   0  3 * * *  cd /app && node dist/cron.mjs renewals
 */
import { runDueRenewals, runExpiryReminders } from "../src/services/renewal.service";
import { pool } from "../src/infra/db";
import { redis } from "../src/infra/redis";

async function main() {
  const job = process.argv[2] || "all";
  if (job === "renewals" || job === "all") {
    console.log("renewals:", JSON.stringify(await runDueRenewals()));
  }
  if (job === "reminders" || job === "all") {
    console.log("reminders:", JSON.stringify(await runExpiryReminders()));
  }
  if (!["renewals", "reminders", "all"].includes(job)) {
    console.error(`未知任务: ${job}（可用：renewals | reminders | all）`);
    process.exitCode = 2;
  }
  await pool.end();
  await redis.quit();
}

main().catch((err) => {
  console.error("定时任务异常:", err);
  process.exit(1);
});
