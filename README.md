# AI Agent · 多用户 AI 对话 SaaS

一个**可商用雏形**的 AI 对话平台：多用户、可注册付费、分套餐限额、内容合规、密钥加密、多模型供应商、带知识库（RAG）。
后端 TypeScript + Express，前端 React + antd，数据 PostgreSQL(pgvector) + Redis，LLM 走 DeepSeek/GLM/Kimi 等 OpenAI 兼容接口。

> 59 项自动化回归测试护航（`npm run test:system`），另有鉴权吊销/并发竞态/安全探针专项测试，支持容器化一键部署。

---

## 功能预览

从终端用户的对话体验，到超级管理员的运营闭环，一套界面跑通「用 → 管 → 算钱」全链路。

| 对话主界面 | 订阅 / 套餐 |
| :-: | :-: |
| ![对话主界面](docs/screenshots/chat.png) | ![订阅与套餐](docs/screenshots/subscription.png) |
| 流式对话、模型切换、Agent / 知识库挂载 | 三档套餐、月额度、钱包余额、超量计费、订单记录 |

| 管理后台 · 用户管理 | 管理后台 · 模型管理 |
| :-: | :-: |
| ![用户管理](docs/screenshots/admin-users.png) | ![模型管理](docs/screenshots/admin-models.png) |
| 增删改、重置密码、改套餐、充值、启禁用 | 多供应商接入、密钥加密存储、定价、启禁用 |

| 管理后台 · 用量看板 | 管理后台 · 营收看板 |
| :-: | :-: |
| ![用量看板](docs/screenshots/admin-usage.png) | ![营收看板](docs/screenshots/admin-revenue.png) |
| 按天 / 用户 / 模型统计 token 与估算费用 | 订阅收入 / Token 成本 / 毛利 / 付费数 / 套餐分布 |

---

## 目录
- [功能预览](#功能预览)
- [功能总览](#功能总览)
- [架构](#架构)
- [技术栈](#技术栈)
- [仓库结构](#仓库结构)
- [快速开始（开发）](#快速开始开发)
- [配置项（环境变量）](#配置项环境变量)
- [接口总览](#接口总览)
- [测试](#测试)
- [生产部署](#生产部署)
- [文档索引](#文档索引)
- [商业化进度](#商业化进度)
- [安全与合规](#安全与合规)

---

## 功能总览

**游客（未登录）**
- **免费试用对话**：无需注册，按 IP 每日限次；用完引导注册（消息不落库）

**终端用户**
- **手机号自助注册** / 登录（用户名或手机号均可登录；密码前端 MD5、后端 bcrypt；JWT + token 本地混淆存储）
- **登出 / 全部登出**：JWT 可吊销（封号/改密/改角色即时失效，单设备或全部设备登出，见 `docs/AUTH_REVOCATION.md`）
- **API Key**：自助创建/吊销，用 `Bearer sk-...` 程序化调用对话/Agent（按账户计费限额）
- 多轮对话、**流式输出**、停止生成
- **重新发送 / 编辑重发 / 重新生成 / 复制**、Markdown + 代码高亮渲染
- **切换模型**（多供应商：DeepSeek / GLM / Kimi …，按套餐门控）
- **Agent 工具调用**（时间 / 计算器 / 天气 mock，可扩展）
- **知识库（RAG）**：建库、上传文档、基于检索的引用问答
- **订阅购买**：套餐展示、下单、支付（沙箱）、订单记录、我的额度
- **钱包充值 + 超量计费**：月额度用尽后，可付费套餐按超量单价（带毛利）从钱包余额继续使用，原子扣费 + 真实用量对账退差；免费版硬封顶防滥用
- **GDPR**：导出我的全部数据、注销账号
- 三层额度（每 5 小时 / 每周 / 每月）实时显示

**超级管理员**
- 用户管理（增删改、重置密码、改套餐、充值、启禁用）
- 模型管理（多供应商，地址 + 密钥**加密存储**、定价、启禁用）
- 用量看板（按天 / 用户 / 模型，token 与估算费用）
- **营收看板**（订阅收入 / 成本 / 毛利 / 付费数 / 套餐分布）
- 审计日志（管理写操作留痕）

**平台能力（合规 / 工程）**
- **内容审核**（输入 + 输出流式分段审核，fail-closed，可插拔云审核）
- **密钥信封加密**（AES-256-GCM + CMK/DEK，明文不落库/日志）
- **精确计量**（以上游真实 token 计费，流式开 `include_usage`，误差 0）
- **风控**（注册按 IP 每日限流）
- 数据隔离（所有资源按账户隔离，越权返回 404）
- 可观测（`/metrics` Prometheus、结构化日志、traceId）
- 限流、统一错误处理、优雅关闭

---

## 架构

```
浏览器(React SPA) ──HTTP/SSE + JWT──> Nginx ──> Express(多实例)
                                                   │ 鉴权→套餐门控→限额→审核(前)→LLM→审核(后)→计费
                                   ┌───────────────┼───────────────┬──────────────┐
                              PostgreSQL        Redis           DeepSeek/GLM/Kimi  (KMS:信封加密)
                              (pgvector)     缓存/限流/额度        多供应商LLM
                              业务/账单/向量
```

分层：**Route(收发) → Service(业务/编排) → Repository(数据)**，外部依赖在 `infra/`。详见 `docs/TECH_DESIGN.md`、`docs/COMMERCIAL_TECH_DESIGN.md`。

---

## 技术栈

| 层 | 技术 |
|---|---|
| 后端 | TypeScript, Express, zod, pino, jsonwebtoken, bcryptjs, prom-client |
| 数据 | PostgreSQL 16 + pgvector, Redis 7 |
| LLM | openai SDK（连 DeepSeek/GLM/Kimi 等 OpenAI 兼容接口） |
| 前端 | React 18, TypeScript, Vite, antd 5, axios, zustand, react-router, react-markdown |
| 构建/运维 | esbuild（生产打包）、Docker、docker-compose、GitHub Actions、Nginx |

---

## 仓库结构

```
ai-agent/
├── src/                      后端
│   ├── index.ts app.ts config.ts logger.ts errors.ts metrics.ts
│   ├── infra/                db / redis / llm(多供应商)
│   ├── middleware/           鉴权 / 角色 / 限流 / 注册风控 / 校验 / traceId / 错误
│   ├── routes/               auth / conversations / chat / agent / extract /
│   │                         models / billing / rag / admin(users·models·usage)
│   ├── services/             业务：auth account quota model chat agent
│   │                         extract billing payment moderation rag gdpr
│   ├── repositories/         数据访问（仅 SQL）
│   ├── tools/                Agent 工具
│   └── utils/                hash(bcrypt+md5) / crypto(信封加密)
├── web/                      前端（独立工程，前后端分离）
│   └── src/                  api / store / router / layouts / pages / components / theme
├── migrations/               001~009 SQL + run.ts(执行器) + seed.ts(种子)
├── tests/                     system-test(回归) + weakness-probe(漏洞探针)
│                              + concurrency-test(竞态) + auth-revocation(吊销)
├── nginx/                    default.conf(dev) / prod.conf(生产)
├── scripts/backup.sh         数据库备份
├── Dockerfile  docker-entrypoint.sh  .dockerignore
├── docker-compose.yml        dev 依赖(pg/redis/nginx)
├── docker-compose.prod.yml   生产栈(本地 build)
├── docker-compose.deploy.yml 生产栈(拉 CI 镜像)
├── .github/workflows/ci.yml  CI(类型检查/构建/迁移 + 镜像构建推送)
└── docs/                     全部设计文档(见下方索引)
```

---

## 快速开始（开发）

前提：Node 20+、Docker。本项目自带依赖容器，端口 5433/6380/8080，**不会动你已有的其它 pg/redis**。

```bash
# 1. 起依赖（pgvector + redis + nginx）
docker-compose up -d

# 2. 后端
npm install
cp .env.example .env          # 填 DEEPSEEK_API_KEY（其余有默认值）
npm run migrate               # 建表(001~009)
npm run seed                  # 种子：超管 admin/admin12345 + 默认模型
npm run dev                   # tsx 热重载，http://localhost:3000

# 3. 前端（另开终端）
cd web && npm install && npm run dev    # http://localhost:5173
```

打开 **http://localhost:5173**，用 `admin / admin12345` 登录（务必尽快改密）。

> 嫌步骤多？用一键脚本（幂等，已在跑的自动跳过）：`sh start` 启动全部、`sh start serve` 只起后端、`sh start web` 只起前端、`sh start stop` 停止前后端。

冒烟自检：`curl http://localhost:3000/health` 期望 `status: ok`。

---

## 配置项（环境变量）

后端 `.env`（参考 `.env.example`）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 3000 | 服务端口 |
| `NODE_ENV` | development | 生产设 production（日志转 JSON） |
| `LOG_LEVEL` | info | pino 日志级别 |
| `DEEPSEEK_API_KEY` | — | **必填**，默认供应商密钥（模型未单独配 key 时回退此值） |
| `DEEPSEEK_BASE_URL` | https://api.deepseek.com | 默认供应商地址 |
| `DEEPSEEK_MODEL` | deepseek-chat | 默认模型 |
| `LLM_TIMEOUT_MS` | 60000 | LLM 调用超时 |
| `LLM_MAX_RETRIES` | 3 | 429/5xx 指数退避重试次数 |
| `DATABASE_URL` | — | PostgreSQL 连接串 |
| `REDIS_URL` | — | Redis 连接串 |
| `RATE_LIMIT_PER_MIN` | 120 | 每 IP 每分钟 API 限流 |
| `CONTEXT_MAX_MESSAGES` | 20 | 发给模型的历史最大条数 |
| `CONTEXT_CACHE_TTL` | 3600 | 上下文缓存秒数 |
| `AGENT_MAX_STEPS` | 5 | Agent 工具调用最大轮数 |
| `AGENT_MAX_TOKENS` | 20000 | 单轮 Agent 累计 token 上限（成本封顶，防打转烧爆） |
| `AGENT_MAX_TOOL_CALLS` | 5 | 每步并行工具调用数上限（防无界扇出） |
| `SERPER_API_KEY` | （空） | 联网搜索：填了走 Serper（稳）；空则回退 DuckDuckGo 抓取 |
| `JWT_SECRET` | dev-secret-change-me | **生产必改**，JWT 签名密钥 |
| `JWT_EXPIRES_IN` | 7d | token 有效期 |
| `SEED_ADMIN_USERNAME` | admin | 种子超管用户名 |
| `SEED_ADMIN_PASSWORD` | admin12345 | **生产必改**，种子超管密码 |
| `ENFORCE_QUOTA` | true | 是否强制套餐额度 |
| `CORS_ORIGINS` | （空） | 前后端分离时填前端域名(逗号分隔)；空=放开 |
| `MASTER_KEY` | dev-master-key-change-me | **生产必改**，密钥信封加密主密钥(CMK) |
| `MODERATION_ENABLED` | true | 内容审核总开关 |
| `MODERATION_PROVIDER` | local | 审核供应商（local 基线，可换 aliyun/tencent） |
| `MODERATION_REGION` | cn | 默认地域（账户体系后改用 account.region） |
| `REGISTER_LIMIT_PER_DAY` | 10 | 注册风控：每 IP 每日上限 |
| `GUEST_DAILY_LIMIT` | 5 | 游客试用：每 IP 每日免费对话次数 |

前端 `web/.env`：`VITE_API_BASE`（开发留空走 Vite proxy；生产填后端域名）。

---

## 接口总览

| 域 | 端点 |
|---|---|
| 认证 | `POST /api/v1/auth/login`(login=用户名或手机号) `POST /api/v1/auth/register`(phone) `GET /api/v1/auth/me` `POST /api/v1/auth/password` `POST /api/v1/auth/logout` `POST /api/v1/auth/logout-all` |
| 游客 | `GET /api/v1/guest/quota` `POST /api/v1/guest/chat/stream`（公开，无需登录） |
| GDPR | `GET /api/v1/auth/export` `POST /api/v1/auth/delete-account` |
| API Key | `GET/POST /api/v1/apikeys` `DELETE /api/v1/apikeys/:id` |
| 模型 | `GET /api/v1/models`（启用列表，供切换） |
| 会话 | `GET/POST /api/v1/conversations` `GET/DELETE /api/v1/conversations/:id` |
| 对话 | `POST /api/v1/conversations/:id/messages[/stream]` `POST .../messages/:mid/resend/stream` |
| Agent | `POST /api/v1/conversations/:id/agent` |
| 抽取 | `POST /api/v1/extract` |
| 计费 | `GET /api/v1/billing/{plans,subscription,orders}` `POST /api/v1/billing/orders` `POST /api/v1/billing/orders/:id/mock-pay` `POST /api/v1/billing/recharge`(钱包充值) `POST /api/v1/billing/auto-renew`(自动续费开关) |
| 知识库 | `GET/POST /api/v1/kb` `DELETE /api/v1/kb/:id` `GET/POST /api/v1/kb/:id/documents` |
| 后台 | `/api/v1/admin/{users,models,usage,revenue,plans,audit}` `POST /api/v1/admin/billing/{run-renewals,run-reminders}`（需超管） |
| 运维 | `GET /health` `GET /metrics`；定时任务 `npm run cron {renewals\|reminders\|all}`（生产 `cron:prod`，配 crontab/CronJob） |

> 对话/会话/Agent/抽取接口接受 **JWT 或 API Key**；其余接口仅 JWT。
> 前端分两块：**chat 应用**（`/`，游客可用）与**管理后台**（`/admin`，仅超管），同代码库不同布局。

> 字段级契约见 `docs/API_SPEC.md`；权限矩阵见 `docs/WEB_PRD.md`。

---

## 测试

```bash
npm run test:system     # 59 项端到端回归（需后端在跑 + 有效 DEEPSEEK_API_KEY）
node tests/auth-revocation.mjs   # 鉴权吊销(19 项)：登出/封号/改密/改角色即时失效
node tests/concurrency-test.mjs  # 并发/竞态：计费幂等 + 配额原子化(需 docker PG 访问)
node tests/stream-interrupt.mjs  # 流式中断仍按已消耗计费(防免费泄漏)
npx tsx tests/sse-abort.ts       # 客户端断开主动取消上游(止损，不再烧 token)
npx tsx tests/agent-guard.ts     # Agent 护栏：去重防打转 + 扇出上限
npx tsx tests/overage-billing.ts # 超量计费(12 项)：余额扣费 + 对账退差 + 充值闭环(需 docker PG/Redis)
npx tsx tests/renewal-notify.ts  # 自动续费 + 到期提醒(12 项)：免密续费/未签约失败/提醒去重(mock Provider)
node tests/weakness-probe.mjs    # 安全漏洞探针：越权/XFF/弱密钥/校验 等实打
```
回归覆盖：鉴权/注册、精确计量、流式、Agent、重发、模型加密、多供应商路由、内容审核、套餐门控、计费幂等、RAG、越权隔离、营收、GDPR、风控、后台管理。
可对任意环境跑：`BASE=http://localhost:8090 npm run test:system`（如对生产栈）。

类型检查：`npm run typecheck`（后端）、`cd web && npx tsc -b`（前端）。

---

## 生产部署

详见 **[`DEPLOY.md`](./DEPLOY.md)**。一句话：

```bash
# 本地构建生产栈
docker-compose -f docker-compose.prod.yml up -d --build
# 或用 CI 构建好的镜像
IMAGE=ghcr.io/<owner>/<repo>:latest docker-compose -f docker-compose.deploy.yml up -d
```
app 容器启动自动迁移+种子。对外入口 `http://<host>:8090`。

### 阿里云镜像：前后端分离打包推送

前后端各打**独立镜像**推到阿里云容器镜像服务（个人版）。一键脚本 `scripts/build-push-aliyun.sh`：

```bash
# 1) 首次配置登录凭据（已登录过会自动跳过）
export ALIYUN_CR_USER="阿里云账号/RAM子账号"
export ALIYUN_CR_PASSWORD="容器镜像服务访问凭证密码"

# 2) 一键打两个镜像（默认 tag：api1.0 / web1.0）
./scripts/build-push-aliyun.sh                # 前后端都打
./scripts/build-push-aliyun.sh --only api     # 只打后端
./scripts/build-push-aliyun.sh api1.1 web1.1  # 自定义 tag
```

产物：

| 镜像 | 地址 | 说明 |
|---|---|---|
| 后端 | `…/qzcloud-lsj/aichat:api1.0` | Node 服务，`EXPOSE 3000` |
| 前端 | `…/qzcloud-lsj/aichat:web1.0` | nginx 托管 SPA + 同域反代 `/api/v1` |

> **架构**：脚本默认交叉构建 `linux/amd64`（Mac arm64 → 服务器 amd64 必须如此，否则起不来）。服务器是 ARM 机型则加 `--platform linux/arm64`。

**两个"本地能跑、Docker 必挂"的坑（已修，记此备忘）：**
1. `Dockerfile` 须 `COPY scripts ./scripts` —— esbuild 要打包 `scripts/cron.ts`，漏拷则容器内找不到入口报错。
2. `web/package.json` 须显式声明 `@types/node` —— `vite.config.ts` 用了 `node:path`/`__dirname`，干净环境 `tsc` 缺类型声明会失败。

### 前端同域反代（无需 CORS）

前端 axios 默认走相对路径 `/api/v1`（`VITE_API_BASE` 为空时），由**前端镜像自带的 nginx**（`web/nginx.conf`）反代到后端容器，浏览器视角同域：

- 保留 `/api/v1` 前缀转发（后端路由就挂在 `/api/v1` 下，**不做 rewrite**）。
- 关闭 buffering + 长超时，适配 `agent/stream` 的 **SSE 流式**接口。
- 后端默认指向 docker 网络里的服务名 `aichat-api:3000`，按你的 compose service 名对齐即可。

> 若前端要直连后端独立域名（跨域走 CORS），构建时传 `--build-arg VITE_API_BASE=https://api.你的域名` 重打前端镜像即可，此时不依赖上面的 nginx 反代。

> **接口已版本化**：所有业务路由统一挂在 `/api/v1` 前缀下（前端默认值、后端挂载、nginx location 三处一致），便于日后并存 `/api/v2`。

---

## 文档索引（`docs/`）

| 文档 | 内容 |
|---|---|
| `PRD.md` / `TECH_DESIGN.md` | 底层 AI 服务（对话/流式/Agent）需求与设计 |
| `SKILLS.md` | Agent 技能体系与成本护栏构想 |
| `API_SPEC.md` | 接口字段级契约 |
| `WEB_PRD.md` / `WEB_TECH_DESIGN.md` | Web 控制台（鉴权/RBAC/多租户/前端）需求与设计 |
| `COMMERCIAL_PRD.md` / `COMMERCIAL_TECH_DESIGN.md` | 商业化（计费/合规/RAG/部署）需求与设计 |
| `AUTH_REVOCATION.md` | 鉴权吊销设计（token 版本号 + jti 撤销名单） |
| `METERING.md` | 计量与配额设计（原子预扣对账 + 中断按已消耗计费） |
| `AGENT_GUARDRAILS.md` | Agent 成本/稳定护栏（去重防打转 + token 封顶 + 扇出上限） |
| `DEPLOY.md` | 部署与运维手册 |
| `V2_DESIGN.md` | **2.0 顶层设计**：Agent 能力深化 + 多模态，以「可计量动作(Credit)」为收入引擎 |

---

## 商业化进度

```
✅ P0 内容审核(fail-closed) + 密钥信封加密
✅ P1 精确计量 + 账户/套餐 + 模型门控
✅ P2 自助注册 + 支付/订阅(沙箱)
✅ P3 生产化(esbuild构建 / 容器 / 监控 / CI / 备份)
✅ P4 RAG 知识库(pgvector)
✅ P5 营收看板 + GDPR + 风控
✅ P6 超量计费(钱包余额按量扣费) + 自动续费/到期提醒(可插拔通知 Provider + cron)
🔌 待接入(需凭据)：真实支付商户号(含免密代扣签约) / 云短信邮件 / 云内容安全 / 真实嵌入模型
```

---

## 安全与合规

- **默认弱口令与开发密钥仅供本地**：生产务必改 `JWT_SECRET`、`MASTER_KEY`、`SEED_ADMIN_PASSWORD`、`DEEPSEEK_API_KEY`，并全程 HTTPS。
- **内容审核当前为本地关键词基线**，正式上线（尤其国内）必须接云内容安全，并完成生成式 AI / 算法备案。
- **RAG 嵌入当前为本地基线**，生产建议换真实嵌入模型（保持 1024 维并重建索引）。
- **支付为沙箱**，接真实渠道需商户号。
- 这些"待接入"项均已抽象成可插拔 Provider，接入不改业务代码。
