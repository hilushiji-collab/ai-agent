/** 限流中间件：基于 Redis 固定窗口，按 IP 每分钟限制请求数，超限返回 429，防滥用。 */
import type { Request, Response, NextFunction } from "express";
import { redis } from "../infra/redis";
import { config } from "../config";
import { Errors } from "../errors";

/**
 * 基于 Redis 的固定窗口限流：每个 IP 每分钟最多 RATE_LIMIT_PER_MIN 次。
 * 超限返回 429 + Retry-After。
 */
export async function rateLimit(req: Request, res: Response, next: NextFunction) {
  try {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const minute = Math.floor(Date.now() / 60000);
    const key = `rl:${ip}:${minute}`;

    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 60);

    if (count > config.rateLimitPerMin) {
      res.setHeader("Retry-After", "60");
      return next(Errors.rateLimited());
    }
    next();
  } catch {
    // 限流依赖 Redis，Redis 挂了不应阻断主流程——放行但可在日志告警
    next();
  }
}
