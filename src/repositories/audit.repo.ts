/**
 * 审计日志数据访问层（仅 SQL）：audit_logs 表。
 * addAudit（记一条管理写操作）/ listAudit（分页查询，联 users 取操作人名）。
 */
import { pool } from "../infra/db";

/** 记一条审计日志（管理写操作可追责）。 */
export async function addAudit(
  actorId: string,
  action: string,
  targetType: string,
  targetId: string,
  detail?: Record<string, any>,
): Promise<void> {
  await pool.query(
    `INSERT INTO audit_logs(actor_id, action, target_type, target_id, detail)
     VALUES($1,$2,$3,$4,$5)`,
    [actorId, action, targetType, targetId, detail ? JSON.stringify(detail) : null],
  );
}

export async function listAudit(page: number, pageSize: number) {
  const offset = (page - 1) * pageSize;
  const r = await pool.query(
    `SELECT a.*, u.username AS actor_name
     FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id
     ORDER BY a.id DESC LIMIT $1 OFFSET $2`,
    [pageSize, offset],
  );
  return r.rows;
}
