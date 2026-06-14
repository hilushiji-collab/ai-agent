/** 超管：用量看板路由。 */
import { Router } from "express";
import { getAdminUsage } from "../../repositories/usage.repo";
import { listAudit } from "../../repositories/audit.repo";
import { revenueStats } from "../../repositories/order.repo";

export const adminUsageRouter = Router();

// 营收看板：订阅收入 vs token 成本(估算) → 毛利
adminUsageRouter.get("/revenue", async (_req, res) => {
  const rev = await revenueStats();
  const usage = await getAdminUsage(undefined, undefined, "day");
  const revenueYuan = rev.paidCents / 100;
  const costYuan = usage.summary.estimatedCost; // token 估算成本
  res.json({
    revenueYuan: Number(revenueYuan.toFixed(2)),
    costYuan: Number(costYuan.toFixed(2)),
    grossYuan: Number((revenueYuan - costYuan).toFixed(2)),
    payingUsers: rev.payingUsers,
    paidOrders: rev.paidOrders,
    byPlan: rev.byPlan.map((p) => ({ plan: p.plan, count: p.count, yuan: Number((p.cents / 100).toFixed(2)) })),
    totalTokens: usage.summary.totalTokens,
  });
});

adminUsageRouter.get("/usage", async (req, res) => {
  const from = req.query.from as string | undefined;
  const to = req.query.to as string | undefined;
  const groupBy = ((req.query.groupBy as string) || "day") as "day" | "user" | "model";
  const data = await getAdminUsage(from, to, groupBy);
  res.json({ range: { from: from ?? null, to: to ?? null }, ...data });
});

adminUsageRouter.get("/audit", async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  res.json({ items: await listAudit(page, 50) });
});
