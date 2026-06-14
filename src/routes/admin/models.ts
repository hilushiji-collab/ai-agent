/** 超管：模型管理路由。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../../middleware/validate";
import * as service from "../../services/model.service";

export const adminModelsRouter = Router();

adminModelsRouter.get("/models", async (_req, res) => {
  res.json(await service.listAll());
});

const createSchema = z.object({
  name: z.string().min(1),
  alias: z.string().min(1),
  enabled: z.boolean().optional(),
  inputPrice: z.number().min(0).optional(),
  outputPrice: z.number().min(0).optional(),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
});
adminModelsRouter.post("/models", validateBody(createSchema), async (req, res) => {
  res.status(201).json(await service.create(req.user!.uid, req.body));
});

const updateSchema = z.object({
  alias: z.string().optional(),
  enabled: z.boolean().optional(),
  inputPrice: z.number().min(0).optional(),
  outputPrice: z.number().min(0).optional(),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
});
adminModelsRouter.patch("/models/:id", validateBody(updateSchema), async (req, res) => {
  await service.update(req.user!.uid, req.params.id, req.body);
  res.status(204).end();
});

adminModelsRouter.delete("/models/:id", async (req, res) => {
  await service.remove(req.user!.uid, req.params.id);
  res.status(204).end();
});
