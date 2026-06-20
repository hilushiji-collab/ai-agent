/** 请求校验中间件：用 zod schema 校验请求体，通过后把解析结果（含默认值/类型）写回 req.body。 */
import type { Request, Response, NextFunction } from "express";
import type { ZodTypeAny } from "zod";
import { Errors } from "../errors";

/** 用 zod 校验请求体，校验通过后把结果写回 req.body（已带默认值/类型）。 */
export function validateBody(schema: ZodTypeAny) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const msg = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      return next(Errors.badRequest(msg));
    }
    req.body = result.data;
    next();
  };
}
