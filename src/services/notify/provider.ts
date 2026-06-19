/**
 * 通知 Provider 抽象（短信 / 邮件）。
 * 与审核/支付 Provider 同构：接口稳定，换真实渠道(阿里云短信/腾讯云/Twilio/SMTP)
 * 只需实现 NotificationProvider 并在 getNotifier() 注册，业务代码不变。
 *
 * 当前默认 logProvider：不真正外发，只结构化打日志（便于无商户号时观察“会发什么”）。
 * 生产接入真实渠道前，所有通知都走它——不报错、不阻断业务（通知是旁路，绝不影响主流程）。
 */
import { config } from "../../config";
import { logger } from "../../logger";

export type NotifyChannel = "sms" | "email";

export interface NotifyInput {
  to: string; // 手机号 / 邮箱
  channel: NotifyChannel;
  template: string; // 模板标识（真实渠道侧用模板号；log 仅记录）
  vars: Record<string, any>; // 模板变量
}

export interface NotifyResult {
  ok: boolean;
  id?: string; // 渠道回执 id
  skipped?: boolean; // 无接收方等情况：跳过而非失败
}

export interface NotificationProvider {
  code: string;
  send(input: NotifyInput): Promise<NotifyResult>;
}

/** 占位渠道：仅记录日志（未接入真实短信/邮件时的安全默认）。 */
export const logProvider: NotificationProvider = {
  code: "log",
  async send(input) {
    logger.info({ notify: input }, `[通知·占位] 将向 ${input.to} 发送「${input.template}」`);
    return { ok: true, id: `log_${input.template}` };
  },
};

/**
 * 选择通知 Provider。真实渠道实现后在此按 config.notifyProvider 分流：
 *   switch (config.notifyProvider) {
 *     case "aliyun": return aliyunSmsProvider;
 *     case "twilio": return twilioProvider;
 *     case "smtp":   return smtpProvider;
 *   }
 */
export function getNotifier(): NotificationProvider {
  return logProvider;
}

void config; // 预留：真实渠道按 config.notifyProvider 选择
