/** 知识库(RAG)路由（登录用户，按账户隔离）。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import * as rag from "../services/rag";

export const ragRouter = Router();

ragRouter.get("/kb", async (req, res) => {
  res.json(await rag.listKb(req.user!.uid));
});

ragRouter.post("/kb", validateBody(z.object({ name: z.string().optional() })), async (req, res) => {
  res.status(201).json(await rag.createKb(req.user!.uid, req.body.name));
});

ragRouter.delete("/kb/:id", async (req, res) => {
  await rag.deleteKb(req.user!.uid, req.params.id);
  res.status(204).end();
});

ragRouter.get("/kb/:id/documents", async (req, res) => {
  res.json(await rag.listDocuments(req.user!.uid, req.params.id));
});

// 文本入库（MVP：直接传文本；PDF/Word 解析作为后续）
const ingestSchema = z.object({ filename: z.string().optional(), text: z.string().min(1, "内容不能为空") });
ragRouter.post("/kb/:id/documents", validateBody(ingestSchema), async (req, res) => {
  res.status(201).json(await rag.ingestText(req.user!.uid, req.params.id, req.body.filename ?? "文档.txt", req.body.text));
});
