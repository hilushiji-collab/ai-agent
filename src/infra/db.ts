/** PostgreSQL 基础设施：创建全局连接池，并提供健康检查与优雅关闭。 */
import pg from "pg";
import { config } from "../config";

/** PostgreSQL 连接池（全局复用）。 */
export const pool = new pg.Pool({ connectionString: config.databaseUrl });

/** 健康检查用：能查通即认为 PG 正常。 */
export async function pingDb(): Promise<void> {
  await pool.query("SELECT 1");
}

export async function closeDb(): Promise<void> {
  await pool.end();
}
