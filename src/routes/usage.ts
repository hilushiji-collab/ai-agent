/** 用量统计路由：看 token 消耗。 */
import { Router } from "express";
import { getUsage, type GroupBy } from "../repositories/usage.repo";

export const usageRouter = Router();

usageRouter.get("/usage", async (req, res) => {
  const from = req.query.from as string | undefined;
  const to = req.query.to as string | undefined;
  const groupBy = (req.query.groupBy as GroupBy) || "day";

  const data = await getUsage(from, to, groupBy);
  res.json({ range: { from: from ?? null, to: to ?? null }, ...data });
});
