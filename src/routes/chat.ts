/** 对话路由：非流式 + 流式(SSE)。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import { sendMessage, streamMessage, resendStream } from "../services/chat.service";

export const chatRouter = Router();

const msgSchema = z.object({
  content: z.string().min(1, "content 不能为空"),
  model: z.string().optional(),
  knowledgeBaseId: z.string().optional(), // 挂载知识库(RAG)
  images: z.array(z.string()).max(4).optional(), // 图像识别(多模态)：base64 data URL，仅当轮、不持久化
});

// 重发/重新生成：content 可选（编辑重发时传，重新生成时不传）
const resendSchema = z.object({
  content: z.string().optional(),
  model: z.string().optional(),
});

chatRouter.post("/conversations/:id/messages", validateBody(msgSchema), async (req, res) => {
  res.json(
    await sendMessage(
      req.user!.uid,
      req.params.id,
      req.body.content,
      req.body.model,
      req.body.knowledgeBaseId,
      req.body.images,
    ),
  );
});

chatRouter.post("/conversations/:id/messages/stream", validateBody(msgSchema), async (req, res) => {
  await streamMessage(
    req.user!.uid,
    req.params.id,
    req.body.content,
    req.body.model,
    res,
    req.body.knowledgeBaseId,
    req.body.images,
  );
});

// 重发 / 重新生成（流式）
chatRouter.post(
  "/conversations/:id/messages/:mid/resend/stream",
  validateBody(resendSchema),
  async (req, res) => {
    await resendStream(req.user!.uid, req.params.id, req.params.mid, req.body.content, req.body.model, res);
  },
);
