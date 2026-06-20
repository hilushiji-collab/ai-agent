/** Redis 基础设施：创建全局单例客户端（上下文缓存、限流），并提供健康检查与关闭。 */
import Redis from "ioredis";
import { config } from "../config";

/** Redis 客户端（全局单例）。用于上下文缓存与限流。 */
export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 2,
});

export async function pingRedis(): Promise<void> {
  await redis.ping();
}

export async function closeRedis(): Promise<void> {
  await redis.quit();
}
