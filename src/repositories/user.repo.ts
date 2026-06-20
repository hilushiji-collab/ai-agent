/**
 * 用户数据访问层（仅 SQL）：users 表。
 * 查询：findByUsername / findByLogin（用户名或手机号）/ findByPhone / findById / listUsers（分页，联套餐）。
 * 写入：createUser / createPhoneUser / updateUser（白名单字段）/ setPassword / rechargeMonth（重置月用量）/ deleteUser。
 * 鉴权与约束：getTokenVersion / bumpTokenVersion（吊销已签发 JWT）/ countActiveAdmins。映射：toApiUser（脱敏，剔除 password_hash）。
 */
import { pool } from "../infra/db";

export interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  role: "superadmin" | "user";
  status: "active" | "disabled";
  limit_month: number;
  limit_week: number;
  limit_5h: number;
  month_used: number;
  month_reset_at: Date;
  created_at: Date;
  token_version: number; // 鉴权吊销：自增即让该用户已签发的 JWT 全部失效
  plan_code?: string | null; // 来自关联账户的套餐(列表 join 出来)
}

export async function findByUsername(username: string): Promise<UserRow | null> {
  const r = await pool.query<UserRow>("SELECT * FROM users WHERE username=$1", [username]);
  return r.rows[0] ?? null;
}

/** 按用户名或手机号查找（登录支持两者）。 */
export async function findByLogin(login: string): Promise<UserRow | null> {
  const r = await pool.query<UserRow>("SELECT * FROM users WHERE username=$1 OR phone=$1", [login]);
  return r.rows[0] ?? null;
}

export async function findByPhone(phone: string): Promise<UserRow | null> {
  const r = await pool.query<UserRow>("SELECT * FROM users WHERE phone=$1", [phone]);
  return r.rows[0] ?? null;
}

/** 创建手机号用户。 */
export async function createPhoneUser(phone: string, passwordHash: string): Promise<UserRow> {
  const r = await pool.query<UserRow>(
    `INSERT INTO users(username, phone, password_hash, role, limit_month, limit_week, limit_5h)
     VALUES($1,$1,$2,'user',0,0,0) RETURNING *`,
    [phone, passwordHash],
  );
  return r.rows[0];
}

export async function findById(id: string): Promise<UserRow | null> {
  const r = await pool.query<UserRow>("SELECT * FROM users WHERE id=$1", [id]);
  return r.rows[0] ?? null;
}

export async function listUsers(page: number, pageSize: number, keyword: string) {
  const offset = (page - 1) * pageSize;
  const like = `%${keyword}%`;
  const items = await pool.query<UserRow>(
    `SELECT u.*, p.code AS plan_code
     FROM users u
     LEFT JOIN accounts a ON a.owner_user_id = u.id
     LEFT JOIN plans p ON p.id = a.plan_id
     WHERE ($1='' OR u.username ILIKE $2)
     ORDER BY u.id DESC LIMIT $3 OFFSET $4`,
    [keyword, like, pageSize, offset],
  );
  const total = await pool.query<{ count: string }>(
    `SELECT count(*) FROM users WHERE ($1='' OR username ILIKE $2)`,
    [keyword, like],
  );
  return { items: items.rows, total: Number(total.rows[0].count) };
}

export async function createUser(u: {
  username: string;
  passwordHash: string;
  role: string;
  limitMonth: number;
  limitWeek: number;
  limit5h: number;
}): Promise<UserRow> {
  const r = await pool.query<UserRow>(
    `INSERT INTO users(username, password_hash, role, limit_month, limit_week, limit_5h)
     VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
    [u.username, u.passwordHash, u.role, u.limitMonth, u.limitWeek, u.limit5h],
  );
  return r.rows[0];
}

export async function updateUser(id: string, fields: Record<string, any>): Promise<void> {
  // 只允许更新白名单字段（防注入额外列）
  const allowed: Record<string, string> = {
    role: "role",
    status: "status",
    limitMonth: "limit_month",
    limitWeek: "limit_week",
    limit5h: "limit_5h",
  };
  const sets: string[] = [];
  const vals: any[] = [];
  for (const [k, col] of Object.entries(allowed)) {
    if (fields[k] !== undefined) {
      vals.push(fields[k]);
      sets.push(`${col}=$${vals.length}`);
    }
  }
  if (!sets.length) return;
  vals.push(id);
  await pool.query(`UPDATE users SET ${sets.join(", ")}, updated_at=now() WHERE id=$${vals.length}`, vals);
}

export async function setPassword(id: string, passwordHash: string): Promise<void> {
  await pool.query("UPDATE users SET password_hash=$1, updated_at=now() WHERE id=$2", [passwordHash, id]);
}

/** 充值：重置本月已用并把重置日推到下月。 */
export async function rechargeMonth(id: string): Promise<void> {
  await pool.query(
    `UPDATE users SET month_used=0,
       month_reset_at = date_trunc('month', now()) + interval '1 month'
     WHERE id=$1`,
    [id],
  );
}

export async function deleteUser(id: string): Promise<void> {
  await pool.query("DELETE FROM users WHERE id=$1", [id]);
}

/** 读取 token 版本号(用户不存在视为 0)。 */
export async function getTokenVersion(id: string): Promise<number> {
  const r = await pool.query<{ token_version: number }>("SELECT token_version FROM users WHERE id=$1", [id]);
  return r.rows[0] ? Number(r.rows[0].token_version) : 0;
}

/** token 版本号 +1，返回新值。使该用户已签发的所有 JWT 失效(吊销)。 */
export async function bumpTokenVersion(id: string): Promise<number> {
  const r = await pool.query<{ token_version: number }>(
    "UPDATE users SET token_version = token_version + 1, updated_at=now() WHERE id=$1 RETURNING token_version",
    [id],
  );
  return r.rows[0] ? Number(r.rows[0].token_version) : 0;
}

/** 统计 active 超管数量（用于"至少保留一个超管"约束）。 */
export async function countActiveAdmins(excludeId?: string): Promise<number> {
  const r = await pool.query<{ count: string }>(
    `SELECT count(*) FROM users WHERE role='superadmin' AND status='active' AND ($1::bigint IS NULL OR id<>$1)`,
    [excludeId ?? null],
  );
  return Number(r.rows[0].count);
}

/** 映射成 API 输出（camelCase，剔除 password_hash）。 */
export function toApiUser(u: UserRow) {
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    status: u.status,
    limitMonth: Number(u.limit_month),
    limitWeek: Number(u.limit_week),
    limit5h: Number(u.limit_5h),
    monthUsed: Number(u.month_used),
    plan: u.plan_code ?? null, // 套餐 code
    createdAt: u.created_at,
  };
}
