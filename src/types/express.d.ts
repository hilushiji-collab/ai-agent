/** 类型声明：扩展 Express 的 Request，挂载鉴权后的 user 与请求级 traceId 字段。 */
import "express";

// 给 Express 的 Request 增加我们用到的字段（鉴权后挂载）
declare global {
  namespace Express {
    interface Request {
      // jti/exp 仅在 JWT 登录态下挂载，用于"单设备登出"撤销当前 token
      user?: { uid: string; role: "superadmin" | "user"; jti?: string; exp?: number };
      traceId?: string;
    }
  }
}
