/**
 * 密码哈希工具。
 * 密码链路：前端 md5(明文) → 后端再 bcrypt 存储。
 * 即库里存的是 bcrypt(md5(明文))。登录时 bcrypt.compare(收到的md5, hash)。
 */
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

/** 计算 md5（与前端 crypto-js 的 md5 结果一致）。 */
export function md5(text: string): string {
  return crypto.createHash("md5").update(text).digest("hex");
}

/** 把"明文密码"转成可入库的 hash：bcrypt(md5(明文))。用于种子/测试。 */
export async function hashPlainPassword(plain: string): Promise<string> {
  return bcrypt.hash(md5(plain), 10);
}

/** 把"前端已 md5 的密码"转成入库 hash：bcrypt(md5)。用于建号/改密接口。 */
export async function hashMd5Password(md5pwd: string): Promise<string> {
  return bcrypt.hash(md5pwd, 10);
}

/** 校验：前端传来的 md5 是否匹配库里的 hash。 */
export async function verifyMd5Password(md5pwd: string, hash: string): Promise<boolean> {
  return bcrypt.compare(md5pwd, hash);
}

/** sha256（用于 API Key 存哈希，不可逆）。 */
export function sha256(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** 生成一个 API Key（sk- 前缀 + 48 hex）。 */
export function genApiKey(): string {
  return "sk-" + crypto.randomBytes(24).toString("hex");
}
