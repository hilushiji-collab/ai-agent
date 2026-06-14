/**
 * GDPR / 数据权利（海外合规）：
 *  - 数据导出(可携带权)：导出该用户的全部数据。
 *  - 账号注销(被遗忘权)：删除用户 → 级联删除会话/消息/账户/订单/知识库；用量日志匿名化(user_id 置空)。
 */
import { pool } from "../infra/db";
import { findById } from "../repositories/user.repo";
import { verifyMd5Password } from "../utils/hash";
import { bumpTokenVersion } from "./session.service";
import { Errors } from "../errors";

/** 导出当前用户的全部数据(JSON)。 */
export async function exportData(userId: string) {
  const user = await findById(userId);
  if (!user) throw Errors.unauthorized();

  const account = (await pool.query("SELECT id, plan_id, plan_expires_at, balance_cents, region, created_at FROM accounts WHERE owner_user_id=$1", [userId])).rows[0];
  const conversations = (await pool.query(
    `SELECT c.id, c.title, c.created_at,
            (SELECT json_agg(json_build_object('role', m.role, 'content', m.content, 'createdAt', m.created_at) ORDER BY m.id)
             FROM messages m WHERE m.conversation_id = c.id) AS messages
     FROM conversations c WHERE c.user_id=$1 ORDER BY c.id`,
    [userId],
  )).rows;
  const orders = (await pool.query("SELECT plan_code, amount_cents, status, created_at, paid_at FROM orders WHERE account_id=$1", [account?.id ?? null])).rows;
  const knowledgeBases = (await pool.query("SELECT id, name, created_at FROM knowledge_bases WHERE account_id=$1", [account?.id ?? null])).rows;
  const usageTotal = (await pool.query("SELECT coalesce(sum(total_tokens),0) AS tokens FROM usage_logs WHERE user_id=$1", [userId])).rows[0];

  return {
    exportedAt: new Date().toISOString(),
    user: { id: user.id, username: user.username, role: user.role, createdAt: user.created_at },
    account,
    usage: { totalTokens: Number(usageTotal.tokens) },
    conversations,
    orders,
    knowledgeBases,
  };
}

/** 注销账号：校验密码后删除用户(级联)。不可恢复。 */
export async function deleteAccount(userId: string, passwordMd5: string) {
  const user = await findById(userId);
  if (!user) throw Errors.unauthorized();
  if (user.role === "superadmin") throw Errors.badRequest("超级管理员不可自助注销");
  if (!(await verifyMd5Password(passwordMd5, user.password_hash))) {
    throw Errors.badRequest("密码错误，无法注销");
  }
  await bumpTokenVersion(userId); // 删除前先吊销其 token，避免残留 token 在缓存窗口内仍被放行
  // 删除用户 → 外键级联：accounts/conversations/messages/orders/knowledge_bases/chunks 一并删除；
  // usage_logs.user_id/account_id 为 ON DELETE SET NULL → 匿名化保留(用于财务对账)。
  await pool.query("DELETE FROM users WHERE id=$1", [userId]);
}
