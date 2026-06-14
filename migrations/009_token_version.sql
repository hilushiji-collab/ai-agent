-- 鉴权吊销：每用户一个 token 版本号。
-- 封号/改密/改角色/全局登出 → 版本号 +1，使该用户已签发的所有 JWT 失效。
-- 单设备登出走 Redis 的 jti 撤销名单(不落库，到期自动清)。
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0;
