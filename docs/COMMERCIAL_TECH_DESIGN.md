# 技术设计 · AI Agent 商业化（SaaS v2.0）

| 项 | 值 |
|---|---|
| 文档版本 | v1.0 |
| 状态 | Draft |
| 最后更新 | 2026-06-13 |
| 配套 | `COMMERCIAL_PRD.md` |

覆盖四大工作流：**[A] 生产部署+精确计费 · [B] 账户多租户(B2C) · [C] 内容审核+密钥加密 · [D] RAG**。
风格：资深深度（ADR/时序图/数据模型/威胁建模/迁移/分期）+ 小白可读。

---

## 0. 目标架构总览

```
                         ┌─────────── CDN / 静态前端(web) ───────────┐
   用户 ──HTTPS──>  WAF ─┤                                            │
                         └──> API 网关(Nginx) ──> 应用集群(Node, 多实例) ┘
                                                      │
   ┌──────────────────────────────────────────────────────────────────────┐
   │  应用内：鉴权 → 账户/套餐门控 → 限额 → 内容审核(前) → LLM → 审核(后) → 计费 │
   └──────────────────────────────────────────────────────────────────────┘
        │            │            │            │             │           │
   PostgreSQL     Redis       向量库         KMS         内容审核API   多家LLM
   (业务/账单)   (缓存/限流/  (RAG嵌入)    (密钥加密)   (合规)       (DeepSeek
                  会话队列)                                          /GLM/Kimi/海外)
        │
   对象存储(OSS/S3：上传文档原件) · 监控(Prometheus/Grafana) · 错误(Sentry) · 日志聚合
```

关键变化 vs 现状：应用从 `tsx` 单进程 → **容器化多实例**；新增 **向量库 / KMS / 对象存储 / 审核 / 支付 / 监控**。

---

## 1. 架构决策记录（ADR）

**ADR-C1 多租户隔离策略：共享库 + 行级 account_id vs 每租户独立库**
- B2C 海量小租户 → 共享数据库 + 所有表带 `account_id` + 强制过滤。后果：成本低、易运维；**代价**：隔离靠应用层纪律 → 用统一的"带租户查询"封装 + 测试兜底。（每租户独立库适合 B2B 大客户，本期不用。）

**ADR-C2 计费计量：自估 vs 上游真实 usage**
- 决策：一律用上游返回 usage，流式开 `stream_options.include_usage`。后果：账目准；**代价**：少数不支持的供应商需 tokenizer 兜底估算并标注。

**ADR-C3 密钥保护：明文 vs 信封加密(KMS)**
- 决策：信封加密——KMS 管主密钥(CMK)，每条密钥用数据密钥(DEK)加密后存库。后果：库被脱也拿不到明文；**代价**：调用时多一次解密(可缓存 DEK)。

**ADR-C4 内容审核失败策略：fail-open vs fail-closed**
- 决策：**fail-closed**（审核服务不可用 → 拒绝放行）。后果：合规安全；**代价**：审核可用性影响业务 → 多活+超时降级到"排队/拒绝"而非"放行"。

**ADR-C5 RAG 向量库选型：pgvector vs 专用向量库**
- 决策：**pgvector**（复用现有 PostgreSQL，少一个组件，B2C 规模够用）。后果：运维简单、与业务数据同库事务；**代价**：超大规模再迁 Milvus/Qdrant（预留抽象层）。

**ADR-C6 支付：自建 vs 聚合**
- 决策：直连微信/支付宝 + Stripe（海外）。订单状态机 + 幂等回调 + 对账。后果：可控；**代价**：三套回调要分别处理 → 统一 PaymentProvider 抽象。

**ADR-C7 部署：裸机 vs 容器编排**
- 决策：容器化 + （初期 docker-compose/单机多容器，规模上来转 K8s）。后果：可复现、可水平扩；JWT 无状态 + Redis 共享态 → 多实例无粘性。

---

## 2. 数据模型（迁移 004+）

### 2.1 账户与订阅 [B][A]
```sql
-- 账户：B2C 下与 user 1:1，但独立出来便于挂订阅/余额/未来扩团队
CREATE TABLE accounts (
  id           BIGSERIAL PRIMARY KEY,
  owner_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id      BIGINT REFERENCES plans(id),
  plan_expires_at TIMESTAMPTZ,            -- 订阅到期
  balance_cents BIGINT NOT NULL DEFAULT 0, -- 超量余额(分)
  region       TEXT NOT NULL DEFAULT 'cn', -- cn|intl 地域路由/合规
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 套餐（后台可配）
CREATE TABLE plans (
  id            BIGSERIAL PRIMARY KEY,
  code          TEXT UNIQUE NOT NULL,      -- free|standard|pro
  name          TEXT NOT NULL,
  price_cents   BIGINT NOT NULL DEFAULT 0,
  period        TEXT NOT NULL DEFAULT 'month',
  quota_tokens  BIGINT NOT NULL DEFAULT 0, -- 周期含额度
  overage_price NUMERIC(12,8) DEFAULT 0,   -- 超量单价(元/token)
  features      JSONB NOT NULL DEFAULT '{}',-- 模型白名单/知识库上限/并发等门控
  enabled       BOOLEAN NOT NULL DEFAULT true
);

-- 订单
CREATE TABLE orders (
  id           BIGSERIAL PRIMARY KEY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id),
  plan_id      BIGINT REFERENCES plans(id),
  amount_cents BIGINT NOT NULL,
  provider     TEXT NOT NULL,             -- wechat|alipay|stripe
  provider_txn TEXT,                      -- 三方流水号(幂等键)
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','refunded','failed')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(provider, provider_txn)          -- 回调幂等
);
```
- **历史数据迁移**：为每个现有 user 建一个 account；conversations/usage_logs/knowledge_bases 加 `account_id` 并回填。

### 2.2 RAG [D]（pgvector）
```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE knowledge_bases (
  id          BIGSERIAL PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE documents (
  id          BIGSERIAL PRIMARY KEY,
  kb_id       BIGINT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  account_id  BIGINT NOT NULL,            -- 冗余，便于行级隔离
  filename    TEXT, object_key TEXT,      -- 原件存对象存储
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','ready','failed')),
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE chunks (
  id          BIGSERIAL PRIMARY KEY,
  document_id BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  account_id  BIGINT NOT NULL,
  content     TEXT NOT NULL,
  embedding   vector(1024),               -- 维度随嵌入模型定
  meta        JSONB
);
CREATE INDEX ON chunks USING ivfflat (embedding vector_cosine_ops);  -- 近邻检索
CREATE INDEX idx_chunks_acct ON chunks(account_id);
```

### 2.3 审核与密钥 [C]
```sql
-- 审核记录(可追溯, 合规)
CREATE TABLE moderation_logs (
  id          BIGSERIAL PRIMARY KEY,
  account_id  BIGINT, conversation_id BIGINT,
  phase       TEXT,           -- input|output
  verdict     TEXT,           -- pass|block
  categories  JSONB, snippet TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- models.api_key 改为存密文(信封加密)：新增列, 迁移后弃用明文列
ALTER TABLE models ADD COLUMN api_key_enc BYTEA;     -- DEK 加密后的密钥
ALTER TABLE models ADD COLUMN api_key_dek BYTEA;     -- 被 CMK 加密的 DEK
```

### 2.4 多租户隔离纪律
- 所有业务表带 `account_id`；统一封装 `scoped(accountId)` 查询助手，禁止裸 SQL 漏过滤。
- 关键查询加测试：越权取他人资源必须 404（CI 用例）。

---

## 3. [A] 精确计费引擎

### 3.1 精确计量
- 非流式：用 `resp.usage`（已有）。
- 流式：请求加 `stream_options:{include_usage:true}`，末个 chunk 带 usage → 改 `chatStream` 透出 usage（替换现有"按字数估算"）。
- 不支持 usage 的供应商：用本地 tokenizer 估算并在账单标注"估算"。

### 3.2 计费流程（时序）
```
对话请求
 → 门控(套餐允许该模型?) → 额度/余额预检(够吗?)
 → [审核入] → LLM(拿真实 usage) → [审核出]
 → 计费: 写 usage_logs(真实token) + 扣账户额度/余额(原子) + 三层窗口入账
 → 不足且未开超量 → 停止; 开了超量 → 扣 balance
```
- 账户额度/余额扣减用**原子条件更新**（见现有 quota §3.3 思路），并发安全。
- 每日**对账任务**：sum(usage_logs) 与上游账单/扣减核对，纠偏。

### 3.3 支付（PaymentProvider 抽象）
```
interface PaymentProvider { createOrder(); verifyCallback(req); }   // wechat/alipay/stripe 各实现
下单: 建 orders(pending) → 调三方 → 返回支付参数
回调: verify 签名 → 幂等(UNIQUE provider+txn) → orders=paid → 开通套餐/加余额 → 审计
对账: 定时拉三方账单比对 orders, 补偿漏单
```

### 3.4 生产部署
- 应用打**生产镜像**（多阶段构建，`npm run build` 产物，node 运行非 tsx）。
- 多实例无状态（JWT + 共享 Redis）；Nginx 负载均衡；SSE 长连接注意 `proxy_buffering off` 与超时。
- CI/CD：lint+typecheck+test+build→镜像→部署；DB 迁移在发布前置步骤。
- 备份：PostgreSQL 每日全量+WAL；对象存储版本化；演练恢复。

---

## 4. [B] 账户多租户（B2C）

### 4.1 请求上下文
- 鉴权后由 `uid` 解析出 `accountId` 挂到 `req`（中间件），后续一切按 `accountId` 隔离。
- 套餐门控中间件：从 `account.plan.features` 读权限，校验模型/知识库/并发；不满足 → 402/403 + 升级引导。

### 4.2 额度与套餐联动
- 现有"手动三层配额" → 改为**套餐驱动**：周期额度来自 `plan.quota_tokens`，按订阅周期重置；5h/周窗口作为防滥用上限保留。
- 免费档：小额度、基础模型、有限知识库。

### 4.3 兼容迁移
- 现有 users 全部建对应 account（默认免费档）；现有会话/用量回填 account_id；超管账号不受套餐限制。

---

## 5. [C] 内容审核 + 密钥加密 + 合规

### 5.1 内容审核（fail-closed）
```
输入: 用户消息 → 审核API → block? 拒绝+提示 : 继续
输出: 流式分段缓冲(如每N字/每句) → 审核 → pass 段才下发; 命中 → 中断+替换合规提示
审核服务超时/不可用 → 按 ADR-C4 拒绝(不放行未审内容); 全程写 moderation_logs
```
- 国内：接入合规内容审核服务（阿里云/腾讯云内容安全等）。海外：可换当地方案或放宽（按 account.region 路由）。
- 性能：输入审核同步；输出审核分段流式审，平衡体验与合规。

### 5.2 密钥信封加密
```
启动: 从 KMS 取/缓存 CMK 引用
存密钥: 生成随机 DEK → DEK 加密明文密钥 → CMK 加密 DEK → 存 api_key_enc + api_key_dek
用密钥: CMK 解 DEK(可短期缓存) → DEK 解明文 → 仅内存使用, 不落日志
```
- 国产化可用：云厂商 KMS；自建可用主密钥放环境/密管，DEK 信封加密。
- 顺带：用户敏感字段、token 等同等对待；日志脱敏中间件。

### 5.3 合规基线（非代码，流程）
- 国内：生成式 AI 服务备案 + 算法备案；ICP 备案；显著标识"AI 生成"；未成年人保护；留存与配合监管。
- 海外：GDPR——数据导出/删除 API、Cookie 同意、隐私政策、数据驻留(按 region 分库/分区)。

### 5.4 鉴权加固
- 短 access token + refresh token；登出/改密/风控可吊销（Redis 黑名单）。
- 弃用 MD5：前端仍可预哈希但用 SHA-256；后端 bcrypt/argon2。HttpOnly Cookie 可选(需配 CSRF)。

---

## 6. [D] RAG 知识库

### 6.1 入库流水线
```
上传 → 存对象存储(原件) → documents(pending)
异步worker: 解析(PDF/Word/MD) → 切分(按语义/长度+重叠) → 批量嵌入(embedding模型)
         → 写 chunks(content+embedding) → documents=ready (失败=failed+error)
```
- 嵌入模型：可用 DeepSeek/智谱/BGE 等（同样走多供应商+密钥加密）。嵌入 token 计费(F-D4)。

### 6.2 检索增强问答（时序）
```
提问(挂某 kb) → 嵌入问题 → pgvector 近邻检索 top-k(限 account_id+kb_id)
 → 拼"上下文+引用"到 system/prompt → LLM → 回答带出处
 → 检索为空/低分 → 提示"未在知识库中找到", 不臆造(BR-RAG1)
```
- 隔离：检索 SQL 强制 `account_id = 当前账户`，杜绝跨租户检索。
- 引用：返回命中片段的 document/chunk 元信息，前端展示来源。

---

## 7. 安全（威胁建模增量）
| 资产 | 威胁 | 对策 |
|---|---|---|
| 供应商密钥 | 拖库泄露 | 信封加密(KMS)，明文不落库/日志 |
| 租户数据 | 越权串号 | account_id 强隔离+统一封装+CI 越权测试 |
| 支付 | 伪造回调/重放 | 验签+幂等(UNIQUE)+对账 |
| 内容 | 违规生成 | 输入输出审核 fail-closed+留痕 |
| 账号 | 撞库/盗号 | 强哈希+限流锁定+刷新令牌吊销+异常登录提醒 |
| 文档 | 恶意文件/越权读 | 类型/大小校验+对象存储私有+签名URL+account 隔离 |
| 成本 | 刷量薅免费额度 | 注册校验+免费档限流+风控 |

---

## 8. 可观测性与运维
- 监控：Prometheus 指标(QPS/时延/错误率/各模型 token/审核命中/支付成功率) + Grafana。
- 错误追踪：Sentry（前后端）。日志聚合 + traceId 贯穿。
- 告警：可用性、支付失败率、审核服务不可用、额度异常、对账差异。
- 备份/灾备：DB 每日备份+演练；对象存储版本化；多可用区(规模上来)。

---

## 9. 测试策略（补齐零测试现状）
| 层 | 重点 |
|---|---|
| 单元 | 计费扣减原子性、套餐门控、信封加解密、切分、审核降级(fail-closed) |
| 集成 | 越权隔离(404)、支付回调幂等、订阅生效、RAG 检索仅命中本账户 |
| E2E | 注册→订阅→支付→对话(含审核)→超量→知识库问答 |
| 安全 | 越权扫描、密钥不泄露断言、限流、依赖漏洞扫描 |
| 压测 | 流式并发、检索 QPS、审核吞吐 |
- LLM/支付/审核在测试中打桩。CI 设质量门禁。

---

## 10. 迁移与上线顺序（对应 PRD 分期）
```
P0[C]: 迁移004(审核表/密钥列) → 接审核(fail-closed) → 密钥信封加密迁移(明文→密文) → 鉴权加固
P1[A]: 精确计量(include_usage) → accounts/plans/orders 表 → 套餐门控 → 额度套餐化
P2[A][B]: 开放注册 → 支付三方接入 → 账单
P3[A]: 生产镜像+CI/CD+监控告警+备份+WAF/HTTPS
P4[D]: pgvector → 入库流水线 → 检索问答 → 计费
P5: 营收看板 + 海外GDPR + 风控
```
- 每步：先迁移(可回滚) → 灰度 → 验收清单 → 全量。密钥迁移需"双读"过渡(先读密文回退明文)再清明文列。

---

## 11. 风险与回滚
| 风险 | 缓解/回滚 |
|---|---|
| 密钥迁移出错致调用失败 | 双读过渡+保留明文列直到验证，回滚即切回明文读 |
| 审核 fail-closed 误杀 | 阈值可调+白名单+人工复核入口 |
| 计费切精确后与历史不一致 | 切换日为界，历史按旧值，新数据精确 |
| 多租户回填 account_id 错配 | 迁移脚本幂等+核对计数+灰度 |
| 支付环境联调复杂 | 先沙箱+对账兜底+人工补单入口 |
