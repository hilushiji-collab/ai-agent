/** 业务错误统一用 AppError 抛出，由 errorHandler 中间件兜底转成结构化响应。 */
export class AppError extends Error {
  constructor(
    public code: string,
    public httpStatus: number,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const Errors = {
  badRequest: (m = "参数错误") => new AppError("BAD_REQUEST", 400, m),
  unauthorized: (m = "登录已过期，请重新登录") => new AppError("UNAUTHORIZED", 401, m),
  forbidden: (m = "没有权限执行此操作") => new AppError("FORBIDDEN", 403, m),
  paymentRequired: (m = "Token 额度已用尽，请联系管理员") => new AppError("PAYMENT_REQUIRED", 402, m),
  notFound: (m = "资源不存在") => new AppError("NOT_FOUND", 404, m),
  conflict: (m = "资源已存在") => new AppError("CONFLICT", 409, m),
  contentBlocked: (m = "内容不合规，请修改后重试") => new AppError("CONTENT_BLOCKED", 400, m),
  rateLimited: (m = "请求过于频繁，请稍后再试") => new AppError("RATE_LIMITED", 429, m),
  llm: (m = "模型调用失败") => new AppError("LLM_ERROR", 502, m),
  unavailable: (m = "依赖服务不可用") => new AppError("SERVICE_UNAVAILABLE", 503, m),
  internal: (m = "服务器内部错误") => new AppError("INTERNAL", 500, m),
};
