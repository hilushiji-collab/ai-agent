/**
 * 程序入口：启动 HTTP 服务，并处理优雅关闭。
 * config 在被 import 时就会校验环境变量，缺啥会直接退出。
 */
import { config } from "./config";
import { logger } from "./logger";
import { createApp } from "./app";
import { closeDb } from "./infra/db";
import { closeRedis } from "./infra/redis";

const app = createApp();

const server = app.listen(config.port, () => {
  logger.info(`🚀 服务已启动: http://localhost:${config.port}`);
  logger.info(`   健康检查: http://localhost:${config.port}/health`);
  logger.info(`   经 Nginx: http://localhost:8080/health`);
});

/**
 * 优雅关闭：收到退出信号时，先停止接收新请求，再关闭数据库/Redis 连接。
 * 避免请求处理到一半就被强杀。
 */
async function shutdown(signal: string) {
  logger.info(`收到 ${signal}，开始优雅关闭...`);
  server.close(async () => {
    try {
      await closeDb();
      await closeRedis();
      logger.info("已关闭所有连接，再见 👋");
      process.exit(0);
    } catch (err) {
      logger.error({ err }, "关闭时出错");
      process.exit(1);
    }
  });
  // 兜底：10 秒还没关干净就强退
  setTimeout(() => process.exit(1), 10_000);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
