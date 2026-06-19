/**
 * 通知业务层：把“业务事件”翻译成模板化通知，经 Provider 外发。
 * 设计：旁路、永不抛错——通知失败不得影响下单/续费/对话等主流程。
 * 事件点：订阅即将到期、续费成功/失败、（可扩展）额度耗尽、余额不足。
 */
import { logger } from "../../logger";
import { getNotifier, type NotifyChannel } from "./provider";

/** 模板表：真实渠道侧用模板号替换，这里集中维护文案与变量。 */
const TEMPLATES = {
  SUBSCRIPTION_EXPIRING: (v: { plan: string; days: number }) =>
    `您的「${v.plan}」将于 ${v.days} 天后到期，续费可继续享受不限模型与更高额度。`,
  RENEW_SUCCESS: (v: { plan: string; amountYuan: string }) =>
    `「${v.plan}」已自动续费成功，本期扣款 ¥${v.amountYuan}，额度已重置。`,
  RENEW_FAILED: (v: { plan: string; reason: string }) =>
    `「${v.plan}」自动续费失败（${v.reason}）。请检查支付方式或手动续费，以免服务中断。`,
  QUOTA_EXHAUSTED: (v: { plan: string }) =>
    `您本月「${v.plan}」额度已用尽。已开启钱包余额的可继续按量使用；否则请充值或升级。`,
  BALANCE_LOW: (v: { balanceYuan: string }) => `您的钱包余额仅剩 ¥${v.balanceYuan}，为避免超量使用中断，请及时充值。`,
} as const;

export type NotifyTemplate = keyof typeof TEMPLATES;

export interface Recipient {
  phone?: string | null;
  email?: string | null;
}

/** 选接收方与通道：优先短信(phone)，回退邮件。无任一联系方式则跳过。 */
function pick(r: Recipient): { to: string; channel: NotifyChannel } | null {
  if (r.phone) return { to: r.phone, channel: "sms" };
  if (r.email) return { to: r.email, channel: "email" };
  return null;
}

/**
 * 发送一条业务通知。永不抛错；返回是否实际外发（无接收方/异常均视为未发）。
 */
export async function notify<T extends NotifyTemplate>(
  to: Recipient,
  template: T,
  vars: Parameters<(typeof TEMPLATES)[T]>[0],
): Promise<boolean> {
  try {
    const target = pick(to);
    if (!target) {
      logger.debug({ template }, "通知跳过：接收方无手机号/邮箱");
      return false;
    }
    // 渲染一份给日志/占位渠道；真实渠道用 template+vars 走模板号
    const text = (TEMPLATES[template] as (v: any) => string)(vars);
    const res = await getNotifier().send({ ...target, template, vars: { ...vars, text } });
    return res.ok && !res.skipped;
  } catch (err) {
    logger.warn({ err, template }, "通知发送异常（已忽略，不影响主流程）");
    return false;
  }
}
