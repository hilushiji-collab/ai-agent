/**
 * API Key 数据访问层（仅 SQL）：api_keys 表。
 * createApiKey（创建）/ listApiKeys（按账户列出）/ revokeApiKey（吊销）。
 * resolveByHash（按密钥哈希解析到有效用户，供鉴权）/ touchApiKey（更新最后使用时间）。
 */
import { pool } from "../infra/db";

export interface ApiKeyRow {
  id: string;
  account_id: string;
  name: string;
  key_prefix: string;
  last_used_at: Date | null;
  revoked: boolean;
  created_at: Date;
}

export async function createApiKey(accountId: string, name: string, prefix: string, hash: string): Promise<ApiKeyRow> {
  const r = await pool.query<ApiKeyRow>(
    `INSERT INTO api_keys(account_id, name, key_prefix, key_hash)
     VALUES($1,$2,$3,$4) RETURNING id, account_id, name, key_prefix, last_used_at, revoked, created_at`,
    [accountId, name, prefix, hash],
  );
  return r.rows[0];
}

export async function listApiKeys(accountId: string): Promise<ApiKeyRow[]> {
  const r = await pool.query<ApiKeyRow>(
    `SELECT id, account_id, name, key_prefix, last_used_at, revoked, created_at
     FROM api_keys WHERE account_id=$1 ORDER BY id DESC`,
    [accountId],
  );
  return r.rows;
}

export async function revokeApiKey(accountId: string, id: string): Promise<boolean> {
  const r = await pool.query("UPDATE api_keys SET revoked=true WHERE id=$1 AND account_id=$2", [id, accountId]);
  return (r.rowCount ?? 0) > 0;
}

/** 用哈希解析有效 API Key → 对应用户(供鉴权)。 */
export async function resolveByHash(hash: string): Promise<{ keyId: string; uid: string; role: "superadmin" | "user" } | null> {
  const r = await pool.query<{ key_id: string; uid: string; role: "superadmin" | "user" }>(
    `SELECT k.id AS key_id, u.id AS uid, u.role AS role
     FROM api_keys k JOIN accounts a ON a.id=k.account_id JOIN users u ON u.id=a.owner_user_id
     WHERE k.key_hash=$1 AND k.revoked=false AND u.status='active'`,
    [hash],
  );
  const row = r.rows[0];
  if (!row) return null;
  return { keyId: row.key_id, uid: String(row.uid), role: row.role };
}

export async function touchApiKey(keyId: string): Promise<void> {
  await pool.query("UPDATE api_keys SET last_used_at=now() WHERE id=$1", [keyId]);
}
