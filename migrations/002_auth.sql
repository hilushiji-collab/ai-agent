-- ============ 用户 ============
CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,                              -- bcrypt(md5(明文))
  role          TEXT NOT NULL DEFAULT 'user'
                CHECK (role IN ('superadmin','user')),
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active','disabled')),
  -- 三层额度上限（0 = 该层不限）
  limit_month   BIGINT NOT NULL DEFAULT 1000000 CHECK (limit_month >= 0),
  limit_week    BIGINT NOT NULL DEFAULT 0 CHECK (limit_week >= 0),
  limit_5h      BIGINT NOT NULL DEFAULT 0 CHECK (limit_5h >= 0),
  -- 月度用量(持久，充值制；周/5h 用量在 Redis)
  month_used    BIGINT NOT NULL DEFAULT 0 CHECK (month_used >= 0),
  month_reset_at TIMESTAMPTZ NOT NULL DEFAULT (date_trunc('month', now()) + interval '1 month'),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============ 模型 ============
CREATE TABLE IF NOT EXISTS models (
  id           BIGSERIAL PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,           -- API 模型名 deepseek-chat
  alias        TEXT NOT NULL,                  -- 展示名
  enabled      BOOLEAN NOT NULL DEFAULT true,
  input_price  NUMERIC(10,6) NOT NULL DEFAULT 0,
  output_price NUMERIC(10,6) NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============ 会话/用量 关联用户 ============
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS model   TEXT;
CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id, updated_at DESC);

ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_usage_user_time ON usage_logs(user_id, created_at);

-- ============ 审计日志 ============
CREATE TABLE IF NOT EXISTS audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  detail      JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at);
