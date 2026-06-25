# 计量与配额设计（Metering & Quota）

> 状态：已实现。测试 `tests/concurrency-test.mjs`（竞态）、`tests/stream-interrupt.mjs`（中断计费）。

三层时间窗额度：近 5 小时 / 本周 / 本月。月度用量持久在 PG（`accounts.month_used`），
5h/周用量在 Redis（自带 TTL）。上限来自套餐（`plans.quota_tokens` + `features`）。

## 一、原子预扣 + 真实用量对账（防并发竞态）

**问题**：旧实现 `checkQuota(读)→ LLM → chargeQuota(写)` 之间存在 TOCTOU——N 个并发请求都读到“未超限”，
随后一起入账，可穿透上限（实测：仅剩 120 token 时 12 并发全过，越限 +452）。

**方案**：
1. 发起前按估算 token **原子预扣**（`reserveQuota`）：
   - 5h/周：Redis `INCRBY` 后判断，超限即回滚自身并 402；
   - 月：PG 单条条件 `UPDATE ... WHERE month_used + est <= limit`（行锁保证不被穿透），失败回滚 Redis 两窗并 402。
2. 调用结束按**真实 token 对账**（`settleQuota`）：`delta = 真实 - 估算`，可正可负地回填三层（`INCRBY` 不影响既有 TTL）。

估算口径：`estimateTokens(messages, buffer)` = 输入字符/2 + 补全预留（默认 512），保守上界；多扣的在对账时退还。

**效果**（实测）：仅剩 3000 token 时 12 并发 → 5 过 / 7 如实 402，`month_used` 零穿透（`<= 上限`）。
精确计量不受影响：一次成功调用净额恰为真实 `total_tokens`。

代码：`services/quota.service.ts`（reserve/settle/estimate）、`repositories/account.repo.ts`（`reserveMonthUsed`）。

## 二、失败/中断按已消耗计费（防成本泄漏）

**问题**：流式生成中途客户端断开 → `res.write` 抛 `ERR_STREAM_DESTROYED` → 旧实现 catch 里 `settle(0)`，
用户已消耗上游 token 却**免费**。可被“收完就断开/触发错误”刷免费额度。

**方案**：`pipeModeratedStream` 把已下发输出/usage 实时镜像进调用方的 `progress` 累加器（抛错也能读到）；
catch 里按“已消耗”计费（`settleOnInterrupt`）：
- 有上游真实 `usage` → 用之；
- 收到过部分输出 → 计 `输入 + 已下发输出`；
- 完全无产出（纯失败/连不上）→ 计 0（不冤枉用户）。

**效果**（实测）：流式收到 2 段后断开 → `monthUsed 0 → 548`（按输入+已下发计费），不再免单。

> 适用范围：流式对话 `streamMessage` / 重发 `resendStream`。Agent 的每步 LLM 为**非流式** all-or-nothing，
> 失败即无产出、`settle(0)` 本就公平，无需改动。非流式对话失败同理计 0。

代码：`services/moderation/index.ts`（`pipeModeratedStream` + `StreamProgress`）、`services/chat.service.ts`（`settleOnInterrupt`/`safeSend`）。

## 三、客户端断开主动取消（SSE 止损）

**问题**：仅靠"中断按已消耗计费"还不够——客户端断开后，若 `res.write` 未立刻抛错（Node 写缓冲），
服务端会**继续把上游整段读完**才停，白烧 token。

**方案**：每个 SSE 流建 `AbortController`，监听 `res.on('close')`：客户端断开（且未正常收尾）→ `abort()`。
信号经 `ChatOpts.signal` 透传到 OpenAI SDK 的 `create(body, { signal })`：
- 流式 `chatStream`：取消后上游流提前终止（不再产出）；
- Agent `runAgentStream`：取消后**不再发起新一步**，且中断进行中的那步调用；
- 正常收尾前调 `done()` 标记完成，避免 `res.end()` 的 close 误触发取消。

**效果**（实测 `tests/sse-abort.ts`）：预先 abort → 调用立即被拒、零产出；中途 abort → 上游收到第 1 段即停，
不会读完整篇长文。配合"中断计费"，断开既**止损**（不再烧 token）又**不免单**（按已消耗计费）。

代码：`utils/sse.ts`（`abortOnClientClose`）、`infra/llm.ts`（`signal` 透传）、`services/chat.service.ts`、`services/agent.service.ts`。

## 四、资金流与超量钱包扣费（真钱只进一次 · 预扣→对账 · 风控闸门）

> 状态：已实现。测试 `tests/overage-billing.ts`（超量计费 12 项：余额扣费 + 对账退差 + 充值闭环）。

### 4.1 先分清两种「扣钱」

```
微信/支付宝 ──[① 充值：真钱仅在此进一次]──> 钱包余额 balance_cents（预付费）
                                                    │
本月配额用尽后的用量 ──[② 从余额扣减：只改 DB 数字，不碰支付渠道]──┘
```

**真实货币只在「① 充值」进来一次，变成预付费余额；之后所有「扣费」都只是递减 `accounts.balance_cents` 这个数字，根本不接触微信/支付宝。** 这是「扣不爆」的结构性根因——花的永远是已充进来的钱。当前充值为沙箱 `mock-pay`，接真实渠道仅换 Provider 实现，逻辑不变。

### 4.2 资金流时序（预扣 → 执行 → 对账，多退少补）

月度配额耗尽且套餐允许超量（`plan.overage_price > 0`）且余额 > 0 时，每次调用走下列三拍（`quota.service.ts`）：

```
用户充值(一次性)
  └─> mock-pay 成功 ──> adjustBalance(+amount) ──> balance_cents 增加
                                                         │
每次 Agent/对话调用：                                     ▼
  ① 预扣  reserveQuota → reserveOverage(est)
         · 校验 overageAvailable: balance_cents > 0 ? 否 → 402 拒绝(余额不足，绝不变负)
         · 是 → 按「估算超量 token × 单价」从 balance_cents 先扣 reservedCents
  ② 执行  调 LLM / 工具（真实产生 usage）
  ③ 对账  settleQuota(actualTokens)
         · 真实超量 = max(0, 真实总token − 免费配额段)
         · 应扣 = ceil(真实超量 × 单价 × 100) 分
         · refund = reservedCents − 应扣  →  adjustBalance(refund)  // >0 退回, <0 追扣
```

### 4.3 扣减算法（代码注释中的真实例子）

> 剩余配额 100，估算 `est=300`（→ 免费段 `quotaPart=100`，收费段 `overageEstTokens=200`），单价 0.0001 元/token
> - **预扣**：200 × 0.0001 × 100 = **2 分**（`overageReservedCents`）
> - 真实只用了 150 → 真实超量 = 150 − 100 = 50 token → 应扣 `ceil(50 × 0.0001 × 100)` = **1 分**
> - **refund = 2 − 1 = +1 分** → 退回钱包 ✅

因 `estimateTokens` 是**保守上界**，绝大多数对账是**退钱**，极少追扣——**用户永不会被多收**。

### 4.4 风控闸门（已实现）

| 闸门 | 代码 | 作用 |
|---|---|---|
| 预扣制（先扣后执行） | `reserveOverage` | 杜绝「先用后赖账」，钱在调用前已落定 |
| 余额硬门槛 | `overageAvailable`：`balance_cents > 0` | 余额不足直接 402，`reserveOverage` 返回 null，**余额绝不变负** |
| 多退少补对账 | `settleQuota`（viaOverage 分支） | 按真实用量重算，绝不多收 |
| 三层时间窗封顶 | 5h/周/月 | 即便有余额，单位时间用量仍封死（见 §一） |
| Agent 成本封顶 | `agentMaxSteps` / `agentMaxTokens` / 扇出上限 / 去重 | 防 Agent 打转烧钱，单轮花费有天花板 |

代码：`services/quota.service.ts`（`reserveOverage`/`settleQuota` 退差）、`repositories/account.repo.ts`（`reserveOverage`/`adjustBalance`）、`services/billing.service.ts`（充值/钱包）。

### 4.5 接「真实货币」时需补的额外风控（当前未做）

1. **充值制，绝不绑免密代扣**——结构性保命：唯一能反复从微信拉钱的只有「代扣签约」，不签就不可能被掏空。
2. **单笔 / 单日消费上限**（账户级）。
3. **消费速率熔断**：短时高频高额 → 自动暂停 + 告警。
4. **余额低水位告警**：低于阈值主动通知，而非默默扣到 0。

> 1.0 的**自动续费**（`auto-renew`）即「代扣」雏形，但做成了**可插拔 Provider + 需显式签约**——代扣这种危险能力必须用户主动同意才开，设计上是对的。

## 五、未决项（后续）
- Redis 故障时配额读路径的 fail-open/closed 策略（当前 Redis 挂会让对话 502，需显式降级）。
