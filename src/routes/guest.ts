/** 游客试用路由（公开，无需登录）。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import { guestQuota, guestStream } from "../services/guest.service";

export const guestRouter = Router();

const clientIp = (req: any) => req.ip || req.socket?.remoteAddress || "unknown";

guestRouter.get("/guest/quota", async (req, res) => {
  res.json(await guestQuota(clientIp(req)));
});

const chatSchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.string() })).min(1),
});
guestRouter.post("/guest/chat/stream", validateBody(chatSchema), async (req, res) => {
  await guestStream(clientIp(req), req.body.messages, res);
});
