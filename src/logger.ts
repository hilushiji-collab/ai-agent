import pino from "pino";
import { config } from "./config";

/** 全局结构化日志。开发环境用 pino-pretty 美化输出。 */
export const logger = pino({
  level: config.logLevel,
  transport: config.isDev ? { target: "pino-pretty", options: { colorize: true } } : undefined,
});
