# AI Agent 2.0 设计文档

> **主题**：Agent 能力深化（A）+ 多模态体验（D），以「可计量动作（Credit）」为统一收入引擎。
> **第一优先级**：赚钱 / 新收入模型。一切能力，先回答「它怎么收费」。
> **设计原则**：复用 1.0 已验证的资产——`reserveQuota/settleQuota` 预扣对账、超量钱包扣费、信封加密、fail-closed 审核、Route→Service→Repository 分层、多供应商路由。**不重写引擎，只泛化与扩展。**

---

## 0. 一句话

把 1.0「按 token 计费的 ChatGPT」升级成「**按动作计费的 Agent 工作台**」：模型能真正联网、跑代码、读写文档、看图说话、出图、听说——而**每一份新能力都是一个有成本、有毛利、可计量的 SKU**，全部挂在现有的预扣/对账/钱包引擎上。

---

## 1. 背景与目标

### 1.1 1.0 现状（已具备）
- Agent 工具循环（`src/services/agent.service.ts`）：模型决策→执行→回灌→循环，带护栏（去重、扇出上限、步数/token 封顶）、真流式 + 流式审核。
- 工具注册表（`src/tools/index.ts`）：加工具 = 加一项，循环代码零改动。`web_search`/`fetch_url` 已真实联网，`get_weather` 仍 mock。
- 计量计费（`src/services/quota.service.ts`）：三层时间窗（5h/周/月）+ 原子预扣 `reserveQuota` + 真实用量对账 `settleQuota` + 月额度耗尽后 `reserveOverage` 从钱包按 `plan.overage_price` 扣费、多退少补。**全部以 token 为单位。**
- 钱包/超量/续费/营收看板/GDPR/RBAC/信封加密/内容审核。

### 1.2 2.0 命题
1.0 的天花板：**计费只认 token，工具执行免费**。但 2.0 要加的能力——代码执行算力、图片生成、语音、第三方 API、长任务后台算力——都有**真实边际成本**。这既是成本风险，也是**全新的定价维度**。

### 1.3 目标（按优先级）
1. **赚钱**：上线 ≥4 个新计费维度，ARPU 可量化提升；毛利可在营收看板核算。
2. **能力**：Agent 从「mock 工具演示」变成「能交付真实任务」；支持图文音多模态输入输出。
3. **可控**：成本不失控（沙箱资源封顶、动作预扣、异步任务额度护栏）；内容与代码执行合规。

---

## 2. 核心设计：从「按 token」到「按 Credit / 动作」统一计量 ★收入引擎★

这是整个 2.0 的地基。所有能力都插在这上面。

### 2.1 引入 Credit（积分 / 计费单元）
- 定义一个统一内部计费单元 **Credit**。`1 token = X Credit`（X 可配，便于把不同动作折算到同一标尺）。
- **动作（Action）= 任何有成本、需计量的事件**：一次 LLM 调用（按 token）、一次 web_search、一次代码执行（按秒/内存）、一张图（按分辨率/步数）、一段 TTS（按字符）、一次 STT（按音频时长）、一次 MCP 工具调用。
- 每个动作有「**成本价 cost** + **售价 price（含毛利）**」，售价以 Credit 计。售价从套餐配额扣，配额耗尽走超量从钱包扣——**完全复用现有 `reserve/settle/overage` 路径**。

### 2.2 计量泛化：`reserveQuota/settleQuota` → `reserveUnits/settleUnits`
现有签名按 token；2.0 把「token」抽象成「units（Credit）」：
- `reserveUnits(account, estUnits, {kind})`：发起前按估算 Credit 原子预扣（沿用三层窗 + 月度 PG + 超量钱包）。
- `settleUnits(reservation, actualUnits)`：真实用量对账，多退少补（沿用 `adjustBalance` 逻辑）。
- token 计费成为 `kind='llm'` 的一个特例；工具/图片/语音是 `kind='tool'|'image'|'voice'|'codeexec'…`。
- **迁移策略**：保留 `reserveQuota/settleQuota` 作为 `reserveUnits(kind='llm')` 的薄封装，老代码零改动。

### 2.3 动作账本（计费可追溯 + 营收看板可下钻）
新表 `action_invocations`（见 §7）记录每一次计费动作：account_id、conversation_id、kind、name、units_estimated、units_actual、cost_cents、price_cents、status。
- 营收看板（`src/routes/admin/billing.ts`）增加「按动作类型/工具」的收入与毛利下钻。
- 用户侧「我的用量」从「token 曲线」升级为「token + 各动作」明细。

### 2.4 工具的计费元数据（让加工具=加 SKU）
扩展 `Tool` 类型，给每个工具加计费描述，Agent 循环在 `execGuarded` 后据此预扣/对账：
```ts
interface ToolMeta {
  name: string;
  // 计费模型：固定价 | 按量（执行后回报 usage 再算）
  pricing: { mode: "fixed"; priceCredits: number }
         | { mode: "metered"; estimateCredits: number; settle: (usage) => number };
  planTiers: string[];   // 哪些套餐可用（门控，复用 assertModelAllowed 思路）
  costNote: string;      // 第三方成本来源，便于毛利核算
  async?: boolean;       // 是否可作为长任务后台执行
}
```
> 关键收益：**新增一个工具，自动获得「定价 + 套餐门控 + 毛利核算 + 营收下钻」**，无需碰计费代码。

---

## 3. 能力轨道 A：Agent 深化（每项标注计费 SKU）

| 能力 | 做什么 | 计费 SKU（赚钱点） | 成本来源 |
|---|---|---|---|
| **真工具生态** | web_search/fetch_url（已有）+ 股价/汇率/地图/邮件/日历等 | 每次调用固定 Credit；高价值工具仅高套餐可用 | 第三方 API |
| **代码解释器** | 沙箱里跑 Python/JS，做数据分析、画图、文件处理 | 按执行秒数 × 内存档位计 Credit（metered） | 自有/云沙箱算力 |
| **文件 / 文档读写** | 上传 → Agent 读 → 处理 → 产出可下载文件 | 存储按 GB·月；处理走代码解释器计费 | 对象存储 |
| **MCP 接入** | 接第三方 MCP server（GitHub、数据库、企业系统…） | 官方 MCP 免费引流；Premium MCP 连接器按调用/订阅 | 连接器维护 |
| **多步规划器** | 复杂任务先规划再执行（plan→act→reflect），提升成功率 | 规划本身按 token；**成功交付才是卖点**，支撑「任务定价」 | LLM token |
| **长任务 / 异步** | 把耗时任务丢后台队列跑，完成后通知 | **异步附加费 + 优先队列加价**（高套餐优先） | 后台算力/队列 |
| **Agent 记忆** | 跨会话长期记忆（向量 + 结构化画像），越用越懂你 | 记忆容量分档随套餐；超额按条/MB 计 | 向量存储 |

### 3.1 代码解释器（最硬的护城河 + 最清晰的计费）
- 架构：独立 **sandbox 服务**（容器/gVisor/Firecracker 隔离），无外网、CPU/内存/超时硬封顶、产物落对象存储。
- 计费：`metered`——执行结束按 `秒数 × 内存档` 折 Credit，走 `settleUnits` 对账。
- 安全：见 §8。这是 2.0 技术与合规风险最高、也最值钱的一块。

### 3.2 长任务 / 异步（解锁「任务定价」与「优先级加价」）
- 新增 **task 队列 + worker**（BullMQ on 现有 Redis，或独立进程）。
- 入口：Agent 判断任务 > 阈值 → 转异步 → 返回 task_id → 完成后 SSE/站内信/邮件通知。
- 计费：基础动作费 + **异步附加费**；高套餐进**优先队列**（差异化加价）。
- 护栏：异步任务也走预扣，且有「单任务 Credit 上限 + 用户并发任务数上限」。

---

## 4. 能力轨道 D：多模态体验（每项标注计费 SKU）

| 能力 | 做什么 | 计费 SKU | 成本来源 |
|---|---|---|---|
| **图像理解** | 传图 + 提问（看图说话、读图表/截图/文档照片） | 按图 + 按 token（vision 模型） | 多模态 LLM |
| **图像生成** | 文生图 / 图生图 | **每张按分辨率×步数计 Credit**（高毛利经典 SKU） | 出图模型 API |
| **语音输入 STT** | 语音转文字（对话/口述） | 按音频分钟计 Credit | ASR API |
| **语音输出 TTS** | 文字转语音（朗读/播客/无障碍） | 按字符计 Credit；**高级音色**仅高套餐 | TTS API |
| **PDF / 长文档对话** | 长文档解析 + 检索问答（接 1.0 RAG） | 解析按页 + 问答按 token；大库走存储费 | 解析/嵌入/存储 |
| **Artifacts 画布** | 右侧画布实时渲染代码/网页/图表/文档，可迭代 | 体验留存为主；底层渲染若用代码解释器则计费 | 前端为主 |

> 多模态既是体验，也是 SKU：**图像生成**和**TTS 高级音色**是转化率最高、定价最直观的两个付费点，建议优先。

---

## 5. 新收入模型汇总（按赚钱优先级排序）

1. **Credit 包 / 按量动作计费**（地基）：所有工具/图片/语音/代码执行统一计价，配额耗尽走钱包超量。→ **直接提升 ARPU，且每加一个能力自动变现。**
2. **图像生成 + TTS 高级音色**：转化最快的 C 端付费点。
3. **能力门控的套餐分层**：免费/Plus/Pro/Max 按「可用工具集 + 模型 + 模态 + 记忆容量 + 并发任务 + 队列优先级」分层（复用 `plan.features`）。
4. **异步任务 + 优先队列加价**：长任务附加费 + 高套餐优先。
5. **Agent-as-API**：把强化后的 Agent（含工具/多模态）通过现有 API Key 对外售卖，按动作计费 + 毛利。→ 复用 1.0 的 API Key + 计量，几乎零新增获客成本。
6. **Premium 工具 / MCP 连接器**：自营或第三方高价值连接器，订阅或按调用分成（为日后平台化埋点，2.0 先做自营）。
7. **存储 / 记忆增值**：文件、Artifacts、长期记忆超额按量。

---

## 6. 架构改动

```
                       ┌─────────────────────────────────────────────┐
浏览器(React+画布) ──>  │ Nginx ─> Express(API /api/v1)                │
  · 文本/图/语音 SSE    │   鉴权→套餐门控→[动作预扣]→执行→审核→[对账]   │
                       └───────┬───────────────┬───────────┬─────────┘
                               │               │           │
                   ┌───────────┴───┐   ┌───────┴────┐  ┌───┴──────────┐
                   │ LLM 路由(多供应商)│ 工具执行层  │  │ 计量引擎(泛化)│
                   │  文本/vision    │  ├ 代码沙箱   │  │ reserveUnits │
                   └───────────────┘   ├ 图像/语音  │  │ settleUnits  │
                                       ├ MCP client │  │ action 账本  │
                                       └ 异步队列    │  └──────────────┘
                   ┌──────────────────────────────────────────────────┐
                   │ PostgreSQL(+pgvector) · Redis(队列/额度) · 对象存储 │
                   └──────────────────────────────────────────────────┘
```

新增基础设施 / 服务：
- **sandbox 服务**：代码执行隔离环境（独立部署，资源硬限）。
- **对象存储**：文件 / 图片 / 语音 / Artifacts 产物（自建 MinIO 或云 OSS）。
- **异步任务队列**：BullMQ（复用现有 Redis）+ worker 进程。
- **MCP client**：在工具层接入 MCP 协议，把外部 MCP server 当工具暴露给 Agent。
- **记忆服务**：向量（pgvector，复用 RAG 基建）+ 结构化用户画像。
- **多模态 provider 适配**：在 `infra/llm` 旁加 `infra/image`、`infra/voice` 适配层，沿用密钥信封加密与多供应商路由思路。

---

## 7. 数据模型（新增表，迁移 012+）

```sql
-- 动作账本（计费可追溯 + 营收下钻）
action_invocations(
  id, account_id, conversation_id, task_id,
  kind,            -- llm | tool | codeexec | image | tts | stt | mcp | storage
  name,            -- 具体工具/模型名
  units_estimated, units_actual,       -- Credit
  cost_cents, price_cents, status,     -- 成本/售价/状态(用于毛利核算)
  created_at
)

-- 工具/能力目录（定价 + 门控 + 成本元数据；驱动 §2.4）
capability_catalog(
  name, kind, pricing_mode, price_credits, est_credits,
  plan_tiers TEXT[], cost_note, async BOOLEAN, enabled
)

-- 异步任务
agent_tasks(
  id, account_id, conversation_id, type, status,  -- queued|running|done|failed|canceled
  priority, input JSONB, result JSONB,
  credits_reserved, credits_actual, error, created_at, finished_at
)

-- 产物 / 文件
artifacts(
  id, account_id, conversation_id, kind,  -- file|image|audio|canvas
  storage_key, mime, bytes, meta JSONB, created_at
)

-- Agent 长期记忆
agent_memory(
  id, account_id, scope,   -- global|conversation
  content, embedding VECTOR(1024), kind, weight, created_at, last_used_at
)

-- MCP 连接器（2.0 自营，平台化预留）
mcp_connectors(
  id, account_id NULL, name, endpoint, auth_enc,  -- 信封加密
  tier, enabled, created_at
)
```
- `accounts` / `plans.features` 扩展：记忆容量、并发任务上限、队列优先级、可用能力集、Credit 兑换比。
- 钱包/超量沿用现有 `balance_cents` + `overage_price`（语义从「元/token」泛化为「元/Credit」）。

---

## 8. 安全与护栏（2.0 风险大头）

- **代码沙箱**：无出网（或白名单出网）、只读根文件系统、CPU/内存/超时/磁盘硬限、非 root、每次一次性容器、产物大小封顶。**fail-closed**：沙箱异常即终止并退还预扣。
- **成本失控防护**：异步/代码/图片均**先预扣 Credit**；单动作 Credit 上限 + 单任务上限 + 用户并发上限；钱包余额为零禁起付费动作。
- **Prompt 注入**（web_search/fetch_url/文件读入会把外部内容喂给模型）：工具结果加来源隔离标注、对工具输出做二次审核、敏感动作（发邮件/写文件/调 MCP 写操作）需显式确认或权限位。
- **内容安全**：图像生成/理解接入云图像内容安全；TTS/STT 文本经现有审核漏斗（`moderation`，fail-closed）。
- **合规（国内）**：生成式 AI / 算法备案；图片与音频生成留痕可追溯（`action_invocations` + `artifacts`）；递归解析/外联类能力评估资质要求。
- **隔离**：所有新资源（任务/产物/记忆/连接器）按 account 隔离，越权返回 404（沿用 1.0 口径）。

---

## 9. 分期里程碑（收入优先排序）

> 原则：**先把「计量地基」铺好，再每期上线能直接收钱的能力**，每期都可独立变现。

- **P0 · 计量地基（解锁一切变现）**
  - `reserveUnits/settleUnits` 泛化、`action_invocations` 账本、`capability_catalog`、工具计费元数据、营收看板按动作下钻。
  - 把现有 `web_search/fetch_url` 接入「按次计费 + 套餐门控」作为首批付费动作验证闭环。
- **P1 · 图像生成 + TTS（最快转化的 C 端付费点）**
  - 文生图 SKU（按分辨率×步数）、TTS 高级音色门控；前端出图/朗读交互；图像内容安全。
- **P2 · 代码解释器 + Artifacts 画布（护城河 + 体验）**
  - 沙箱服务、按秒计费、画布实时渲染、产物落对象存储。
- **P3 · 异步长任务 + 优先队列（任务定价 + 加价）**
  - 任务队列/worker、异步附加费、套餐优先级、完成通知。
- **P4 · 多模态输入(图/语音) + Agent 记忆 + MCP**
  - 图像理解、语音输入、长期记忆分档、自营 MCP 连接器；为日后平台化（让用户造 Bot）打底。

---

## 10. 单位经济示例（定价样例，占位待校准）

| 动作 | 成本（示例） | 售价（Credit） | 毛利 |
|---|---|---|---|
| web_search ×1 | ¥0.01 | 2 Credit（≈¥0.03） | ~3x |
| 文生图 1024² | ¥0.05 | 10 Credit（≈¥0.15） | ~3x |
| 代码执行 10s/512M | ¥0.02 | 5 Credit | ~2.5x |
| TTS 1000 字（高级音色） | ¥0.03 | 8 Credit | ~2.6x |
| 异步任务附加费 | — | +20% 基础动作费 | 纯增量 |

> Credit 兑换、各档套餐含赠 Credit、超量单价，在 `plans` 与 `capability_catalog` 中配置，可不发版调价。

---

## 11. 待决策项（需啊吉拍板）

1. **代码沙箱方案**：自建（Docker/gVisor/Firecracker）vs 云厂商沙箱（更省心、成本透明）？
2. **图像/语音 provider**：先接哪家（国内合规优先 vs 效果优先）？
3. **对象存储**：自建 MinIO vs 阿里云 OSS（与现有阿里云体系一致，倾向 OSS）？
4. **Credit 是否对用户显性**：显性「积分」体系（电商感、易促销）vs 隐性（仍以「token/额度」叙事，内部折算）？
5. **P1 先做图像生成还是 TTS**：哪个更贴近你的目标用户？

---

*本文档为 2.0 顶层设计。每期进入实现前，再出该期的 `docs/V2_Px_*.md` 细化（数据迁移、接口契约、前端交互、测试清单），与 1.0 文档体系一致。*
