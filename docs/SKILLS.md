# Skill 体系与成本护栏设计

> 版本：v1.0
> 配套：`docs/PRD.md`、`docs/TECH_DESIGN.md`
> 目的：把 Agent 从「会报时间、算算术的玩具」升级成「值得花 token 的专业助手」，
> 同时用成本护栏保证 **每一次调用都物有所值，绝不让用户觉得在烧钱**。

---

## 1. 为什么要 Skill（而不只是 Tool）

### 1.1 核心矛盾
- 用户每发一句话，都会消耗 token（=钱）。
- 如果 Agent 只会做无聊小事（报时/算术/假天气），用户会觉得 **"花了钱，没得到价值"**。
- 同时，工具越加越多，**把所有工具定义都塞进每次请求 → prompt 越来越长 → 越来越贵**，且模型在一堆工具里更容易选错。

> 这就是"浪费 token"的两个根源：**价值不足** + **携带冗余**。Skill 体系正是冲这两点设计的。

### 1.2 Tool vs Skill（关键区分）
| | Tool（工具） | Skill（技能） |
|---|---|---|
| 粒度 | 原子操作 | 面向场景的能力包 |
| 例子 | `run_sql`、`web_search` | "数据分析师"、"联网调研员" |
| 组成 | 一个函数 + schema | 一组 tools + 专用提示词 + 编排流程 + 准入条件 + 模型/成本偏好 |
| 类比 | 一把螺丝刀 | 一个有整套工具箱和作业规范的"专业工种" |

**一句话**：Tool 是能力的最小单元；**Skill 是"为了把某类专业任务做好"而打包的工具+方法+话术**。

---

## 2. Skill 接口定义

```ts
interface Skill {
  name: string;                 // 唯一标识，如 "data-analyst"
  title: string;                // 展示名："数据分析师"
  description: string;          // 这个技能能干什么（给路由器和模型看）
  whenToUse: string;            // 什么场景该用它（路由判断依据）
  tools: Tool[];               // 该技能专属的工具集合
  systemPrompt: string;         // 该技能的专业人设/作业规范
  modelTier: "cheap" | "strong";// 该技能默认用哪档模型（省钱关键）
  maxSteps?: number;            // 该技能的工具调用步数上限
  costHint?: string;            // 预估成本档位，用于护栏与展示
}
```

> 每个 Skill 自带 `modelTier` 与 `maxSteps`：简单技能用便宜模型、少步数，复杂技能才上强模型。**成本从设计层就分级。**

---

## 3. Skill 路由（省 token 的核心机制）⭐

**问题**：有 10 个 skill、几十个 tool，若每次都把全部 tool schema 发给模型，光"工具说明书"就吃掉大量 token。

**解法：两阶段路由 + 按需加载**

```
用户输入
   │
   ▼
[阶段1 · 路由] 用便宜模型/规则，仅判断："这句话该用哪个 Skill？"
   │  （只传 skill 的 name+description，体积极小，几乎不花钱）
   ▼
选中 Skill（如 data-analyst）
   │
   ▼
[阶段2 · 执行] 只加载该 Skill 的 tools + systemPrompt，按其 modelTier 调模型
   │  （prompt 里只带这一个技能的工具，短小精准）
   ▼
Agent 循环 → 结果
```

**省在哪：**
1. **不再全量携带工具 schema** —— 只带选中技能的几个工具，输入 token 直降。
2. **路由用便宜模型/规则** —— 判断意图很轻量，不动用强模型。
3. **工具更少 → 模型选得更准** —— 减少"选错工具→白跑一轮→再花一次钱"。

> 这是专业 Agent 框架（如 Claude 的 Skills、OpenAI 的 Assistants 工具集）共同的思路：**能力按需加载，而非一股脑全塞。**

---

## 4. 专业 Skill 目录

> v1 先做 ✅ 标注的 2–3 个"真有用"的，其余作为路线图。挑选标准：**对你（开发者）日常真有用 + 能体现 Agent 价值 + 学到不同能力**。

| Skill | 干什么 | 内含 Tools | modelTier | 阶段 |
|---|---|---|---|---|
| ✅ **data-analyst（数据分析师）** | 自然语言查数据库、出统计 | `run_sql`(只读)、`describe_schema` | strong | v1 |
| ✅ **web-researcher（联网调研员）** | 联网搜索 + 多源汇总 + 给出处 | `web_search`、`fetch_url` | strong | v1 |
| ✅ **coding-assistant（编程助手）** | 写/解释/重构代码、查文档 | `read_file`、`run_code`(沙箱)、`search_docs` | strong | v1 |
| **doc-qa（文档问答 / RAG-lite）** | 基于上传文档回答并溯源 | `search_docs`、`get_chunk` | strong | v2 |
| **scheduler（日程助手）** | 时间计算、提醒、日程安排 | `get_current_time`、`add_reminder` | cheap | v2 |
| **translator（翻译）** | 高质量多语翻译、术语一致 | （纯提示，无需工具） | cheap | v2 |
| **summarizer（摘要）** | 长文/会议纪要压缩 | （纯提示） | cheap | v2 |

> 注意：原来的 `calculator`/`get_current_time`/`get_weather` 不再是"门面"，而是降级为 **scheduler/通用技能里的小工具**。Agent 的对外卖点是上面这些**专业技能**。

### 4.1 三个 v1 技能的价值说明（回应"花得值"）
- **data-analyst**：把"会写 SQL"变成"用大白话问数据"，对不懂 SQL 的人是刚需 —— 明显物超所值。
- **web-researcher**：模型本身知识有截止日期，联网才能答时效问题，且给出处可信 —— 解决"模型瞎编"。
- **coding-assistant**：你是开发者，天天用，能直接提效 —— 价值看得见。

---

## 5. 成本护栏（让用户永远不觉得"烧钱"）

> 设计哲学：**默认省钱，花钱可见，超额可拦。**

### 5.1 七道护栏
| # | 护栏 | 怎么省 |
|---|---|---|
| 1 | **Skill 路由按需加载** | 只带选中技能的工具，输入 token 大降（§3） |
| 2 | **模型分级** | 路由/翻译/摘要等用便宜模型，仅复杂技能用强模型 |
| 3 | **DeepSeek 上下文缓存** | system 提示、工具定义等稳定内容靠前，命中缓存价更低 |
| 4 | **上下文截断/摘要** | 只带最近 N 条历史，超长做摘要，不让历史无限膨胀 |
| 5 | **结果缓存** | 相同问题(归一化后)命中缓存直接返回，**0 模型成本**（Redis，短 TTL） |
| 6 | **预算护栏** | 单请求 / 单会话 / 每日 token 预算上限，超额返回 402/429 并提示 |
| 7 | **步数 & 流式可中断** | Agent 步数上限；客户端断开即停生成，不空转烧 token |

### 5.2 预算护栏设计
```
配置：
  BUDGET_PER_REQUEST_TOKENS = 8000     # 单次请求硬上限
  BUDGET_PER_DAY_TOKENS     = 500000   # 每日上限(按 Redis 日计数)

执行：
  调模型前：预估本次 token，若会超单请求上限 → 先截断上下文；仍超 → 拒绝并提示
  调模型后：累加到 Redis 当日计数；超每日上限 → 后续请求 402 PAYMENT_REQUIRED 并提示
```

### 5.3 成本可见（消除"被偷偷扣钱"的不安）
- 每次响应可附带 `usage`：本次 token + **估算金额** + 是否命中缓存。
- `GET /api/usage` 按 **技能维度** 也能聚合：看清"哪个 skill 最费钱"，便于优化。
- 日志记录每个 skill 的平均成本，定期回看。

---

## 6. 数据库与配置增量

### 6.1 给 usage_logs 加 skill 维度
```sql
ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS skill TEXT;     -- 哪个技能产生的开销
ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS cached BOOLEAN DEFAULT false; -- 是否命中结果缓存
CREATE INDEX IF NOT EXISTS idx_usage_skill ON usage_logs(skill);
```

### 6.2 新增配置（`.env`）
```ini
# 模型分级
DEEPSEEK_MODEL_CHEAP=deepseek-chat
DEEPSEEK_MODEL_STRONG=deepseek-chat   # 现阶段同款；未来强模型替换这行即可
# 成本护栏
BUDGET_PER_REQUEST_TOKENS=8000
BUDGET_PER_DAY_TOKENS=500000
RESULT_CACHE_TTL=300
```

---

## 7. 目录增量
```
src/skills/
├── index.ts                # Skill 注册表 + 路由器
├── router.ts               # 阶段1：意图→选 skill（便宜模型/规则）
├── data-analyst.skill.ts
├── web-researcher.skill.ts
└── coding-assistant.skill.ts
```
- `agent.service.ts` 改造：先 `router.pick(input)` 选 skill → 用该 skill 的 tools/prompt/model 跑 Agent 循环。
- **加新技能 = 加一个 `*.skill.ts` + 注册**，循环与路由代码不动。

---

## 8. 路由器示意（`skills/router.ts`）
```ts
// 只把"技能名+描述+whenToUse"给便宜模型，让它返回该用哪个 skill
export async function pickSkill(userInput: string): Promise<Skill> {
  const catalog = listSkills().map(s => ({ name: s.name, whenToUse: s.whenToUse }));
  const resp = await chat({
    model: config.modelCheap,                 // 便宜模型做路由
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: `你是路由器。根据用户输入，从技能表里选最合适的一个，
        返回 {"skill":"名字"}。技能表：${JSON.stringify(catalog)}` },
      { role: "user", content: userInput },
    ],
  });
  const { skill } = JSON.parse(resp.choices[0].message.content);
  return getSkill(skill) ?? getSkill("general");  // 兜底到通用技能
}
```
> 进阶：高频/明显意图可先用**关键词规则**命中，连路由的模型调用都省了（规则优先，模型兜底）。

---

## 9. 安全（专业技能带来的新风险）
| 技能 | 风险 | 对策 |
|---|---|---|
| data-analyst | SQL 注入/改库/删库 | **只读连接**、禁 DML/DDL、语句白名单校验、超时与行数上限 |
| web-researcher | 抓到恶意页面提示注入 | 抓取内容当"数据"非"指令"、限域名、超时与大小限制 |
| coding-assistant | 执行任意代码 | 沙箱执行、超时、无网络、资源限制；默认只读，执行需显式开启 |

---

## 10. 对 PRD/验收的补充
- [ ] Skill 路由生效：不同问题进入正确技能
- [ ] 按需加载：请求里只携带选中技能的工具（可在日志验证 prompt token 下降）
- [ ] 模型分级：路由走便宜模型
- [ ] 结果缓存：重复问题第二次命中缓存（usage.cached=true，0 模型成本）
- [ ] 预算护栏：超单请求/每日上限被正确拦截
- [ ] 成本可见：响应含 usage 与估算金额；/api/usage 能按 skill 聚合

---

## 11. 落地次序建议
1. 先按原 PRD 把 **M1–M5** 跑通（单技能/全量工具的基础 Agent）。
2. 再引入 **Skill 抽象 + 路由 + 按需加载**（本文 §2/§3/§7）。
3. 实装 **data-analyst** 作为第一个专业技能（对你最有感、最能体现价值）。
4. 加 **成本护栏**（§5）与 **成本可见**（§5.3）。
5. 视情况扩 web-researcher / coding-assistant。

> 这样既有"看得见的专业价值"，又有"花得明白的成本"，用户（包括你自己）才会觉得 **每个 token 都值。**
