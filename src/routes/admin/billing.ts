/** 超管：手动触发续费/到期提醒任务（平时由 cron 自动跑，这里便于运维手动催跑/排障）。 */
import { Router } from "express";
import * as renewal from "../../services/renewal.service";

export const adminBillingRouter = Router();

// 立即跑一次自动续费（免密代扣到期订阅）
adminBillingRouter.post("/billing/run-renewals", async (_req, res) => {
  res.json(await renewal.runDueRenewals());
});

// 立即跑一次到期提醒（给未开自动续费、即将到期的用户）
adminBillingRouter.post("/billing/run-reminders", async (_req, res) => {
  res.json(await renewal.runExpiryReminders());
});
