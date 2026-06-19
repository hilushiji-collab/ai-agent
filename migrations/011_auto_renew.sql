-- ============================================================
-- 自动续费 + 到期提醒所需字段（配合可插拔支付/通知 Provider 预留接口）
-- ============================================================
--   auto_renew         是否开启自动续费（用户自助开关）
--   pay_contract       免密代扣签约号：真实渠道(微信连续包月/支付宝周期扣款/Stripe)
--                      用户签约后回填，续费时凭此号发起 off-session 扣款；沙箱用 mock 号
--   expiry_notified_at 到期提醒去重：本订阅周期内只提醒一次，续费/换套餐后清空
-- 这些字段在“未接入真实渠道”时也完全可用：mock provider 直接放行，业务代码零改动。
-- ============================================================

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS auto_renew         BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pay_contract       TEXT;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS expiry_notified_at TIMESTAMPTZ;
