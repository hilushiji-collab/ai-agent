/** 鉴权中间件：解析 JWT → 挂 req.user；以及角色校验。 */
import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { config } from "../config";
import { Errors } from "../errors";
import { currentTokenVersion, isJtiRevoked } from "../services/session.service";

interface AccessPayload {
  uid: string;
  role: "superadmin" | "user";
  tv?: number; // token 版本号(吊销用)
  jti?: string; // token 唯一 id(单设备登出用)
  exp?: number;
}

/**
 * 校验访问令牌(签名+过期+吊销)。供 requireAuth 与 requireUser 的 JWT 分支共用。
 * 吊销判定：jti 在撤销名单 或 tv 与用户当前版本号不一致 → 拒绝。
 */
export async function verifyAccessToken(token: string): Promise<{
  uid: string;
  role: "superadmin" | "user";
  jti?: string;
  exp?: number;
}> {
  let p: AccessPayload;
  try {
    p = jwt.verify(token, config.jwtSecret) as AccessPayload;
  } catch {
    throw Errors.unauthorized();
  }
  const uid = String(p.uid);
  // 单设备登出：该 token 被显式撤销
  if (await isJtiRevoked(p.jti)) throw Errors.unauthorized("登录已失效，请重新登录");
  // 全局失效：版本号对不上(封号/改密/改角色/全局登出，或存量无 tv 的旧 token)
  const cur = await currentTokenVersion(uid);
  if (Number(p.tv ?? -1) !== cur) throw Errors.unauthorized("登录已失效，请重新登录");
  return { uid, role: p.role, jti: p.jti, exp: p.exp };
}

/** 必须登录：从 Authorization: Bearer <token> 解析 JWT。 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
  if (!m) return next(Errors.unauthorized());
  try {
    const v = await verifyAccessToken(m[1]);
    req.user = { uid: v.uid, role: v.role, jti: v.jti, exp: v.exp };
    next();
  } catch (e) {
    next(e);
  }
}

/** 必须是指定角色（用于 /admin/*）。 */
export function requireRole(role: "superadmin" | "user") {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.user?.role !== role) return next(Errors.forbidden());
    next();
  };
}

/** 签发 token：嵌入当前用户 token 版本号 + 唯一 jti(支持吊销/单设备登出)。 */
export async function signToken(uid: string, role: "superadmin" | "user") {
  const tv = await currentTokenVersion(String(uid));
  const jti = randomUUID();
  return jwt.sign({ uid, role, tv, jti }, config.jwtSecret, { expiresIn: config.jwtExpiresIn } as any);
}
