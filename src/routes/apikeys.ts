/** API Key 管理路由（登录用户，JWT）。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import * as service from "../services/apikey.service";

export const apiKeysRouter = Router();

apiKeysRouter.get("/apikeys", async (req, res) => {
  res.json(await service.list(req.user!.uid));
});

apiKeysRouter.post("/apikeys", validateBody(z.object({ name: z.string().optional() })), async (req, res) => {
  // 注意：返回里含明文 key，仅此一次
  res.status(201).json(await service.create(req.user!.uid, req.body.name ?? "未命名"));
});

apiKeysRouter.delete("/apikeys/:id", async (req, res) => {
  await service.revoke(req.user!.uid, req.params.id);
  res.status(204).end();
});
