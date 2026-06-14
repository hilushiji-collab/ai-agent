/** 超管：用户管理路由。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../../middleware/validate";
import * as service from "../../services/user.service";
import { listPlans } from "../../services/account.service";

export const adminUsersRouter = Router();

// 套餐列表(给后台下拉用)
adminUsersRouter.get("/plans", async (_req, res) => {
  res.json(await listPlans());
});

adminUsersRouter.get("/users", async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  const keyword = (req.query.keyword as string) || "";
  res.json(await service.list(page, pageSize, keyword));
});

const createSchema = z.object({
  username: z.string().min(3).max(32),
  password: z.string().min(1), // 前端已 md5
  role: z.enum(["superadmin", "user"]),
  plan: z.string().optional(), // 套餐 code
});
adminUsersRouter.post("/users", validateBody(createSchema), async (req, res) => {
  res.status(201).json(await service.create(req.user!.uid, req.body));
});

const updateSchema = z.object({
  role: z.enum(["superadmin", "user"]).optional(),
  status: z.enum(["active", "disabled"]).optional(),
  plan: z.string().optional(), // 改套餐
});
adminUsersRouter.patch("/users/:id", validateBody(updateSchema), async (req, res) => {
  await service.update(req.user!.uid, req.params.id, req.body);
  res.status(204).end();
});

adminUsersRouter.post("/users/:id/password", validateBody(z.object({ newPassword: z.string().min(1) })), async (req, res) => {
  await service.resetPassword(req.user!.uid, req.params.id, req.body.newPassword);
  res.status(204).end();
});

adminUsersRouter.post("/users/:id/recharge", async (req, res) => {
  await service.recharge(req.user!.uid, req.params.id);
  res.status(204).end();
});

adminUsersRouter.delete("/users/:id", async (req, res) => {
  await service.remove(req.user!.uid, req.params.id);
  res.status(204).end();
});
