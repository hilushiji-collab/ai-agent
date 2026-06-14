/** 会话管理路由（全部按当前登录用户隔离）。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import * as service from "../services/conversation.service";

export const conversationsRouter = Router();

const createSchema = z.object({ title: z.string().optional() });
conversationsRouter.post("/conversations", validateBody(createSchema), async (req, res) => {
  res.status(201).json(await service.create(req.user!.uid, req.body.title));
});

conversationsRouter.get("/conversations", async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 50));
  res.json(await service.list(req.user!.uid, page, pageSize));
});

conversationsRouter.get("/conversations/:id", async (req, res) => {
  res.json(await service.detail(req.user!.uid, req.params.id));
});

conversationsRouter.delete("/conversations/:id", async (req, res) => {
  await service.remove(req.user!.uid, req.params.id);
  res.status(204).end();
});
