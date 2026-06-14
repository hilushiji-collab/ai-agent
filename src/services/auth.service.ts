/** 认证业务：登录、当前用户信息、改密。 */
import { findByUsername, findByLogin, findByPhone, createPhoneUser, findById, setPassword, createUser } from "../repositories/user.repo";
import { createAccountForUser } from "../repositories/account.repo";
import { verifyMd5Password, hashMd5Password } from "../utils/hash";
import { signToken } from "../middleware/auth";
import { getQuotaStatus } from "./quota.service";
import { loadAccount } from "./account.service";
import { bumpTokenVersion, revokeJti } from "./session.service";
import { Errors } from "../errors";

/** 登录：用户名或手机号 + 前端已 md5 的密码。 */
export async function login(login: string, passwordMd5: string) {
  const user = await findByLogin(login);
  // 用户不存在 / 密码错 → 统一文案，不暴露是哪个错（防账号枚举）
  if (!user || !(await verifyMd5Password(passwordMd5, user.password_hash))) {
    throw Errors.badRequest("账号或密码错误");
  }
  if (user.status !== "active") throw Errors.forbidden("账号已被禁用，请联系管理员");

  const token = await signToken(user.id, user.role);
  return { token, user: await me(user.id) };
}

/** 手机号自助注册（B2C，暂不接短信验证码）。 */
export async function registerByPhone(phone: string, passwordMd5: string) {
  if (!/^\+?\d{6,20}$/.test(phone)) throw Errors.badRequest("请输入有效手机号");
  if (await findByPhone(phone)) throw Errors.conflict("该手机号已注册");

  const user = await createPhoneUser(phone, await hashMd5Password(passwordMd5));
  await createAccountForUser(user.id, "free");
  const token = await signToken(user.id, user.role);
  return { token, user: await me(user.id) };
}

/** 自助注册（B2C）：建用户 + 免费账户，注册即登录。密码为前端 md5。 */
export async function register(username: string, passwordMd5: string) {
  if (username.length < 3 || username.length > 32) throw Errors.badRequest("用户名需 3-32 个字符");
  if (await findByUsername(username)) throw Errors.conflict("用户名已存在");

  const user = await createUser({
    username,
    passwordHash: await hashMd5Password(passwordMd5),
    role: "user",
    limitMonth: 0,
    limitWeek: 0,
    limit5h: 0,
  });
  await createAccountForUser(user.id, "free"); // 默认免费套餐

  const token = await signToken(user.id, user.role);
  return { token, user: await me(user.id) };
}

/** 当前用户信息（含套餐与三层额度）。 */
export async function me(uid: string) {
  const user = await findById(uid);
  if (!user) throw Errors.unauthorized();
  const account = await loadAccount(uid);
  const quota = await getQuotaStatus(account);
  return { id: user.id, username: user.username, role: user.role, quota };
}

/** 改自己密码：校验旧密码（均为前端 md5）。改密后吊销其它会话。 */
export async function changePassword(uid: string, oldMd5: string, newMd5: string) {
  const user = await findById(uid);
  if (!user) throw Errors.unauthorized();
  if (!(await verifyMd5Password(oldMd5, user.password_hash))) {
    throw Errors.badRequest("原密码错误");
  }
  await setPassword(uid, await hashMd5Password(newMd5));
  await bumpTokenVersion(uid); // 改密 → 旧 token 全部失效(含当前；前端改密后需重新登录)
}

/** 单设备登出：撤销当前这枚 token。其它设备不受影响。 */
export async function logout(jti: string | undefined, exp: number | undefined) {
  await revokeJti(jti, exp);
}

/** 全部设备登出：版本号 +1，吊销该用户已签发的所有 token。 */
export async function logoutAll(uid: string) {
  await bumpTokenVersion(uid);
}
