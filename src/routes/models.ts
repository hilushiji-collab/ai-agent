/** 模型列表（给登录用户切换用，仅启用）。 */
import { Router } from "express";
import * as modelService from "../services/model.service";

export const modelsRouter = Router();

modelsRouter.get("/models", async (_req, res) => {
  res.json(await modelService.listForUser());
});
