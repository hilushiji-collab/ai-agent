/**
 * 风控：注册按 IP 限流，防批量刷免费账号。
 * 每个 IP 每天最多 REG_LIMIT 次注册，超限 429 并留痕。
 */
import type { Request, Response, NextFunction } from "express";
import { redis } from "../infra/redis";
import { logger } from "../logger";
import { Errors } from "../errors";

const REG_LIMIT = Number(process.env.REGISTER_LIMIT_PER_DAY) || 10; // 每 IP 每日注册上限

export async function registerThrottle(req: Request, _res: Response, next: NextFunction) {
  try {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const day = new Date().toISOString().slice(0, 10);
    const key = `reg:${ip}:${day}`;
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, 86400);
    if (n > REG_LIMIT) {
      logger.warn({ ip, count: n }, "注册风控触发：IP 当日注册超限");
      return next(Errors.rateLimited("注册过于频繁，请稍后再试"));
    }
    next();
  } catch {
    next(); // Redis 异常不阻断注册
  }
}
