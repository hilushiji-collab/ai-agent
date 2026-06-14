-- ============ 套餐(对应技术文档 §2.1) ============
CREATE TABLE IF NOT EXISTS plans (
  id            BIGSERIAL PRIMARY KEY,
  code          TEXT UNIQUE NOT NULL,          -- free|standard|pro
  name          TEXT NOT NULL,
  price_cents   BIGINT NOT NULL DEFAULT 0,     -- 月费(分)
  period        TEXT NOT NULL DEFAULT 'month',
  quota_tokens  BIGINT NOT NULL DEFAULT 0,     -- 周期含额度(token)，0=不限
  overage_price NUMERIC(12,8) NOT NULL DEFAULT 0, -- 超量单价(元/token)，0=不可超量
  features      JSONB NOT NULL DEFAULT '{}',   -- 门控：models 白名单 / limitWeek / limit5h / 知识库上限...
  enabled       BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============ 账户(B2C：与 user 1:1，承载订阅/余额/用量) ============
CREATE TABLE IF NOT EXISTS accounts (
  id             BIGSERIAL PRIMARY KEY,
  owner_user_id  BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  plan_id        BIGINT REFERENCES plans(id),
  plan_expires_at TIMESTAMPTZ,                 -- 订阅到期(NULL=长期/免费)
  balance_cents  BIGINT NOT NULL DEFAULT 0,    -- 超量余额(分)，P2 支付充值
  region         TEXT NOT NULL DEFAULT 'cn',   -- cn|intl 地域路由/合规
  month_used     BIGINT NOT NULL DEFAULT 0,    -- 本周期已用 token
  month_reset_at TIMESTAMPTZ NOT NULL DEFAULT (date_trunc('month', now()) + interval '1 month'),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 会话/用量关联账户(B2C 与 user 1:1，便于计费聚合)
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS account_id BIGINT REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE usage_logs   ADD COLUMN IF NOT EXISTS account_id BIGINT REFERENCES accounts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_usage_account_time ON usage_logs(account_id, created_at);

-- ============ 种子套餐 ============
INSERT INTO plans(code, name, price_cents, quota_tokens, overage_price, features) VALUES
  ('free','免费版',0,100000,0,'{"models":["deepseek-chat"],"limitWeek":50000,"limit5h":10000}'),
  ('standard','标准版',2900,2000000,0.000002,'{"models":["*"]}'),
  ('pro','专业版',9900,10000000,0.0000015,'{"models":["*"]}')
ON CONFLICT (code) DO NOTHING;

-- ============ 给现有用户建账户(默认 pro，方便测试)；回填会话/用量的 account_id ============
INSERT INTO accounts(owner_user_id, plan_id)
  SELECT u.id, (SELECT id FROM plans WHERE code='pro')
  FROM users u
  WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.owner_user_id = u.id);

UPDATE conversations c SET account_id = a.id
  FROM accounts a WHERE a.owner_user_id = c.user_id AND c.account_id IS NULL;

UPDATE usage_logs l SET account_id = a.id
  FROM accounts a WHERE a.owner_user_id = l.user_id AND l.account_id IS NULL;
