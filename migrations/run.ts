/**
 * 极简迁移执行器：
 * 按文件名顺序执行 migrations 下的 *.sql，已执行过的记录在 schema_migrations 表，避免重复。
 * 用法：npm run migrate
 */
import "dotenv/config";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import pg from "pg";

// 优先用项目根的 migrations/ (dev: tsx 在源码旁; prod: cwd=/app 下的 migrations/)，
// 兜底用本文件所在目录(源码运行时)。
const cwdMig = resolve(process.cwd(), "migrations");
const here = existsSync(cwdMig) ? cwdMig : dirname(fileURLToPath(import.meta.url));
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name TEXT PRIMARY KEY,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
     )`
  );

  const files = (await readdir(here)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const done = await pool.query("SELECT 1 FROM schema_migrations WHERE name = $1", [file]);
    if (done.rowCount) {
      console.log(`⏭  跳过(已执行) ${file}`);
      continue;
    }
    const sql = await readFile(join(here, file), "utf8");
    await pool.query("BEGIN");
    try {
      await pool.query(sql);
      await pool.query("INSERT INTO schema_migrations(name) VALUES($1)", [file]);
      await pool.query("COMMIT");
      console.log(`✅ 已执行 ${file}`);
    } catch (err) {
      await pool.query("ROLLBACK");
      throw err;
    }
  }
  console.log("🎉 迁移完成");
  await pool.end();
}

main().catch((err) => {
  console.error("❌ 迁移失败：", err);
  process.exit(1);
});
