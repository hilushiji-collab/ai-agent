-- ============ 密钥信封加密(对应技术文档 §2.3 / §5.2) ============
-- api_key_enc：用 DEK 加密后的密钥密文；api_key_dek：用 CMK 加密后的 DEK。
-- 原 api_key 明文列保留作过渡(双读)，迁移后清空。
ALTER TABLE models ADD COLUMN IF NOT EXISTS api_key_enc TEXT;
ALTER TABLE models ADD COLUMN IF NOT EXISTS api_key_dek TEXT;

-- ============ 内容审核日志(可追溯, 合规) ============
CREATE TABLE IF NOT EXISTS moderation_logs (
  id              BIGSERIAL PRIMARY KEY,
  account_id      BIGINT,                 -- 账户体系(P1)上线后回填；当前可空
  user_id         BIGINT REFERENCES users(id) ON DELETE SET NULL,
  conversation_id BIGINT,
  phase           TEXT NOT NULL,          -- input | output
  verdict         TEXT NOT NULL,          -- pass | block
  categories      JSONB,                  -- 命中的违规类别
  snippet         TEXT,                   -- 命中片段(截断)，便于复核
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_moderation_time ON moderation_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_moderation_verdict ON moderation_logs(verdict);
