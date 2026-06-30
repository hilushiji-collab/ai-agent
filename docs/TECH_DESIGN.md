# 技术设计文档 · AI 对话 Agent 服务

> Technical Design Document（TDD）
> 版本：**v3.0**（专业化重写）
> 配套：`docs/PRD.md`（需求）、`docs/API_SPEC.md`（接口契约）
> 风格：小白友好——关键技术都讲「是什么 / 为什么 / 类比」，核心模块给可直接参考的代码。

---

## ⛔ 0. 硬约束（先看，最重要）

**绝对不动你已有的两个容器**（属于你的 battery 项目）：
- `battery_postgres`（占用宿主机 `5432`）→ **不碰**
- `battery_redis` → **不碰**

**本项目自带一套依赖，端口全部错开、容器名加 `ai-agent-` 前缀**：

| 服务 | 你已有(不碰) | 本项目新建 | 容器名 |
|---|---|---|---|
| PostgreSQL | 5432 | **5433** | `ai-agent-pg` |
| Redis | 6379 | **6380** | `ai-agent-redis` |
| Nginx | — | **8080** | `ai-agent-nginx` |

> 两套完全隔离。本项目可随时 `docker-compose down -v` 整体清除，你的 battery 项目毫发无损。

---

## 1. DeepSeek API 速查（动手前必读）

> ⚠️ 模型能力、价格、限额会变，**最终以 https://platform.deepseek.com/api-docs 为准**。本节为写作时的认知基线。

### 1.1 接入方式
DeepSeek 是 **OpenAI 兼容** API——直接用 `openai` 官方 SDK，只改 `baseURL`：
```ts
import OpenAI from "openai";
const client = new OpenAI({
  apiKey: process.env.DEEPSEEK_API_KEY,
  baseURL: "https://api.deepseek.com",  // 关键
});
```

### 1.2 模型选择（重要的坑）
| 模型 | 定位 | Function Calling | JSON 输出 | 本项目 |
|---|---|---|---|---|
| `deepseek-chat` | 通用对话(V3系) | ✅ 支持 | ✅ 支持 | ✅ **用它** |
| `deepseek-reasoner` | 推理(R1系) | ⚠️ 历史上不支持工具调用/JSON 模式 | ⚠️ | ❌ 不用 |

> **结论**：Agent 必须用 `deepseek-chat`，因为我们重度依赖 **工具调用** 和 **JSON 输出**。这是新手常踩的坑——选了推理模型结果工具调用用不了。

### 1.3 关键参数与能力
- **上下文窗口**：约 64K tokens（以官方为准）。→ 决定了我们的上下文截断策略（见 §7）。
- **最大输出**：默认约 4K、可调到约 8K tokens。
- **流式**：`stream: true`，返回增量 chunk。
- **工具调用**：`tools` + `tool_choice`，支持一次返回多个 `tool_calls`（并行）。
- **JSON 模式**：`response_format: { type: "json_object" }`（提示词里需出现 "json" 字样）。
- **上下文缓存**：DeepSeek 自动对重复前缀做缓存，命中部分按更低价计费。usage 里会区分 `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`——我们落库时分开记，省钱看得见。

### 1.4 计费维度（建立成本意识）
计费 = 输入 token + 输出 token，且输入分**缓存命中**与**未命中**两档（命中便宜很多）。
→ 设计含义：**把稳定不变的内容（system 提示、工具定义）放在 messages 前部**，更易命中缓存。

### 1.5 错误与重试
| 现象 | HTTP | 我们的处理 |
|---|---|---|
| 鉴权失败 | 401 | 不重试，直接报配置错误 |
| 限流 | 429 | 指数退避重试 |
| 服务端错误 | 5xx | 指数退避重试 |
| 超时 | — | 按 `LLM_TIMEOUT_MS` 超时后重试 |
- 重试次数 `LLM_MAX_RETRIES`（默认 2），退避：1s → 2s → 4s（带抖动）。

---

## 2. 系统架构

### 2.1 架构图
```
                          ┌─────────────────────────────────┐
  浏览器 / curl  ───────►  │  Nginx 反向代理 (:8080)           │
                          │  · 统一入口 · 转发 API            │
                          │  · SSE 流式特殊配置(关缓冲)        │
                          └────────────────┬────────────────┘
                                           │  proxy_pass
                                           ▼
                          ┌─────────────────────────────────┐
                          │  Express API (:3000)             │
                          │  ┌───────────────────────────┐  │
                          │  │ middleware                │  │ trace-id/校验/限流/错误
                          │  ├───────────────────────────┤  │
                          │  │ Route (控制器)            │  │ 收发、参数校验
                          │  ├───────────────────────────┤  │
                          │  │ Service (业务/Agent编排)  │  │ 思考、编排
                          │  ├───────────────────────────┤  │
                          │  │ Repository (数据访问)     │  │ 只写 SQL
                          │  └───────────────────────────┘  │
                          │         infra(连接外部)          │
                          └───┬──────────┬──────────┬───────┘
                              │          │          │
                   ┌──────────▼──┐  ┌────▼────┐  ┌──▼──────────────┐
                   │ PostgreSQL  │  │  Redis  │  │  DeepSeek API   │
                   │ :5433       │  │ :6380   │  │  deepseek-chat  │
                   │ 对话/消息/  │  │ 缓存/   │  │  (外部 LLM)      │
                   │ 用量        │  │ 限流    │  │                 │
                   └─────────────┘  └─────────┘  └─────────────────┘
```

### 2.2 一次「Agent 请求」的完整生命周期
```
1. curl → Nginx(:8080) → Express(:3000)
2. middleware：生成 trace-id → 限流检查(Redis) → zod 校验 body
3. Route(agent.ts)：取 conversationId、userInput，调 service
4. Service(agent.service)：
   a. 取历史(先 Redis，未命中查 PG 回填) + 截断到预算内
   b. 进入 Agent 循环(最多 AGENT_MAX_STEPS):
        - 带 tools 调 DeepSeek
        - 有 tool_calls → 执行工具 → 结果回灌 → 继续循环
        - 无 tool_calls → 跳出，得到最终回复
   c. 每一步消息与 usage 落库(Repository)，更新 Redis 缓存
5. Route 返回结构化 JSON（含最终回复 + 本次工具调用轨迹 + usage）
6. 全程结构化日志，带 trace-id 串联
```

---

## 3. 技术选型（逐个解释）
| 技术 | 是什么 | 为什么用 | 类比 |
|---|---|---|---|
| TypeScript | 带类型的 JS | 编译期抓 bug | JS 的安全带 |
| Express | 经典 Node Web 框架 | 简单、资料多 | 后端的 jQuery |
| PostgreSQL | 关系型数据库 | 结构化存储 + JSONB | 超级 Excel |
| Redis | 内存键值库 | 缓存/限流，快 | 全局超快 Map |
| Nginx | 反向代理 | 统一入口、上线必备 | 大楼前台 |
| DeepSeek + openai SDK | LLM 与客户端 | 便宜、OpenAI 兼容 | 大脑 + 电话 |
| node-postgres(pg) | PG 驱动 | 社区标准、连接池 | — |
| ioredis | Redis 驱动 | 功能全 | — |
| zod | 运行时校验 | 校验请求体并推出 TS 类型 | 门卫 |
| pino | 结构化日志 | 快、JSON 日志 | 黑匣子 |
| tsx | 跑 TS | 开发热重载 | — |
| vitest | 测试框架 | 快、TS 友好 | — |

---

## 4. 目录结构
```
ai-agent/
├── docker-compose.yml
├── nginx/default.conf
├── .env / .env.example / .gitignore
├── package.json / tsconfig.json / README.md
├── docs/                       PRD.md · TECH_DESIGN.md · API_SPEC.md
├── migrations/
│   ├── 001_init.sql
│   └── run.ts                  迁移执行器
├── examples/                   curl 冒烟脚本
├── src/
│   ├── index.ts                启动入口(连依赖、优雅关闭)
│   ├── app.ts                  组装 Express
│   ├── config.ts               zod 校验环境变量
│   ├── logger.ts               pino 实例
│   │
│   ├── infra/                  连接外部依赖
│   │   ├── db.ts               PG 连接池
│   │   ├── redis.ts            Redis 客户端
│   │   └── llm.ts              DeepSeek 封装(chat/chatStream + 重试)
│   │
│   ├── middleware/
│   │   ├── traceId.ts          注入请求 id
│   │   ├── rateLimit.ts        Redis 限流
│   │   ├── validate.ts         zod 校验
│   │   └── errorHandler.ts     统一错误出口
│   │
│   ├── routes/                 控制器层
│   │   ├── conversations.ts · chat.ts · agent.ts
│   │   └── extract.ts · usage.ts · health.ts
│   │
│   ├── services/               业务层
│   │   ├── conversation.service.ts
│   │   ├── chat.service.ts
│   │   ├── agent.service.ts    ★ Agent 循环(核心)
│   │   ├── extract.service.ts
│   │   └── context.ts          上下文加载/截断
│   │
│   ├── repositories/           数据访问层(只写 SQL)
│   │   ├── conversation.repo.ts · message.repo.ts · usage.repo.ts
│   │
│   ├── tools/                  Agent 工具
│   │   ├── index.ts            注册表 + 给模型的 schema
│   │   ├── time.tool.ts · calculator.tool.ts · weather.tool.ts
│   │
│   ├── errors.ts               自定义错误类(AppError)
│   └── types/index.ts          共享类型
└── public/index.html           最简流式测试页
```
> **一句话记牢三层**：**Route 管收发，Service 管思考，Repository 管存取。** 新功能照这个顺序加文件，老代码基本不动。

---

## 5. 数据库设计

### 5.1 关系
```
conversations 1──< N messages
conversations 1──< N usage_logs
```

### 5.2 建表（`migrations/001_init.sql`）
```sql
CREATE TABLE IF NOT EXISTS conversations (
  id          BIGSERIAL PRIMARY KEY,
  title       TEXT NOT NULL DEFAULT '新会话',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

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

CREATE TABLE IF NOT EXISTS usage_logs (
  id                 BIGSERIAL PRIMARY KEY,
  conversation_id    BIGINT REFERENCES conversations(id) ON DELETE SET NULL,
  model              TEXT NOT NULL,
  prompt_tokens      INT NOT NULL DEFAULT 0,
  completion_tokens  INT NOT NULL DEFAULT 0,
  cache_hit_tokens   INT NOT NULL DEFAULT 0,  -- DeepSeek 缓存命中(更便宜)
  cache_miss_tokens  INT NOT NULL DEFAULT 0,
  total_tokens       INT NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_usage_conv    ON usage_logs(conversation_id);
```
> 为何 `role` 用 CHECK 约束？让数据库帮你挡住脏数据，比只靠代码可靠。
> 为何 `tool_calls` 用 JSONB？工具调用是嵌套结构，JSONB 存取方便且可查询内部字段。

### 5.3 迁移执行器
`migrations/run.ts`：按文件名顺序读取 `*.sql` 执行，并用一张 `schema_migrations` 表记录已执行版本，避免重复。`npm run migrate` 触发。

---

## 6. Redis 设计
| 用途 | Key | 类型 | TTL | 说明 |
|---|---|---|---|---|
| 上下文缓存 | `conv:{id}:messages` | String(JSON) | `CONTEXT_CACHE_TTL` | 缓存最近 N 条，命中省一次 PG 查询 |
| 限流 | `rl:{ip}:{minute}` | String(计数) | 60s | 固定窗口计数 |
| 幂等(可选) | `idem:{key}` | String | 短 | 防重复提交 |

**限流逻辑（固定窗口，够用且好懂）**
```
key = `rl:${ip}:${当前分钟}`
n = INCR key
if (n === 1) EXPIRE key 60
if (n > RATE_LIMIT_PER_MIN) → 429 + Retry-After
```
> 为什么缓存上下文？每轮对话都要读历史，频繁打 PG 慢；Redis 在内存里快得多。**写对话时同时更新缓存（write-through）**，保证一致。

---

## 7. 上下文管理（AI 项目的关键，别省）

**问题**：历史越聊越长，但模型上下文窗口有限（~64K），全塞进去既会超限也烧钱。

**策略（`services/context.ts`）**
```
loadContext(conversationId):
  msgs = Redis 命中 ? 缓存 : (查 PG 后回填 Redis)
  system = 取出/构造首条 system 提示词(始终保留)
  recent = msgs 里最近 CONTEXT_MAX_MESSAGES 条
  return [system, ...recent]
```
要点：
1. **system 提示词永远保留**（人设/规则不能丢）。
2. 只带最近 N 条；更早的丢弃（进阶：做摘要后再带）。
3. 为本轮**回复预留 token 预算**，`输入预算 + 预期输出 < 窗口`。
4. 稳定内容靠前 → 命中 DeepSeek 缓存更省钱。

---

## 8. 核心模块设计

### 8.1 DeepSeek 封装（`infra/llm.ts`）
```ts
import OpenAI from "openai";
import { config } from "../config";

const client = new OpenAI({
  apiKey: config.deepseekApiKey,
  baseURL: config.deepseekBaseUrl,
  timeout: config.llmTimeoutMs,
  maxRetries: 0,           // 我们自己控重试，便于打日志/退避
});

export const MODEL = config.deepseekModel; // deepseek-chat

// 非流式：带超时 + 指数退避重试
export async function chat(params) {
  return withRetry(() => client.chat.completions.create({ ...params, stream: false }));
}

// 流式：返回 async generator，逐块吐文本/工具增量
export async function* chatStream(params) {
  const stream = await client.chat.completions.create({ ...params, stream: true });
  for await (const chunk of stream) yield chunk.choices[0]?.delta;
}
```
- `withRetry`：仅对 429/5xx/超时退避重试，对 401/400 不重试。

### 8.2 工具注册表（`tools/index.ts`）—— 扩展性的关键
```ts
// 每个工具 = 给模型看的 schema + 实际执行函数，集中注册
export const toolRegistry = {
  get_current_time: {
    schema: {
      type: "function",
      function: {
        name: "get_current_time",
        description: "获取当前日期和时间",
        parameters: { type: "object", properties: {} },
      },
    },
    run: async () => new Date().toISOString(),
  },
  calculator: {
    schema: {
      type: "function",
      function: {
        name: "calculator",
        description: "计算一个数学表达式并返回结果",
        parameters: {
          type: "object",
          properties: { expression: { type: "string", description: "如 (23+19)*7" } },
          required: ["expression"],
        },
      },
    },
    run: async ({ expression }) => safeEvaluate(expression), // 用安全表达式解析，绝不用 eval
  },
  get_weather: { /* schema + mock run */ },
};

export const toolSchemas = Object.values(toolRegistry).map(t => t.schema);
export async function execTool(name, args) {
  const t = toolRegistry[name];
  if (!t) return { error: `unknown tool: ${name}` };
  try { return { result: await t.run(args) }; }
  catch (e) { return { error: String(e?.message ?? e) }; } // 工具失败不抛，回灌错误
}
```
> 加新工具 = 往注册表加一项，**Agent 循环代码一行都不用改**。这就是注册表模式的价值。

### 8.3 Agent 循环（`services/agent.service.ts`）★ 本项目灵魂
```
async function runAgent(conversationId, userInput):
  messages = await loadContext(conversationId)
  messages.push({ role: "user", content: userInput })
  await saveMessage(conversationId, user 消息)

  trace = []                                   // 记录工具调用轨迹
  for step in 1..AGENT_MAX_STEPS:
    resp = await chat({ model, messages, tools: toolSchemas })
    await recordUsage(conversationId, resp.usage)
    msg = resp.choices[0].message

    if (!msg.tool_calls):                       // 模型给出最终答案
      await saveMessage(conversationId, assistant 文本)
      return { reply: msg.content, trace, steps: step }

    // 有工具调用：先存 assistant(tool_calls)，再并行执行所有调用
    messages.push(msg); await saveMessage(conversationId, assistant tool_calls)
    const results = await Promise.all(msg.tool_calls.map(async (call) => {
      const args = JSON.parse(call.function.arguments || "{}")
      const out  = await execTool(call.function.name, args)   // 失败也返回 {error}
      trace.push({ name: call.function.name, args, out })
      return { role: "tool", tool_call_id: call.id, content: JSON.stringify(out) }
    }))
    for (const r of results) { messages.push(r); await saveMessage(conversationId, r) }
    // 回到循环顶部，带着工具结果再问模型

  return { reply: "已达到最大步数，请简化问题再试。", trace, steps: AGENT_MAX_STEPS }
```
**这段是 Agent 的本质**：模型负责"决定调哪个工具"，你的代码负责"执行并把结果喂回去"，循环直到模型满意。吃透它，你就懂了市面上 90% 的 Agent。

### 8.4 SSE 流式（`routes/chat.ts`）
```ts
res.writeHead(200, {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  "Connection": "keep-alive",
  "X-Accel-Buffering": "no",        // 提示 Nginx 别缓冲
});
const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

let full = "";
try {
  for await (const delta of chatStream({ model, messages })) {
    if (delta?.content) { full += delta.content; send("delta", { text: delta.content }); }
  }
  const saved = await saveAssistantMessage(conversationId, full); // 结束落库
  send("done", { messageId: saved.id });
} catch (e) {
  send("error", { code: "LLM_ERROR", message: "生成失败" });
} finally {
  res.end();
}
```
> 坑：客户端可能中途断开（`req.on("close")`），要能感知并停止生成，避免空转烧 token。

### 8.5 结构化抽取（`services/extract.service.ts`）
- 用 `response_format: { type: "json_object" }` + system 里给出目标 JSON 结构与"缺失填 null、不要编造"的约束。
- 拿到结果后**服务端再用 zod 校验一遍**——模型偶尔会跑偏，双保险。

---

## 9. 错误处理规范
自定义 `AppError(code, httpStatus, message)`，业务层抛它，统一中间件兜底：
| 场景 | code | HTTP |
|---|---|---|
| 参数校验失败 | BAD_REQUEST | 400 |
| 资源不存在 | NOT_FOUND | 404 |
| 限流 | RATE_LIMITED | 429 |
| LLM 报错/超时 | LLM_ERROR | 502 |
| 依赖不可用 | SERVICE_UNAVAILABLE | 503 |
| 未知 | INTERNAL | 500 |
- 统一响应：`{ "error": { "code", "message", "traceId" } }`
- **生产环境绝不返回堆栈**，但堆栈要打进日志（带 traceId 便于排查）。

---

## 10. 可观测性
- **请求日志**：method、path、status、耗时、traceId。
- **LLM 日志**：model、prompt/completion/total token、cache 命中、耗时、是否走工具、step 数。
- **trace-id**：每请求一个 id（中间件注入），贯穿所有日志，排查时一搜到底。
- **/health**：探测 PG（`SELECT 1`）、Redis（`PING`）、可选 DeepSeek（轻量请求/跳过），任一异常→`degraded`。

---

## 11. 安全
| 风险 | 对策 |
|---|---|
| 密钥泄露 | 仅存 `.env`，已 gitignore；日志不打印 key |
| SQL 注入 | 一律参数化查询（`$1,$2`），绝不拼字符串 |
| 代码注入(calculator) | **禁用 `eval`**，用安全表达式解析（如 expr-eval 类库）并限制字符集 |
| 提示注入(Prompt Injection) | 工具结果作为数据回灌，不直接当指令执行；危险工具需白名单 |
| 刷接口烧钱 | Redis 限流 + Agent 步数上限 + 上下文截断 |
| 堆栈泄露 | 统一错误中间件，对外只给 code+message |

---

## 12. 健壮性
- **连接池**：PG 用 `pg.Pool`；Redis 单例复用。
- **超时+重试**：LLM 调用见 §8.1。
- **优雅关闭**：监听 `SIGTERM/SIGINT` → 停止收新请求 → 关 PG/Redis 连接 → 退出。
- **启动自检**：`config.ts` 用 zod 校验环境变量，缺 `DEEPSEEK_API_KEY`/`DATABASE_URL` 等直接拒启并打印缺啥。

---

## 13. 测试策略
| 层 | 工具 | 测什么 |
|---|---|---|
| 单元 | vitest | calculator 安全求值、上下文截断、限流计数 |
| 集成 | vitest + 测试库 | 会话 CRUD（连真实 PG，用独立测试库） |
| Agent 评测 | 自写脚本 | 跑 PRD §6.2 评测集，校验工具选择正确性 |
| 冒烟 | curl 脚本(examples/) | 启动后一键验证各接口 happy path |
- LLM 在单测中**打桩(mock)**，避免真实计费与不确定性。

---

## 14. Nginx 配置（`nginx/default.conf`）
```nginx
server {
    listen 8080;
    location / {
        proxy_pass http://host.docker.internal:3000;  # 转发到宿主机 Express
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        # —— SSE 流式关键：关缓冲，否则流式被攒成一坨 ——
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        chunked_transfer_encoding on;
    }
}
```
> `host.docker.internal` 让容器里的 Nginx 访问到宿主机上 `npm run dev` 起的 Express。

---

## 15. docker-compose（`docker-compose.yml`，不碰你的 battery 容器）
```yaml
services:
  ai-agent-pg:
    image: postgres:16
    container_name: ai-agent-pg
    restart: unless-stopped
    ports: ["5433:5432"]                  # 宿主机 5433，避开你的 5432
    environment:
      POSTGRES_USER: aiagent
      POSTGRES_PASSWORD: ${PG_PASSWORD:-aiagent_pwd}   # 本地默认；生产强制必填
      POSTGRES_DB: ai_agent
    volumes: ["ai_agent_pgdata:/var/lib/postgresql/data"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U aiagent -d ai_agent"]
      interval: 5s
      timeout: 3s
      retries: 10

  ai-agent-redis:
    image: redis:7
    container_name: ai-agent-redis
    restart: unless-stopped
    ports: ["6380:6379"]                  # 宿主机 6380，避开默认 6379

  ai-agent-nginx:
    image: nginx:alpine
    container_name: ai-agent-nginx
    restart: unless-stopped
    ports: ["8080:8080"]
    volumes: ["./nginx/default.conf:/etc/nginx/conf.d/default.conf:ro"]
    extra_hosts: ["host.docker.internal:host-gateway"]

volumes:
  ai_agent_pgdata:
```

---

## 16. NPM Scripts（`package.json` 关键）
```json
{
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "build": "tsc -p tsconfig.json",
    "start": "node dist/index.js",
    "migrate": "tsx migrations/run.ts",
    "test": "vitest run",
    "smoke": "bash examples/smoke.sh"
  }
}
```

---

## 17. 启动顺序（README 会展开）
```bash
docker-compose up -d        # 1. 起 pg(5433)+redis(6380)+nginx(8080)
npm install                 # 2. 装依赖
cp .env.example .env        # 3. 配置(已含你的 DeepSeek key)
npm run migrate             # 4. 建表
npm run dev                 # 5. 启动
curl localhost:3000/health  # 6. 自检(期望三依赖全绿)
```

---

## 18. 风险登记
| 风险 | 等级 | 对策 |
|---|---|---|
| 选错模型(reasoner 不支持工具) | 高 | 固定 `deepseek-chat`，§1.2 已标注 |
| 端口冲突 | 中 | 已用 5433/6380/8080 避开 |
| 流式被 Nginx 缓冲 | 中 | `proxy_buffering off` + `X-Accel-Buffering: no` |
| calculator 注入 | 中 | 安全解析库，禁 eval |
| 上下文超窗/烧钱 | 中 | 截断策略 + 限流 + 步数上限 |
| DeepSeek 余额耗尽 | 低 | 小额充值 + 用量统计预警 |
