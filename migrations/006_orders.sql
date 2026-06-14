-- 订单(对应技术文档 §2.1 / ADR-C6)
CREATE TABLE IF NOT EXISTS orders (
  id           BIGSERIAL PRIMARY KEY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plan_id      BIGINT REFERENCES plans(id),
  plan_code    TEXT NOT NULL,             -- 冗余，便于展示
  amount_cents BIGINT NOT NULL,
  provider     TEXT NOT NULL,             -- mock|wechat|alipay|stripe
  provider_txn TEXT,                      -- 三方流水号(回调幂等键)
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','paid','refunded','failed')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at      TIMESTAMPTZ,
  UNIQUE(provider, provider_txn)          -- 回调幂等(BR-计费2)
);
CREATE INDEX IF NOT EXISTS idx_orders_account ON orders(account_id, created_at DESC);
