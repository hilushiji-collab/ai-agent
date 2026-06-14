-- 每个模型自带"服务地址 + 密钥"，以支持多供应商(DeepSeek / Kimi / GLM ...)
-- 留空则回退到 .env 里的 DeepSeek 默认配置(向后兼容)。
ALTER TABLE models ADD COLUMN IF NOT EXISTS base_url TEXT;
ALTER TABLE models ADD COLUMN IF NOT EXISTS api_key  TEXT;
