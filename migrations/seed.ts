/**
 * 种子脚本（幂等，可重复执行）：
 *   1) 若无 superadmin，则按 SEED_ADMIN_USERNAME/PASSWORD 创建一个
 *   2) 若无任何模型，则插入默认 deepseek-chat(enabled)
 * 用法：npm run seed
 */
import "dotenv/config";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const md5 = (t: string) => crypto.createHash("md5").update(t).digest("hex");

async function main() {
  // 1) 超管
  const admin = await pool.query("SELECT 1 FROM users WHERE role='superadmin' LIMIT 1");
  if (!admin.rowCount) {
    const username = process.env.SEED_ADMIN_USERNAME || "admin";
    const password = process.env.SEED_ADMIN_PASSWORD || "admin12345";
    const hash = await bcrypt.hash(md5(password), 10); // bcrypt(md5(明文))
    await pool.query(
      `INSERT INTO users(username, password_hash, role, status, limit_month, limit_week, limit_5h)
       VALUES($1,$2,'superadmin','active',0,0,0)`, // 超管默认不限额
      [username, hash],
    );
    console.log(`✅ 已创建超管：${username} / ${password}（请尽快改密）`);
  } else {
    console.log("⏭  已存在超管，跳过");
  }

  // 1b) 确保每个用户都有账户(B2C 1:1)。新库里 005 回填时还没用户，需在此兜底。
  //     缺账户的用户默认给 pro 套餐(主要是种子超管)。
  const acct = await pool.query(
    `INSERT INTO accounts(owner_user_id, plan_id)
       SELECT u.id, (SELECT id FROM plans WHERE code='pro')
       FROM users u
       WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.owner_user_id = u.id)
     RETURNING id`,
  );
  if (acct.rowCount) console.log(`✅ 为 ${acct.rowCount} 个缺账户的用户补建账户`);

  // 2) 默认模型
  const model = await pool.query("SELECT 1 FROM models LIMIT 1");
  if (!model.rowCount) {
    await pool.query(
      `INSERT INTO models(name, alias, enabled, input_price, output_price)
       VALUES('deepseek-chat','DeepSeek 通用',true,0.001,0.002)`,
    );
    console.log("✅ 已插入默认模型 deepseek-chat");
  } else {
    console.log("⏭  已存在模型，跳过");
  }

  console.log("🎉 种子完成");
  await pool.end();
}

main().catch((err) => {
  console.error("❌ 种子失败：", err);
  process.exit(1);
});
