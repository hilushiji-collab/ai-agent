/**
 * 配置中心：读取环境变量并用 zod 校验。
 * 缺失/格式错误时直接拒绝启动并打印缺啥——避免"跑起来才发现没配 key"。
 */
import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.string().default("development"),
  LOG_LEVEL: z.string().default("info"),

  DEEPSEEK_API_KEY: z.string().min(1, "DEEPSEEK_API_KEY 必填(去 platform.deepseek.com 申请)"),
  DEEPSEEK_BASE_URL: z.string().default("https://api.deepseek.com"),
  DEEPSEEK_MODEL: z.string().default("deepseek-chat"),
  LLM_TIMEOUT_MS: z.coerce.number().default(60000),
  LLM_MAX_RETRIES: z.coerce.number().default(2),

  DATABASE_URL: z.string().min(1, "DATABASE_URL 必填"),
  REDIS_URL: z.string().min(1, "REDIS_URL 必填"),

  RATE_LIMIT_PER_MIN: z.coerce.number().default(120),
  CONTEXT_MAX_MESSAGES: z.coerce.number().default(20),
  CONTEXT_CACHE_TTL: z.coerce.number().default(3600),
  AGENT_MAX_STEPS: z.coerce.number().default(5),
  AGENT_MAX_TOKENS: z.coerce.number().default(20000), // 单轮 Agent 累计 token 上限(成本封顶)
  AGENT_MAX_TOOL_CALLS: z.coerce.number().default(5), // 每步并行工具调用数上限(防无界扇出)
  // 联网搜索：填了走 Serper(google.serper.dev，稳)；留空回退 DuckDuckGo 抓取
  SERPER_API_KEY: z.string().default(""),

  // ===== 鉴权 =====
  JWT_SECRET: z.string().min(1).default("dev-secret-change-me"),
  JWT_EXPIRES_IN: z.string().default("7d"),
  SEED_ADMIN_USERNAME: z.string().default("admin"),
  SEED_ADMIN_PASSWORD: z.string().default("admin12345"),

  // ===== 额度 / CORS / 代理 =====
  ENFORCE_QUOTA: z.coerce.boolean().default(true),
  CORS_ORIGINS: z.string().default(""), // 逗号分隔白名单；空=允许同源/无跨域
  // Express trust proxy：默认只信任“私网/本机”代理(docker nginx 在 172.x=uniquelocal)，
  // 这样公网客户端伪造的 X-Forwarded-For 不被采信(防限流/风控绕过)。
  // 可填：false | true | 跳数(如 1) | Express 预设(如 "loopback, uniquelocal")
  TRUST_PROXY: z.string().default("loopback, linklocal, uniquelocal"),

  // ===== 合规 P0：密钥加密 + 内容审核 =====
  MASTER_KEY: z.string().min(1).default("dev-master-key-change-me-in-prod"), // 信封加密主密钥(CMK)
  MODERATION_ENABLED: z.coerce.boolean().default(true), // 内容审核总开关
  MODERATION_PROVIDER: z.string().default("local"), // local | aliyun | tencent ...
  MODERATION_REGION: z.string().default("cn"), // 默认地域(cn 强制审核)；账户体系上线后改用 account.region

  // ===== 游客试用 =====
  GUEST_DAILY_LIMIT: z.coerce.number().default(3), // 未登录游客每 IP 每日免费对话次数

  // ===== 通知 / 自动续费（Provider 可插拔；默认占位，不真正外发）=====
  NOTIFY_PROVIDER: z.string().default("log"), // log（占位）| aliyun | twilio | smtp ...
  RENEW_BEFORE_DAYS: z.coerce.number().default(1), // 到期前几天发起免密续费
  REMIND_BEFORE_DAYS: z.coerce.number().default(3), // 到期前几天给未开续费者发提醒
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("❌ 环境变量校验失败：");
  for (const issue of parsed.error.issues) {
    console.error(`   - ${issue.path.join(".")}: ${issue.message}`);
  }
  console.error("👉 请检查 .env（可参考 .env.example）");
  process.exit(1);
}

const e = parsed.data;

// 生产环境硬校验：禁止用开发默认/弱密钥启动。
// 防御：默认 JWT_SECRET 可伪造任意 superadmin token；默认 MASTER_KEY 可解密库内所有模型密钥。
if (e.NODE_ENV === "production") {
  const weak = (v: string) => v.length < 24 || /change|please|dev[-_]|admin12345|secret-change/i.test(v);
  const bad: string[] = [];
  if (weak(e.JWT_SECRET)) bad.push("JWT_SECRET");
  if (weak(e.MASTER_KEY)) bad.push("MASTER_KEY");
  if (e.SEED_ADMIN_PASSWORD === "admin12345" || e.SEED_ADMIN_PASSWORD.length < 10)
    bad.push("SEED_ADMIN_PASSWORD");
  if (bad.length) {
    console.error("❌ 生产环境(NODE_ENV=production)禁止使用开发默认/弱密钥，请改为高强度随机值：");
    for (const n of bad) console.error(`   - ${n}`);
    console.error("👉 生成示例：openssl rand -base64 48");
    process.exit(1);
  }
}

export const config = {
  port: e.PORT,
  nodeEnv: e.NODE_ENV,
  logLevel: e.LOG_LEVEL,
  isDev: e.NODE_ENV === "development",

  deepseekApiKey: e.DEEPSEEK_API_KEY,
  deepseekBaseUrl: e.DEEPSEEK_BASE_URL,
  deepseekModel: e.DEEPSEEK_MODEL,
  llmTimeoutMs: e.LLM_TIMEOUT_MS,
  llmMaxRetries: e.LLM_MAX_RETRIES,

  databaseUrl: e.DATABASE_URL,
  redisUrl: e.REDIS_URL,

  rateLimitPerMin: e.RATE_LIMIT_PER_MIN,
  contextMaxMessages: e.CONTEXT_MAX_MESSAGES,
  contextCacheTtl: e.CONTEXT_CACHE_TTL,
  agentMaxSteps: e.AGENT_MAX_STEPS,
  agentMaxTokens: e.AGENT_MAX_TOKENS,
  agentMaxToolCalls: e.AGENT_MAX_TOOL_CALLS,
  serperApiKey: e.SERPER_API_KEY,

  jwtSecret: e.JWT_SECRET,
  jwtExpiresIn: e.JWT_EXPIRES_IN,
  seedAdminUsername: e.SEED_ADMIN_USERNAME,
  seedAdminPassword: e.SEED_ADMIN_PASSWORD,

  enforceQuota: e.ENFORCE_QUOTA,
  corsOrigins: e.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean),
  trustProxy: e.TRUST_PROXY,

  masterKey: e.MASTER_KEY,
  moderationEnabled: e.MODERATION_ENABLED,
  moderationProvider: e.MODERATION_PROVIDER,
  moderationRegion: e.MODERATION_REGION,

  guestDailyLimit: e.GUEST_DAILY_LIMIT,

  notifyProvider: e.NOTIFY_PROVIDER,
  renewBeforeDays: e.RENEW_BEFORE_DAYS,
  remindBeforeDays: e.REMIND_BEFORE_DAYS,
};
