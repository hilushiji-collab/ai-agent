-- 手机号注册：users 增加 phone（唯一，可空——管理员建的账号可能没有手机号）
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone) WHERE phone IS NOT NULL;

-- API Key：用户创建，用于程序化调用对话/Agent 接口（按其账户计费限额）
CREATE TABLE IF NOT EXISTS api_keys (
  id           BIGSERIAL PRIMARY KEY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  key_prefix   TEXT NOT NULL,                 -- 展示用前缀，如 sk-abcd…(不可还原)
  key_hash     TEXT NOT NULL UNIQUE,          -- sha256(完整key)，明文只在创建时返回一次
  last_used_at TIMESTAMPTZ,
  revoked      BOOLEAN NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_apikeys_account ON api_keys(account_id);
