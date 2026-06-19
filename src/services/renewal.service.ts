/**
 * 自动续费 + 到期提醒（收入引擎第二/三块）。
 * 依赖两个可插拔 Provider：支付(免密代扣) + 通知(短信/邮件)。
 * 当前 mock：沙箱可完整跑通；接入真实渠道仅替换 Provider，本文件零改动。
 *
 * 运行方式：由外部定时器触发（系统 cron / k8s CronJob / 平台 routine）：
 *   - runDueRenewals()     —— 到期前 RENEW_BEFORE_DAYS 天发起免密扣款续费
 *   - runExpiryReminders() —— 到期前 REMIND_BEFORE_DAYS 天给未开续费的用户提醒
 * 见 scripts/cron.ts 与 DEPLOY.md。也可由超管手动触发(/api/admin/billing/*)。
 */
import { config } from "../config";
import { logger } from "../logger";
import * as accountRepo from "../repositories/account.repo";
import * as orderRepo from "../repositories/order.repo";
import { getProvider } from "./payment/provider";
import { notify } from "./notify";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 用户自助开/关自动续费。开启时若渠道支持签约，回填免密代扣协议号。 */
export async function setAutoRenew(userId: string, enabled: boolean, planCode = "") {
  let contract: string | null = null;
  let signUrl: string | undefined;
  if (enabled) {
    const provider = getProvider("mock");
    if (provider.signContract) {
      const r = await provider.signContract({ userId, planCode });
      contract = r.contractId;
      signUrl = r.signUrl; // 真实渠道：需用户跳转授权后才真正生效
    }
  }
  await accountRepo.setAutoRenew(userId, enabled, contract);
  return { autoRenew: enabled, signUrl };
}

/** 发起到期续费（免密代扣）。返回处理汇总。幂等可重复跑。 */
export async function runDueRenewals(beforeMs = config.renewBeforeDays * DAY_MS) {
  const due = await accountRepo.findDueRenewals(beforeMs);
  let renewed = 0;
  let failed = 0;

  for (const a of due) {
    const provider = getProvider("mock");
    const recipient = { phone: a.phone };
    try {
      // 无签约号 / 渠道不支持免密扣款 → 无法自动续费，提醒用户手动处理
      if (!a.pay_contract || !provider.chargeOffSession) {
        failed++;
        await notify(recipient, "RENEW_FAILED", { plan: a.plan_name, reason: "未签约免密代扣" });
        continue;
      }
      const order = await orderRepo.createOrder({
        accountId: a.account_id,
        planId: a.plan_id,
        planCode: a.plan_code,
        amountCents: a.price_cents,
        provider: provider.code,
      });
      const charge = await provider.chargeOffSession({
        contractId: a.pay_contract,
        orderId: order.id,
        amountCents: a.price_cents,
        subject: `${a.plan_name}自动续费`,
      });
      if (!charge.ok) {
        await orderRepo.markFailedIfPending(order.id);
        failed++;
        await notify(recipient, "RENEW_FAILED", { plan: a.plan_name, reason: charge.reason || "扣款失败" });
        continue;
      }
      // 扣款成功：落流水号 + 置 paid + 续期重置
      if (charge.providerTxn) await orderRepo.setProviderTxn(order.id, charge.providerTxn);
      await orderRepo.markPaidIfPending(order.id);
      await accountRepo.applyRenewal(a.account_id);
      renewed++;
      await notify(recipient, "RENEW_SUCCESS", {
        plan: a.plan_name,
        amountYuan: (a.price_cents / 100).toFixed(2),
      });
    } catch (err) {
      failed++;
      logger.error({ err, accountId: a.account_id }, "自动续费处理异常");
      await notify(recipient, "RENEW_FAILED", { plan: a.plan_name, reason: "系统异常" });
    }
  }

  logger.info({ checked: due.length, renewed, failed }, "自动续费任务完成");
  return { checked: due.length, renewed, failed };
}

/** 给即将到期、未开自动续费的用户发提醒（本周期去重）。 */
export async function runExpiryReminders(withinMs = config.remindBeforeDays * DAY_MS) {
  const list = await accountRepo.findExpiringForReminder(withinMs);
  let reminded = 0;
  for (const a of list) {
    const days = Math.max(1, Math.ceil((new Date(a.plan_expires_at).getTime() - Date.now()) / DAY_MS));
    const sent = await notify({ phone: a.phone }, "SUBSCRIPTION_EXPIRING", { plan: a.plan_name, days });
    await accountRepo.markExpiryNotified(a.account_id); // 无论是否真正外发都去重，避免每跑必发
    if (sent) reminded++;
  }
  logger.info({ checked: list.length, reminded }, "到期提醒任务完成");
  return { checked: list.length, reminded };
}
