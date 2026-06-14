# API 接口契约 · AI 对话 Agent 服务

> 版本：v1.0 ｜ 配套 `PRD.md` / `TECH_DESIGN.md` / `SKILLS.md`
> Base URL（开发）：`http://localhost:3000`（经 Nginx：`http://localhost:8080`）
> 约定：除 `/health` 外，建议带请求头 `X-API-Key: <任意占位>`（本期不强校验）。

---

## 0. 通用约定

### 0.1 成功响应
- 单对象：直接返回该对象。
- 列表：`{ "items": [...], "page": 1, "pageSize": 20, "total": 100 }`

### 0.2 错误响应（统一结构）
```json
{ "error": { "code": "NOT_FOUND", "message": "会话不存在", "traceId": "a1b2c3" } }
```
| code | HTTP | 含义 |
|---|---|---|
| BAD_REQUEST | 400 | 参数校验失败 |
| UNAUTHORIZED | 401 | 鉴权失败（本期保留） |
| PAYMENT_REQUIRED | 402 | 超出 token 预算 |
| NOT_FOUND | 404 | 资源不存在 |
| RATE_LIMITED | 429 | 触发限流，附 `Retry-After` 头 |
| LLM_ERROR | 502 | 模型调用失败/超时 |
| SERVICE_UNAVAILABLE | 503 | 依赖(PG/Redis)不可用 |
| INTERNAL | 500 | 未知错误 |

### 0.3 usage 对象（多处复用）
```json
{
  "model": "deepseek-chat",
  "promptTokens": 320,
  "completionTokens": 88,
  "cacheHitTokens": 256,
  "totalTokens": 408,
  "estimatedCost": 0.0006,
  "currency": "CNY"
}
```

---

## 1. 健康检查

### GET /health
**200**
```json
{
  "status": "ok",                       // ok | degraded
  "deps": { "postgres": "up", "redis": "up", "deepseek": "skipped" },
  "uptimeSec": 1234
}
```
任一依赖异常 → `status: "degraded"`，对应项 `"down"`，HTTP 仍 200（便于探活区分）。

---

## 2. 会话管理

### POST /api/conversations — 新建会话
请求体（可选）：`{ "title": "可选标题" }`
**201**
```json
{ "id": 12, "title": "新会话", "createdAt": "2026-06-13T09:00:00Z" }
```

### GET /api/conversations — 列表（分页）
Query：`page`(默认1)、`pageSize`(默认20，最大100)
**200**：`{ "items": [{id,title,createdAt,updatedAt}], "page":1, "pageSize":20, "total":3 }`

### GET /api/conversations/:id — 详情 + 消息
**200**
```json
{
  "id": 12, "title": "聊聊天气",
  "messages": [
    { "id": 1, "role": "user", "content": "你好", "createdAt": "..." },
    { "id": 2, "role": "assistant", "content": "你好！", "createdAt": "..." }
  ]
}
```
**404**：会话不存在。

### DELETE /api/conversations/:id — 删除（级联消息）
**204** 无响应体。

---

## 3. 多轮对话（非流式）

### POST /api/conversations/:id/messages
请求体：
```json
{ "content": "我叫张三" }
```
**200**
```json
{
  "messageId": 8,
  "reply": "你好张三，有什么可以帮你？",
  "usage": { "...": "见 §0.3" }
}
```
错误：404（会话不存在）、429（限流）、402（超预算）、502（模型错误）。

---

## 4. 流式对话（SSE）

### POST /api/conversations/:id/messages/stream
请求体：`{ "content": "讲个笑话" }`
响应头：`Content-Type: text/event-stream`

**事件序列示例**
```
event: delta
data: {"text":"为什"}

event: delta
data: {"text":"么..."}

event: done
data: {"messageId":9,"usage":{"totalTokens":120,"estimatedCost":0.0002}}
```
出错时：
```
event: error
data: {"code":"LLM_ERROR","message":"生成失败"}
```
**客户端消费示例（浏览器）**
```js
const res = await fetch("/api/conversations/12/messages/stream", {
  method: "POST", headers: {"Content-Type":"application/json"},
  body: JSON.stringify({ content: "讲个笑话" }),
});
const reader = res.body.getReader();
// 解析 SSE 帧：按 \n\n 分隔，取 event: 与 data: 行
```

---

## 5. Agent（工具/技能调用）

### POST /api/conversations/:id/agent
请求体：
```json
{ "content": "现在几点，顺便算下 (23+19)*7" }
```
**200**
```json
{
  "messageId": 15,
  "reply": "现在是 2026-06-13 17:20。(23+19)*7 = 294。",
  "skill": "scheduler",
  "steps": 2,
  "trace": [
    { "tool": "get_current_time", "args": {}, "result": "2026-06-13T17:20:00Z" },
    { "tool": "calculator", "args": { "expression": "(23+19)*7" }, "result": 294 }
  ],
  "usage": { "...": "见 §0.3" }
}
```
说明：
- `skill`：本次路由命中的技能（见 `SKILLS.md`）。
- `trace`：工具调用轨迹，用于调试与展示"Agent 怎么想的"。
- `steps`：实际工具调用轮数（≤ `AGENT_MAX_STEPS`）。
- 达到步数上限仍未收敛：`reply` 为兜底提示，`steps == 上限`。

可选流式版本：`POST /api/conversations/:id/agent/stream`，在 SSE 中额外推送 `tool_call` / `tool_result` 事件。

---

## 6. 结构化抽取

### POST /api/extract
请求体：
```json
{
  "text": "我叫张三，今年28岁，是个前端工程师",
  "schema": { "name": "string", "age": "number", "job": "string" }
}
```
（`schema` 可选；不传则用默认人物信息结构。）
**200**
```json
{ "data": { "name": "张三", "age": 28, "job": "前端工程师" }, "usage": { "...": "" } }
```
- 缺失字段返回 `null`，不编造。
- 服务端二次用 zod 校验，非法 JSON 会重试一次，仍失败返回 502。

---

## 7. 用量统计

### GET /api/usage
Query：`from`、`to`（ISO 日期，可选）、`groupBy`=`day|conversation|skill`（默认 `day`）
**200**
```json
{
  "range": { "from": "2026-06-01", "to": "2026-06-13" },
  "summary": { "totalTokens": 128400, "estimatedCost": 0.21, "currency": "CNY" },
  "groups": [
    { "key": "2026-06-13", "totalTokens": 40200, "estimatedCost": 0.07 },
    { "key": "2026-06-12", "totalTokens": 31000, "estimatedCost": 0.05 }
  ]
}
```
`groupBy=skill` 时 `key` 为技能名，便于看"哪个技能最费钱"。

---

## 8. 限流说明
- 维度：按客户端 IP，窗口 1 分钟，上限 `RATE_LIMIT_PER_MIN`。
- 命中：**429** + 响应头 `Retry-After: <秒>`，体为标准错误结构。

---

## 9. curl 速查（`examples/`）
```bash
# 新建会话
cid=$(curl -s -XPOST localhost:3000/api/conversations | jq -r .id)
# 多轮对话
curl -s -XPOST localhost:3000/api/conversations/$cid/messages \
  -H 'Content-Type: application/json' -d '{"content":"我叫张三"}'
# Agent
curl -s -XPOST localhost:3000/api/conversations/$cid/agent \
  -H 'Content-Type: application/json' -d '{"content":"几点了，算下8*8"}'
# 流式（看逐字输出）
curl -N -XPOST localhost:3000/api/conversations/$cid/messages/stream \
  -H 'Content-Type: application/json' -d '{"content":"讲个笑话"}'
# 用量
curl -s 'localhost:3000/api/usage?groupBy=skill'
```
