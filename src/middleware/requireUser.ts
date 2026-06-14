/**
 * 鉴权：接受 JWT 或 API Key（用于对话/Agent 等可程序化调用的接口）。
 *  - Bearer sk-... → 当作 API Key，按哈希解析到用户。
 *  - 其它 → 当作 JWT 校验。
 */
import type { Request, Response, NextFunction } from "express";
import { Errors } from "../errors";
import { sha256 } from "../utils/hash";
import { resolveByHash, touchApiKey } from "../repositories/apikey.repo";
import { verifyAccessToken } from "./auth";

export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
  if (!m) return next(Errors.unauthorized());
  const token = m[1];

  // API Key 路径
  if (token.startsWith("sk-")) {
    try {
      const found = await resolveByHash(sha256(token));
      if (!found) return next(Errors.unauthorized("API Key 无效或已吊销"));
      req.user = { uid: found.uid, role: found.role };
      touchApiKey(found.keyId).catch(() => {}); // 更新最近使用时间，失败忽略
      return next();
    } catch {
      return next(Errors.unauthorized());
    }
  }

  // JWT 路径（含吊销校验）
  try {
    const v = await verifyAccessToken(token);
    req.user = { uid: v.uid, role: v.role, jti: v.jti, exp: v.exp };
    next();
  } catch (e) {
    next(e);
  }
}
