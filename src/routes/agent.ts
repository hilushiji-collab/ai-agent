/** Agent 路由：触发工具调用循环。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import { runAgent, runAgentStream } from "../services/agent.service";

export const agentRouter = Router();

const schema = z.object({
  content: z.string().min(1, "content 不能为空"),
  model: z.string().optional(),
});

agentRouter.post("/conversations/:id/agent", validateBody(schema), async (req, res) => {
  res.json(await runAgent(req.user!.uid, req.params.id, req.body.content, req.body.model));
});

// 流式 Agent：实时推送工具调用过程
agentRouter.post("/conversations/:id/agent/stream", validateBody(schema), async (req, res) => {
  await runAgentStream(req.user!.uid, req.params.id, req.body.content, req.body.model, res);
});
