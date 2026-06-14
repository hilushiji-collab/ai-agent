/** 健康检查：探测 PG 和 Redis 是否连得通。 */
import { Router } from "express";
import { pingDb } from "../infra/db";
import { pingRedis } from "../infra/redis";

export const healthRouter = Router();

const startedAt = Date.now();

healthRouter.get("/health", async (_req, res) => {
  // 分别探测两个依赖，任一失败标记为 down
  const deps = { postgres: "down", redis: "down", deepseek: "skipped" };

  try { await pingDb(); deps.postgres = "up"; } catch { /* 保持 down */ }
  try { await pingRedis(); deps.redis = "up"; } catch { /* 保持 down */ }

  const allUp = deps.postgres === "up" && deps.redis === "up";
  res.json({
    status: allUp ? "ok" : "degraded",
    deps,
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
  });
});
