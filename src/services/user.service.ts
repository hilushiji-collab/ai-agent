/** 超管的用户管理业务。含"至少保留一个超管""不能操作自己"等业务规则。 */
import * as repo from "../repositories/user.repo";
import { addAudit } from "../repositories/audit.repo";
import { createAccountForUser, setAccountPlanByUser } from "../repositories/account.repo";
import { hashMd5Password } from "../utils/hash";
import { bumpTokenVersion } from "./session.service";
import { Errors } from "../errors";

export async function list(page: number, pageSize: number, keyword: string) {
  const { items, total } = await repo.listUsers(page, pageSize, keyword);
  return { items: items.map(repo.toApiUser), total };
}

export async function create(
  actorId: string,
  body: { username: string; password: string; role: string; plan?: string },
) {
  if (await repo.findByUsername(body.username)) throw Errors.conflict("用户名已存在");
  const row = await repo.createUser({
    username: body.username,
    passwordHash: await hashMd5Password(body.password), // 前端已 md5，这里 bcrypt
    role: body.role === "superadmin" ? "superadmin" : "user",
    limitMonth: 0, // 额度改由套餐决定，users 表的旧字段不再使用
    limitWeek: 0,
    limit5h: 0,
  });
  // B2C：为新用户建账户并分配套餐(默认 free)
  await createAccountForUser(row.id, body.plan || "free");
  await addAudit(actorId, "create_user", "user", row.id, { username: body.username, role: row.role, plan: body.plan || "free" });
  return repo.toApiUser(row);
}

export async function update(actorId: string, id: string, body: Record<string, any>) {
  const target = await repo.findById(id);
  if (!target) throw Errors.notFound("用户不存在");

  // BR-U1：不能把最后一个 active 超管降级/禁用
  const willDemote = body.role && body.role !== "superadmin" && target.role === "superadmin";
  const willDisable = body.status === "disabled" && target.status === "active" && target.role === "superadmin";
  if (willDemote || willDisable) {
    if ((await repo.countActiveAdmins(id)) < 1) {
      throw Errors.badRequest("系统至少保留一个启用的超级管理员");
    }
  }

  await repo.updateUser(id, body);
  // 改套餐(B2C：作用于账户)
  if (body.plan) await setAccountPlanByUser(id, body.plan);
  // 改角色/禁用 → 立即吊销该用户已签发的 token(role 不再烤死、封号即时生效)
  if (body.role !== undefined || body.status !== undefined) await bumpTokenVersion(id);
  await addAudit(actorId, "update_user", "user", id, body);
}

export async function resetPassword(actorId: string, id: string, newMd5: string) {
  const target = await repo.findById(id);
  if (!target) throw Errors.notFound("用户不存在");
  await repo.setPassword(id, await hashMd5Password(newMd5));
  await bumpTokenVersion(id); // 重置密码 → 该用户旧 token 立即失效
  await addAudit(actorId, "reset_password", "user", id);
}

export async function recharge(actorId: string, id: string) {
  await repo.rechargeMonth(id);
  await addAudit(actorId, "recharge", "user", id);
}

export async function remove(actorId: string, id: string) {
  if (String(actorId) === String(id)) throw Errors.badRequest("不能删除自己");
  const target = await repo.findById(id);
  if (!target) throw Errors.notFound("用户不存在");
  if (target.role === "superadmin" && (await repo.countActiveAdmins(id)) < 1) {
    throw Errors.badRequest("系统至少保留一个启用的超级管理员");
  }
  await bumpTokenVersion(id); // 删除前吊销其 token
  await repo.deleteUser(id);
  await addAudit(actorId, "delete_user", "user", id);
}
