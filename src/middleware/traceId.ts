/** traceId 中间件：为每个请求注入唯一 traceId，贯穿日志并回写响应头，便于排查。 */
import type { Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";

/** 给每个请求注入一个 traceId，贯穿日志，排查时一搜到底。 */
export function traceId(req: Request, res: Response, next: NextFunction) {
  const id = (req.headers["x-trace-id"] as string) || randomUUID().slice(0, 8);
  (req as any).traceId = id;
  res.setHeader("X-Trace-Id", id);
  next();
}
