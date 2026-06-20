/** 错误处理中间件：统一把业务错误转结构化响应，并提供 404 兜底，避免向用户泄露堆栈。 */
import type { Request, Response, NextFunction } from "express";
import { AppError } from "../errors";
import { logger } from "../logger";

/** 统一错误出口：业务错误转结构化响应；未知错误打日志但不泄露堆栈给用户。 */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const traceId = (req as any).traceId;

  if (err instanceof AppError) {
    if (err.httpStatus >= 500) logger.error({ err: err.message, traceId }, err.code);
    return res.status(err.httpStatus).json({
      error: { code: err.code, message: err.message, traceId },
    });
  }

  logger.error({ err, traceId }, "未捕获错误");
  res.status(500).json({
    error: { code: "INTERNAL", message: "服务器内部错误", traceId },
  });
}

/** 404 兜底（没有命中任何路由）。 */
export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({
    error: { code: "NOT_FOUND", message: `找不到路由 ${req.method} ${req.path}`, traceId: (req as any).traceId },
  });
}
