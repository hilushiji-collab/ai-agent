/**
 * 账户/套餐业务（B2C：账户与 user 1:1）。
 * 负责：取账户(含套餐)、月窗惰性重置、套餐功能门控。
 */
import * as repo from "../repositories/account.repo";
import type { AccountWithPlan } from "../repositories/account.repo";
import { Errors } from "../errors";

export type { AccountWithPlan };

/** 取当前用户的账户(含套餐)，并做月度惰性重置。 */
export async function loadAccount(userId: string): Promise<AccountWithPlan> {
  let acc = await repo.getAccountByUser(userId);
  if (!acc) throw Errors.unauthorized(); // 正常每个用户都应有账户
  if (new Date(acc.month_reset_at).getTime() <= Date.now()) {
    await repo.resetMonthIfDue(acc.id);
    acc = (await repo.getAccountByUser(userId))!;
  }
  return acc;
}

/** 套餐功能门控：该套餐是否允许使用某模型(F-B2)。 */
export function assertModelAllowed(acc: AccountWithPlan, modelName: string) {
  const models: string[] = acc.plan?.features?.models ?? ["*"];
  if (models.includes("*") || models.includes(modelName)) return;
  throw Errors.forbidden(`当前套餐不可用模型「${modelName}」，请升级套餐`);
}

/** 从套餐解析三层额度上限(月来自 quota_tokens，周/5h 来自 features)。 */
export function planLimits(acc: AccountWithPlan) {
  const f = acc.plan?.features ?? {};
  return {
    limitMonth: Number(acc.plan?.quota_tokens ?? 0), // 0=不限
    limitWeek: Number(f.limitWeek ?? 0),
    limit5h: Number(f.limit5h ?? 0),
  };
}

export const listPlans = repo.listPlans;
export const setAccountPlanByUser = repo.setAccountPlanByUser;
