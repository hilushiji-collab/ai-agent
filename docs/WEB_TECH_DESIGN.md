# 技术设计 · AI Agent Web 控制台

| 项 | 值 |
|---|---|
| 文档版本 | v2.0 |
| 状态 | Draft（待评审） |
| 配套 | `WEB_PRD.md`、`API_SPEC.md` |
| 最后更新 | 2026-06-13 |

**变更记录**

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-06-13 | 初版 |
| v2.0 | 2026-06-13 | 重写至资深水平：补时序图、ADR、并发一致性、威胁建模、审计、前端状态/流式中断、设计系统(主题色) |

> 含两部分：**① 后端改造**、**② 前端实现**。风格：资深深度 + 小白可读，关键处给可运行代码。

---

## 1. 架构

### 1.1 上下文（谁和谁通信）
```
[浏览器 React SPA] ──HTTP/JSON + SSE，Authorization: Bearer──> [Nginx:8080]
                                                                  │ 托管前端静态 + 反代 /api
                                                                  ▼
                                                            [Express:3000]
                                                  鉴权→授权→配额→业务(三层)
                                                    │         │        │
                                              [PostgreSQL] [Redis]  [DeepSeek 多模型]
```

### 1.2 请求管线（中间件顺序，从外到内）
```
traceId → CORS → json解析 → (公开路由: /auth/login)
        → requireAuth(JWT) → requireRole(仅/admin) → rateLimit → quotaCheck(仅发消息)
        → 业务路由 → 统一错误处理
```

### 1.3 关键时序图

**(a) 登录**
```
前端                    Express                 PostgreSQL
 │  md5(pwd)             │                         │
 │──POST /auth/login────>│                         │
 │                       │──SELECT user by name───>│
 │                       │<──row(hash,status,role)─│
 │             bcrypt.compare(md5pwd, hash)        │
 │             校验 status=active                   │
 │             jwt.sign({uid,role})                │
 │<──{token,user}────────│                         │
 │ tokenStore.save(base64(token))                  │
```

**(b) 发送消息（含配额 + 模型校验 + 流式 + 入账）**
```
前端           Express                         PG / DeepSeek
 │─POST /:id/messages/stream {content,model}─>│
 │            校验会话属主(user_id=uid)         │
 │            校验 model ∈ enabled             │
 │            quotaCheck: used < quota ? 否→402 │
 │            loadContext(会话历史)            │
 │            ┌── DeepSeek stream ───────────> DeepSeek
 │<─SSE delta─┤  逐 chunk                       │
 │<─SSE delta─┤                                 │
 │            └── 完成: 落库 assistant 消息      │──> PG
 │            原子入账: used += total_tokens     │──> PG (UPDATE..RETURNING)
 │<─SSE done {usage}──────────────────────────│
 │  (若客户端断开: req.close → abort 上游流, 已产生token仍入账)
```

**(c) 重发（事务截断重生）**
```
前端                Express                      PG
 │─POST /:id/messages/:mid/resend {content?}─>│
 │         BEGIN                                │
 │         校验 mid 属于会话且 role=user        │
 │         DELETE messages WHERE conv=:id AND id> :mid │
 │         (可选)UPDATE 该 user 消息 content     │
 │         COMMIT                               │
 │         以截断后历史走流式重生(同 b)          │
```

---

## 2. 架构决策记录（ADR 摘选）

**ADR-1 鉴权用 JWT 无状态 vs 服务端 Session**
- 背景：单机、要简单。决策：JWT。后果：省服务端存储；**代价**是无法即时注销，故有效期设短(7d)，"强制下线"留二期(Redis 黑名单)。

**ADR-2 Token 计数：冗余列 vs 每次聚合 usage_logs**
- 背景：每次发消息都要判配额，实时 `SUM(usage_logs)` 在量大时慢。决策：`users.token_used` 冗余计数 + 原子自增，`usage_logs` 作明细与对账源。后果：快；**代价**是可能漂移→加每日对账任务校正。

**ADR-3 重发：截断重生 vs 分支树**
- 决策：截断重生（物理删后续）。后果：实现简单、心智清晰；**代价**：丢历史分支（本期可接受，已二次确认）。

**ADR-4 流式：SSE vs WebSocket**
- 决策：SSE（单向、HTTP 原生、Nginx 友好）。后果：够用；双向交互(打断/多路)留二期 WS。

**ADR-5 前端状态：zustand vs Redux**
- 决策：zustand（样板少、够轻）。后果：上手快；大型团队协作规范留后续。

**ADR-6 额度用量存储：全 PG vs PG+Redis 混合**
- 背景：三层窗口(5h/周/月)。决策：月度(充值/钱)存 PG 可对账；5h/周(节流阀)存 Redis 自带 TTL。后果：实现简洁、重置零成本；**代价**：Redis 丢数据会提前重置周/5h(可接受，非金融账)。

**ADR-7 前后端分离域名 → CORS vs 同源代理**
- 背景：前端独立部署/CDN。决策：分离域名 + CORS 白名单 + Authorization 头(非 Cookie)。后果：解耦、前端可独立发布；**代价**：需维护 Origin 白名单、预检请求(OPTIONS)；因用 Bearer 头而非 Cookie，CSRF 风险低。

---

# 第一部分 · 后端改造

## 3. 数据模型

### 3.1 迁移 `migrations/002_auth.sql`
```sql
-- ============ 用户 ============
CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,                              -- bcrypt(md5(明文))
  role          TEXT NOT NULL DEFAULT 'user'
                CHECK (role IN ('superadmin','user')),
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active','disabled')),
  -- ===== 三层额度上限（0 = 该层不限）=====
  limit_month   BIGINT NOT NULL DEFAULT 1000000 CHECK (limit_month >= 0), -- 月充值额度
  limit_week    BIGINT NOT NULL DEFAULT 0 CHECK (limit_week >= 0),        -- 每周上限
  limit_5h      BIGINT NOT NULL DEFAULT 0 CHECK (limit_5h >= 0),          -- 每5小时上限
  -- ===== 月度用量(durable，充值制；周/5h 用量放 Redis)=====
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
  input_price  NUMERIC(10,6) NOT NULL DEFAULT 0,  -- 元/千token(输入)
  output_price NUMERIC(10,6) NOT NULL DEFAULT 0,  -- 元/千token(输出)
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============ 会话/用量 关联用户 ============
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS model   TEXT;            -- 当前模型
CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id, updated_at DESC);

ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_usage_user_time ON usage_logs(user_id, created_at);

-- ============ 审计日志 ============
CREATE TABLE IF NOT EXISTS audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,  -- 谁
  action      TEXT NOT NULL,                                   -- create_user / update_quota ...
  target_type TEXT,                                            -- user / model
  target_id   TEXT,
  detail      JSONB,                                           -- 改了什么(脱敏)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at);
```
> 设计要点：`CHECK` 约束把脏数据挡在库层；`idx_conv_user(user_id, updated_at DESC)` 直接服务"我的会话倒序"查询，避免回表排序。

### 3.2 种子 `migrations/seed.ts`
- 若无 superadmin：用 `SEED_ADMIN_USERNAME/PASSWORD` 建一个（库里存 `bcrypt(md5(明文))`，与登录一致）。
- 若无任何 model：插入默认 `deepseek-chat`（enabled）。
- 幂等：可重复执行。

### 3.3 月度计数并发一致性（资深关注点）
**问题**：两个请求同时入账，`SELECT used; used+=x; UPDATE` 会丢更新（竞态）。
**对策**：用**原子自增**，一条 SQL 完成读改写（月度层；周/5h 层用 Redis `INCRBY` 天然原子）：
```sql
UPDATE users SET month_used = month_used + $1, updated_at = now()
WHERE id = $2
RETURNING month_used, limit_month;
```
**严格模式**（要杜绝超额时用条件原子扣减，无行返回即超额）：
```sql
UPDATE users SET month_used = month_used + $est
WHERE id=$id AND (limit_month=0 OR month_used + $est <= limit_month)
RETURNING id;
```
**对账任务**（每日）：`month_used := SUM(usage_logs.total_tokens WHERE 本月)`，修正漂移；Redis 周/5h 计数到期自动清，无需对账。

---

## 4. 认证设计
依赖：`bcrypt`、`jsonwebtoken`。

- **JWT claims**：`{ uid, role, iat, exp }`；`exp` = 7d；密钥 `JWT_SECRET`（强随机、仅后端）。
- **密码链路**：前端 `md5(明文)` → 后端 `bcrypt.compare(md5, hash)`；存储 `bcrypt(md5(明文))`，cost≥10。
  - 安全说明：MD5 仅"前端不裸传明文"的弱混淆，真实强度来自 **bcrypt + HTTPS**。详见 §13。
- **登录限流/锁定**：Redis `login_fail:{username}` 计数，5 次/5 分钟触发短锁（429）。防暴力破解。
- **错误不区分**：用户名错/密码错统一返回"用户名或密码错误"，防账号枚举。

中间件 `src/middleware/auth.ts`：
```ts
export function requireAuth(req, res, next) {
  const m = (req.headers.authorization || "").match(/^Bearer (.+)$/);
  if (!m) return next(Errors.unauthorized());
  try { req.user = jwt.verify(m[1], config.jwtSecret); next(); }
  catch { next(Errors.unauthorized()); }
}
export const requireRole = (role) => (req, _res, next) =>
  req.user?.role === role ? next() : next(Errors.forbidden());
```

## 5. 授权与数据隔离（防越权，纵深防御）
- 路由层：`/admin/*` 挂 `requireRole('superadmin')`。
- 服务层：会话/消息/用量操作一律带 `AND user_id = req.user.uid`；查不到按 **404**（不暴露资源存在性）。
```ts
// 取会话并校验属主，否则 404
async function getOwnedConversation(id, uid) {
  const c = await getConversation(id);
  if (!c || String(c.user_id) !== String(uid)) throw Errors.notFound();
  return c;
}
```

## 6. 额度引擎（三层时间窗，资深核心）

### 6.1 模型
三层窗口，**发送放行 = 三层全部未超**（BR-Q1）。存储分两类：
| 层 | 上限 | 用量存储 | 重置 | 选型理由 |
|---|---|---|---|---|
| 每5小时 | `limit_5h` | **Redis** `q:5h:{uid}` | 窗口 TTL 到点 | 短窗、易失可接受，重置即清零 |
| 每周 | `limit_week` | **Redis** `q:wk:{uid}` | 周一 00:00 (TTL 到周末) | 同上 |
| 每月(充值) | `limit_month` | **PG** `users.month_used` + `month_reset_at` | 每月充值日 | 关乎"钱/充值"，需持久、可对账 |

> 设计取舍(ADR-6)：月度是"充值余额"必须持久 → PG；周/5h 是"节流阀"丢了也只是提前重置 → Redis(省一张表、自带 TTL)。

### 6.2 窗口 Key 与重置
- 5h：`q:5h:{uid}:{floor(now/5h)}`，`EXPIRE 5h`。窗口对齐到 5 小时块，重置时间 = 块结束，可回显给用户。
- 周：`q:wk:{uid}:{ISO周}`，`EXPIRE` 到本周日 23:59。
- 月：`month_reset_at` 到点时，惰性重置——任一请求发现 `now >= month_reset_at` 则 `month_used=0, month_reset_at=下月1号`（也可加定时任务兜底）。

### 6.3 预检 `quotaMiddleware`（仅发消息/重发/agent）
```ts
// 伪代码：任一层超限即拒绝，并返回是哪层 + 重置时间
async function quotaCheck(uid) {
  const u = await getUserQuota(uid);             // limit_5h/week/month, month_used, reset_at
  lazyResetMonthIfDue(u);                        // 月窗到点惰性重置
  const checks = [
    { name: "5h",    limit: u.limit_5h,    used: await redis.get(key5h(uid))  ?? 0, resetAt: end5h() },
    { name: "week",  limit: u.limit_week,  used: await redis.get(keyWk(uid))  ?? 0, resetAt: endWeek() },
    { name: "month", limit: u.limit_month, used: u.month_used,                      resetAt: u.month_reset_at },
  ];
  for (const c of checks)
    if (c.limit > 0 && c.used >= c.limit)
      throw Errors.paymentRequired(`${c.name} 额度已用尽，将于 ${fmt(c.resetAt)} 重置`);
}
```
> 注：预检是"先判后扣"，存在 TOCTOU 窗口可能小幅超额——本期可接受（额度是软控成本，不是金融账）。要严格则改"条件原子扣减"(见 §3.3 严格模式)。

### 6.4 入账（三层同时累加）
每次模型调用后，按实际 `total_tokens` 同时累加三层：
```ts
async function chargeUsage(uid, tokens) {
  // 5h / 周：Redis 自增 + 首次设 TTL
  await redis.incrby(key5h(uid), tokens); await redis.expire(key5h(uid), ttl5h(), "NX");
  await redis.incrby(keyWk(uid), tokens); await redis.expire(keyWk(uid), ttlWeek(), "NX");
  // 月：PG 原子自增(§3.3)
  await pool.query("UPDATE users SET month_used = month_used + $1 WHERE id=$2", [tokens, uid]);
  // 明细：永久落 usage_logs(对账基准, BR-Q5)
}
```
- **流式/Agent 中断也入账**（BR-Q3）：在 `finally` 按已累计 usage 调 `chargeUsage`，防"边生成边断开"绕过。
- Agent 多步：每步产生的 usage 都计入。

### 6.5 额度查询接口（给前端额度条）
`GET /api/auth/me` 扩展返回三层 `{limit, used, resetAt}`，前端取最紧张层着色 + 显示重置倒计时（PRD F-C8）。

## 7. 模型管理与切换
- 用户发消息带 `model`；后端查"启用模型集合"（**Redis 缓存** `models:enabled`，超管增改时失效），校验命中否则 400。
- 落库 `conversations.model`；调用 `chat/chatStream/runAgent` 时把 model 透传给 DeepSeek 封装（封装签名加可选 `model`）。
- 默认值链：请求 model → 会话 model → 系统默认 `deepseek-chat`。

## 8. 重发（事务保证）
```ts
await tx(async (q) => {
  const msg = await q("SELECT * FROM messages WHERE id=$1 AND conversation_id=$2", [mid, cid]);
  if (!msg.rows[0] || msg.rows[0].role !== "user") throw Errors.badRequest("只能重发用户消息");
  await q("DELETE FROM messages WHERE conversation_id=$1 AND id > $2", [cid, mid]);
  if (newContent) await q("UPDATE messages SET content=$1 WHERE id=$2", [newContent, mid]);
});
// 事务外：以截断后的历史走流式重生
await invalidateHistory(cid); // 清上下文缓存
```

## 9. 接口契约（关键端点，错误码见 PRD §6）
| 方法 | 路径 | 权限 | 请求体 | 成功响应 |
|---|---|---|---|---|
| POST | `/api/auth/login` | 公开 | `{username, password:md5}` | `{token, user}` |
| GET | `/api/auth/me` | 登录 | — | `{id,username,role,tokenQuota,tokenUsed}` |
| POST | `/api/auth/password` | 登录 | `{oldPassword:md5,newPassword:md5}` | `204` |
| GET | `/api/conversations` | 登录 | `?page&pageSize` | `{items,page,pageSize,total}` |
| POST | `/api/conversations` | 登录 | `{title?}` | `{id,title,model}` |
| GET/DELETE | `/api/conversations/:id` | 属主 | — | 详情 / `204` |
| POST | `/api/conversations/:id/messages[/stream]` | 属主 | `{content, model?, mode?}` | 同步`{reply,usage}` / SSE |
| POST | `/api/conversations/:id/messages/:mid/resend[/stream]` | 属主 | `{content?, model?}` | SSE |
| GET | `/api/models` | 登录 | — | `[{id,name,alias}]`(仅enabled) |
| GET/POST/PATCH/DELETE | `/api/admin/users[/:id]` | 超管 | 见 PRD F-U | … |
| POST | `/api/admin/users/:id/password` | 超管 | `{newPassword:md5}` | `204` |
| GET/POST/PATCH/DELETE | `/api/admin/models[/:id]` | 超管 | 见 PRD F-M | … |
| GET | `/api/admin/usage` | 超管 | `?from&to&groupBy` | 聚合 |
| GET | `/api/admin/audit` | 超管 | `?page` | 审计列表 |

> 完整字段级 schema 增补到 `API_SPEC.md`。

---

# 第二部分 · 前端实现

## 10. 技术栈
| 技术 | 作用 |
|---|---|
| React 18 + TypeScript | UI + 类型 |
| Vite | 构建/dev server |
| antd 5 | 组件库（ConfigProvider 注入主题） |
| axios | HTTP（拦截器） |
| react-router 6 | 路由 + 守卫 |
| zustand | 全局状态（auth/会话） |
| crypto-js | 前端 MD5 |
| react-markdown + remark-gfm | Markdown 渲染(GFM) |
| rehype-highlight + rehype-sanitize | 代码高亮 + XSS 消毒 |
| @tanstack/react-query（可选） | 列表请求/缓存 |
| dayjs | 时间格式化 |

## 11. 目录结构
```
web/
├── index.html  vite.config.ts  tsconfig.json  package.json
└── src/
    ├── main.tsx                # 挂 ConfigProvider(主题) + RouterProvider
    ├── App.tsx                 # 路由表
    ├── theme/
    │   ├── tokens.ts           # 主题色板(见 §13)
    │   └── antd-theme.ts       # antd theme 配置
    ├── api/
    │   ├── client.ts           # axios 实例 + 拦截器
    │   ├── stream.ts           # SSE 消费(fetch+AbortController)
    │   ├── auth.ts conversations.ts models.ts admin.ts
    ├── store/
    │   ├── auth.store.ts        # user/token/login/logout
    │   └── chat.store.ts        # 当前会话/消息/生成中状态
    ├── router/guards.tsx        # RequireAuth / RequireRole
    ├── layouts/MainLayout.tsx
    ├── pages/
    │   ├── Login.tsx
    │   ├── chat/{index,ConversationList,MessageList,MessageBubble,Composer}.tsx
    │   └── admin/{Users,Models,Usage,Audit}.tsx
    ├── components/{ModelSelect,UsageBadge,Empty,Loading}.tsx
    ├── hooks/useChatStream.ts
    ├── utils/{md5,tokenStore,format}.ts
    └── types/index.ts
```

## 12. 前端关键实现

### 12.1 token 存储（key MD5、value Base64）`utils/tokenStore.ts`
```ts
import md5 from "crypto-js/md5";
const TOKEN_KEY = md5("ai-agent:token").toString();      // 混淆 key
export const tokenStore = {
  save: (t: string) => localStorage.setItem(TOKEN_KEY, btoa(encodeURIComponent(t))),
  load: (): string | null => {
    const v = localStorage.getItem(TOKEN_KEY);
    try { return v ? decodeURIComponent(atob(v)) : null; } catch { return null; }
  },
  clear: () => localStorage.removeItem(TOKEN_KEY),
};
```

### 12.2 axios 拦截器 `api/client.ts`
```ts
export const api = axios.create({ baseURL: "/api", timeout: 60000 });
api.interceptors.request.use((c) => {
  const t = tokenStore.load();
  if (t) c.headers.Authorization = `Bearer ${t}`;
  return c;
});
api.interceptors.response.use(
  (r) => r,
  (err) => {
    const e = err.response?.data?.error ?? { message: "网络错误" };
    if (err.response?.status === 401) { useAuthStore.getState().logout(); }
    message.error(e.message);            // antd 全局提示
    return Promise.reject(e);
  },
);
```

### 12.3 路由守卫 `router/guards.tsx`
```tsx
export const RequireAuth = ({ children }) =>
  useAuthStore((s) => s.user) ? children : <Navigate to="/login" replace />;
export const RequireRole = ({ role, children }) =>
  useAuthStore((s) => s.user)?.role === role ? children : <Navigate to="/chat" replace />;
```

### 12.4 流式 Hook（可中断、可入账）`hooks/useChatStream.ts`
> 资深关注点：用 `AbortController` 支持"停止生成"，并在断开/错误时正确收尾。
```ts
export function useChatStream() {
  const ctrl = useRef<AbortController | null>(null);

  async function start(convId, body, { onDelta, onDone, onError }) {
    ctrl.current = new AbortController();
    try {
      const res = await fetch(`/api/conversations/${convId}/messages/stream`, {
        method: "POST", signal: ctrl.current.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenStore.load()}` },
        body: JSON.stringify(body),
      });
      if (!res.ok) { onError(await res.json().catch(() => ({}))); return; }
      const reader = res.body!.getReader();
      const dec = new TextDecoder(); let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const frames = buf.split("\n\n"); buf = frames.pop() || "";
        for (const f of frames) {
          const ev = /event: (.*)/.exec(f)?.[1];
          const data = JSON.parse(/data: (.*)/.exec(f)?.[1] || "{}");
          if (ev === "delta") onDelta(data.text);
          else if (ev === "done") onDone(data);
          else if (ev === "error") onError(data);
        }
      }
    } catch (e: any) {
      if (e.name === "AbortError") onDone({ aborted: true }); // 用户主动停止
      else onError({ message: "连接中断" });
    }
  }
  const stop = () => ctrl.current?.abort();
  return { start, stop };
}
```

### 12.5 三态与并发约束
- **加载/空/错误**三态统一封装组件，全列表/详情复用。
- 生成中：`chat.store.streaming=true` → 禁用 Composer，显示"停止生成"。
- 乐观更新：发送即先把 user 气泡推入列表（pending），失败回滚。

### 12.6 Markdown 渲染 + 代码高亮（AI 回复必备）
依赖：`react-markdown` + `remark-gfm`(表格/任务列表/删除线) + `rehype-highlight`(代码高亮) + `rehype-sanitize`(防 XSS)。
```tsx
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import rehypeSanitize from "rehype-sanitize";
import "highlight.js/styles/github.css";

export function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeSanitize, rehypeHighlight]}   // 先消毒再高亮
      components={{
        code: CodeBlock,        // 自定义代码块：带语言标签 + 复制按钮
        a: (p) => <a {...p} target="_blank" rel="noopener noreferrer" />,
      }}
    >
      {text}
    </ReactMarkdown>
  );
}
```
**渲染范围**：标准 GFM——标题/列表/表格/引用/链接/行内码/围栏代码块/任务列表/删除线；代码块语法高亮 + 语言标识 + **一键复制**。
**安全**：
- 必须 `rehype-sanitize`，**禁止** `dangerouslySetInnerHTML` 裸渲染模型输出（模型输出视为不可信）。
- 链接强制 `rel="noopener noreferrer"`，禁 `javascript:` 协议。
- 禁内联 `<script>`/`<style>`/事件属性（sanitize 默认拦截）。
**流式兼容**：流式逐字时 Markdown 可能阶段性不完整（如代码块未闭合），渲染要容错；可"流式中用纯文本、done 后切 Markdown"以避免抖动。

## 13. 设计系统 · 主题（品牌色板）

### 13.1 品牌色
- 主色（Primary）：`#009347` 翠绿
- 主色加深（Active/标题/侧栏）：`#00523d` 墨绿

### 13.2 绿色色阶（由浅到深，10 级，antd 风格）
| Token | 色值 | 用途 |
|---|---|---|
| green-1 | `#e8f6ee` | 最浅背景、选中行底色、气泡底 |
| green-2 | `#c3e9d4` | hover 背景、标签底 |
| green-3 | `#97d9b6` | 边框、分隔、禁用主色 |
| green-4 | `#63c693` | 次要按钮、icon |
| green-5 | `#2faf6c` | 主色 hover 前的过渡 |
| **green-6** | **`#009347`** | **主色 colorPrimary** |
| green-7 | `#007d3c` | 主色 hover |
| green-8 | `#006631` | 主色 active |
| green-9 | `#00523d` | 深色：侧栏/页头/强调 |
| green-10 | `#003b2b` | 最深：文字在浅绿底上 |

辅助：
- 成功 `#009347`(同主色) · 警告 `#e8a317` · 错误 `#d4380d` · 信息 `#0a7d9e`
- 中性：文字 `#1f2d28`、次文字 `#5b6b64`、边框 `#e3ebe7`、页面底 `#f4f8f6`

### 13.3 antd 主题配置 `theme/antd-theme.ts`
```ts
import type { ThemeConfig } from "antd";
export const antdTheme: ThemeConfig = {
  token: {
    colorPrimary: "#009347",
    colorsuccess: "#009347",
    colorInfo: "#009347",
    colorLink: "#007d3c",
    colorBgLayout: "#f4f8f6",     // 浅绿灰页面底
    borderRadius: 8,
    fontSize: 14,
    colorTextBase: "#1f2d28",
  },
  components: {
    Layout: {
      headerBg: "#00523d",         // 页头墨绿
      siderBg: "#00523d",          // 侧栏墨绿
      bodyBg: "#f4f8f6",
      headerColor: "#ffffff",
    },
    Menu: {
      darkItemBg: "#00523d",
      darkItemSelectedBg: "#009347",  // 选中翠绿
      darkItemHoverBg: "#006631",
    },
    Button: { colorPrimaryHover: "#007d3c", colorPrimaryActive: "#006631" },
    Table: { headerBg: "#e8f6ee", rowSelectedBg: "#e8f6ee" },
  },
};
```
在 `main.tsx`：`<ConfigProvider theme={antdTheme} locale={zhCN}>...</ConfigProvider>`。

### 13.4 CSS 变量（非 antd 区域复用）`theme/tokens.ts` → 注入 `:root`
```css
:root{
  --brand-1:#e8f6ee; --brand-2:#c3e9d4; --brand-6:#009347;
  --brand-9:#00523d; --brand-10:#003b2b;
  --bg:#f4f8f6; --text:#1f2d28; --text-2:#5b6b64; --border:#e3ebe7;
}
```
- 用户气泡：底 `--brand-6` 白字；AI 气泡：底 `#ffffff` 边框 `--border`；选中会话：底 `--brand-1` 左边框 `--brand-6`。

## 14. Vite 配置
```ts
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": "http://localhost:3000" } },
  build: { outDir: "dist" },
});
```

---

## 14b. CORS（前后端分离域名）
前后端不同域（如 `app.example.com` ↔ `api.example.com`），浏览器会做跨域校验。后端启用 `cors` 中间件：
```ts
import cors from "cors";
app.use(cors({
  origin: config.corsOrigins,      // 白名单数组，从 .env 读，不要用 "*"
  methods: ["GET","POST","PATCH","DELETE","OPTIONS"],
  allowedHeaders: ["Content-Type","Authorization","X-Trace-Id"],
  exposedHeaders: ["X-Trace-Id"],
  credentials: false,              // 用 Bearer 头(localStorage)，不用 Cookie，故 false
  maxAge: 86400,                   // 预检结果缓存 1 天，减少 OPTIONS
}));
```
- `.env`：`CORS_ORIGINS=https://app.example.com,http://localhost:5173`
- **SSE 跨域**：fetch 流式同样受 CORS 约束，确保流式路由也命中 cors 中间件。
- 因鉴权走 `Authorization` 头而非 Cookie，**天然规避大部分 CSRF**；务必不要改用 Cookie 鉴权又不加 CSRF token。

## 15. 安全（威胁建模 + 实现清单）
| 威胁 | 对策（实现点） |
|---|---|
| 暴力破解 | 登录限流锁定(§4)；错误不区分 |
| 越权访问 | requireRole + 服务层 user_id 过滤 + 404 不暴露 |
| 烧钱刷量 | 配额引擎(§6)+限流+Agent步数上限+中断计费 |
| token 泄露 | 短有效期+HTTPS；localStorage 仅混淆(§13 警示) |
| 管理误/恶意操作 | 二次确认 + audit_logs + BR 约束 |
| XSS | Markdown 白名单渲染(rehype-sanitize)，绝不 dangerouslySetInnerHTML 裸用 |
| CORS(分域) | Origin 白名单(非*)、Bearer 头非 Cookie 规避 CSRF、预检缓存(§14b) |
| 注入 | 全参数化 SQL；zod 校验入参 |

> ⚠️ MD5/Base64 是**混淆非加密**：MD5 可碰撞、Base64 可一键还原。它们提升"翻看门槛"，**不替代** bcrypt + HTTPS + 服务端校验。

## 16. 可观测性
- 后端结构化日志 + traceId；前端在请求头回传 `X-Trace-Id` 便于端到端排查。
- 管理写操作 → audit_logs。
- 关键指标：登录成功率、流式首字节时延、各模型 token、配额拦截次数。

## 17. 测试策略
| 层 | 重点用例 |
|---|---|
| 单元(后端) | 配额原子扣减、重发截断、JWT 校验、模型校验、密码链路 |
| 集成(后端) | 越权(改 URL 取他人会话=404)、最后超管不可降级、禁用模型发消息=400 |
| 单元(前端) | tokenStore 编解码、流式分帧解析、守卫跳转 |
| E2E | 登录→对话→重发→切模型→超配额拦截；超管建号→新号登录 |
| 安全 | 暴力登录锁定、admin 接口越权 403 |
> LLM 在测试中打桩(mock)，避免计费与不确定性。

## 18. 部署与回滚（前后端分离域名）
- **前端域**（如 `app.example.com`）：`vite build` → 静态托管（Nginx/CDN/对象存储），`try_files $uri /index.html`(SPA 回退)。前端 `.env` 配 `VITE_API_BASE=https://api.example.com`，axios `baseURL` 用它。
- **后端域**（如 `api.example.com`）：Express 经 Nginx 反代，`proxy_buffering off`(SSE)；开启 CORS 白名单(§14b)。
- 开发期仍可用 Vite proxy（`/api`→localhost:3000）免 CORS；生产分域则前端直连后端域 + CORS。
- 迁移顺序：`001_init` → `002_auth` → `seed`。**回滚**：保留 `down` 脚本或库快照；前端回滚=切回上个 dist。
- 上线 checklist：改 `JWT_SECRET`、关 seed 弱密码、全程 HTTPS、`ENFORCE_QUOTA=true`、`CORS_ORIGINS` 仅含前端正式域。

## 19. 性能
- 列表分页 + `idx_conv_user(user_id, updated_at DESC)` 覆盖排序。
- 启用模型集合 Redis 缓存，避免每条消息查库。
- 避免 N+1：会话详情一次取消息（已有索引 `idx_messages_conv`）。

## 20. 决策已确认（2026-06-13）
1. ✅ 额度：**三层时间窗**（每月充值 + 每周上限 + 每5小时上限），见 §6 重写。
2. ✅ token 吊销：靠短有效期，黑名单二期（保持 ADR-1）。
3. ✅ Markdown：**完整 GFM + 代码高亮 + 复制按钮**，安全转义，见 §12.6。
4. ✅ 前后端**分离域名**：启用 CORS 白名单，见 §15.1 / §18。
