#!/usr/bin/env bash
# 冒烟测试：依次跑通各接口的 happy path。
# 用法：bash examples/smoke.sh   （需先 npm run dev 启动服务）
set -e
BASE=${BASE:-http://localhost:3000}

echo "== 1. 健康检查 =="
curl -s "$BASE/health"; echo

echo "== 2. 新建会话 =="
cid=$(curl -s -XPOST "$BASE/api/conversations" | sed -E 's/.*"id":"?([0-9]+)"?.*/\1/')
echo "会话 id = $cid"

echo "== 3. 多轮对话(记忆) =="
curl -s -XPOST "$BASE/api/conversations/$cid/messages" \
  -H 'Content-Type: application/json' -d '{"content":"我叫张三，记住"}'; echo
curl -s -XPOST "$BASE/api/conversations/$cid/messages" \
  -H 'Content-Type: application/json' -d '{"content":"我叫什么名字？"}'; echo

echo "== 4. Agent 工具调用(时间+计算) =="
curl -s -XPOST "$BASE/api/conversations/$cid/agent" \
  -H 'Content-Type: application/json' -d '{"content":"现在几点？顺便算一下 (23+19)*7"}'; echo

echo "== 5. 结构化抽取 =="
curl -s -XPOST "$BASE/api/extract" \
  -H 'Content-Type: application/json' -d '{"text":"我叫李四，今年30岁，是后端工程师"}'; echo

echo "== 6. 流式对话 =="
curl -N -XPOST "$BASE/api/conversations/$cid/messages/stream" \
  -H 'Content-Type: application/json' -d '{"content":"用一句话夸夸我"}'; echo

echo "== 7. 用量统计 =="
curl -s "$BASE/api/usage?groupBy=day"; echo

echo "✅ 冒烟完成"
