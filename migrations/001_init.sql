-- 会话表
CREATE TABLE IF NOT EXISTS conversations (
  id          BIGSERIAL PRIMARY KEY,
  title       TEXT NOT NULL DEFAULT '新会话',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 消息表
CREATE TABLE IF NOT EXISTS messages (
  id              BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            TEXT   NOT NULL CHECK (role IN ('system','user','assistant','tool')),
  content         TEXT,                 -- 文本(发起 tool_call 时可能为空)
  tool_calls      JSONB,                -- assistant 发起的工具调用
  tool_call_id    TEXT,                 -- role=tool 时对应的调用 id
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);

-- 用量表
CREATE TABLE IF NOT EXISTS usage_logs (
  id                 BIGSERIAL PRIMARY KEY,
  conversation_id    BIGINT REFERENCES conversations(id) ON DELETE SET NULL,
  model              TEXT NOT NULL,
  skill              TEXT,                       -- 哪个技能产生的开销(v2 用)
  prompt_tokens      INT NOT NULL DEFAULT 0,
  completion_tokens  INT NOT NULL DEFAULT 0,
  cache_hit_tokens   INT NOT NULL DEFAULT 0,     -- DeepSeek 缓存命中(更便宜)
  cache_miss_tokens  INT NOT NULL DEFAULT 0,
  total_tokens       INT NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_usage_conv    ON usage_logs(conversation_id);
CREATE INDEX IF NOT EXISTS idx_usage_skill   ON usage_logs(skill);
