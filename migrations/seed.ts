/**
 * 种子脚本（幂等，可重复执行）：
 *   1) 若无 superadmin，则按 SEED_ADMIN_USERNAME/PASSWORD 创建一个
 *   2) 若无任何模型，则插入默认 deepseek-chat(enabled)
 *   3) 若配置了 DOUBAO_VISION_ENDPOINT + ARK_API_KEY，则 upsert 豆包视觉模型(火山方舟)
 * 用法：npm run seed
 */
import "dotenv/config";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";
import { encryptSecret } from "../src/utils/crypto"; // 复用信封加密：密钥密文入库(BR-密钥1)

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

  // 3) 豆包视觉模型（火山方舟，OpenAI 兼容）。仅当配置了接入点 + 密钥时落库。
  //    name 必须用接入点 ID(ep-...)——方舟按 endpoint 调用，纯模型名会 404。
  //    幂等：ON CONFLICT(name) 时只刷新别名/地址/密钥(不动 enabled，尊重后台手动启停)。
  //    定价为占位值(元/1k token)，请按「火山方舟-定价」核对后于后台调整。
  const dbEndpoint = process.env.DOUBAO_VISION_ENDPOINT?.trim();
  const dbKey = process.env.ARK_API_KEY?.trim();
  if (dbEndpoint && dbKey) {
    const alias = process.env.DOUBAO_VISION_ALIAS?.trim() || "豆包·视觉(Doubao-Seed)";
    const baseUrl = process.env.DOUBAO_BASE_URL?.trim() || "https://ark.cn-beijing.volces.com/api/v3";
    const env = encryptSecret(dbKey); // 信封加密：库里只存密文
    await pool.query(
      `INSERT INTO models(name, alias, enabled, input_price, output_price, base_url, api_key_enc, api_key_dek)
       VALUES($1,$2,true,0.0012,0.0024,$3,$4,$5)
       ON CONFLICT (name) DO UPDATE
         SET alias=EXCLUDED.alias, base_url=EXCLUDED.base_url,
             api_key_enc=EXCLUDED.api_key_enc, api_key_dek=EXCLUDED.api_key_dek, api_key=NULL`,
      [dbEndpoint, alias, baseUrl, env.enc, env.dek],
    );
    console.log(`✅ 已 upsert 豆包视觉模型：${alias}（${dbEndpoint}）`);
  } else {
    console.log("⏭  未配置 DOUBAO_VISION_ENDPOINT/ARK_API_KEY，跳过豆包视觉模型");
  }

  console.log("🎉 种子完成");
  await pool.end();
}

main().catch((err) => {
  console.error("❌ 种子失败：", err);
  process.exit(1);
});
