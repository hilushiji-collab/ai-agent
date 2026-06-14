# Agent 成本与稳定护栏

> 状态：已实现。测试 `tests/agent-guard.ts`（单元）。背景：Agent 多步循环易"打转"烧 token。

## 背景
Agent 按 ReAct 循环：模型决定调工具 → 执行 → 结果回灌 → 再判断，直到给出最终答案或达上限 `AGENT_MAX_STEPS`(默认 5)。
**典型故障**：联网搜索 `web_search`（抓 DuckDuckGo HTML，无 key）对某些措辞返回空结果，
模型据此**换说法反复重搜**，耗尽 5 步 → 返回"已达到最大步数"。本质是工具空结果 + 无去重导致的打转。

## 护栏（4 道）

| # | 护栏 | 作用 | 配置/位置 |
|---|---|---|---|
| 1 | **重复调用检测** | 同一工具+参数已调过 → 不再执行，回提示"勿重复调用，请基于现有信息作答"。直接止住打转 | `execGuarded` 的 `seen` 去重 |
| 2 | **整轮 token 封顶** | 累计 token 超 `AGENT_MAX_TOKENS` → 收口，不再发起新一步 | `AGENT_MAX_TOKENS`（默认 20000） |
| 3 | **工具扇出上限** | 单步并行工具数超 `AGENT_MAX_TOOL_CALLS` 的部分不执行、回 stub 占位（防无界并发/SSRF 放大；仍保证每个 tool_call_id 有响应） | `AGENT_MAX_TOOL_CALLS`（默认 5） |
| 4 | **增量上下文(既有)** | 基础历史按 `CONTEXT_MAX_MESSAGES`(默认 20) 裁剪后才进循环；一轮内增长由步数上限约束 | `services/context.ts` |

> 协议正确性：去重/超限的调用都会返回一个工具结果对象（`note`/`skipped`），保证模型 emit 的**每个 `tool_call_id` 都有对应 tool 响应**，否则下一轮请求会因缺响应而报错。

## 计费协同
每步真实 token 经 `reserveQuota`/`settleQuota` 入账（见 `METERING.md`）；护栏 2 用累计真实用量判断，
即使模型打转也最多烧到 `AGENT_MAX_TOKENS` 即止。客户端断开则由 SSE 主动取消(`signal`)停止后续步骤。

## 兜底文案
达上限/超额度时不再是模糊的"已达到最大步数"，而是：
> 未能在限定步数/额度内得到结果（可能是联网搜索未返回有效内容）。请把问题问得更具体，或稍后再试。

## 后续可加
- 更稳的搜索后端（Bing/Serper API 替换 DDG 抓取，从源头减少空结果打转）。
- 跨步"同工具多次无进展"软上限（当前靠精确去重 + token 封顶兜底）。

代码：`services/agent.service.ts`（`execGuarded` + 两个循环的 token/步数护栏）、`config.ts`。
