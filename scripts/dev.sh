#!/usr/bin/env bash
# 一键启动开发环境(幂等)：依赖容器 + 后端 + 前端。已在运行的自动跳过。
# 用法：bash scripts/dev.sh        启动
#       bash scripts/dev.sh stop   停止后端/前端(容器用 docker-compose down 另管)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
LOG_DIR="$ROOT/.devlogs"
mkdir -p "$LOG_DIR"

port_up() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

if [ "${1:-start}" = "stop" ]; then
  echo "==> 停止后端/前端"
  pkill -f "tsx watch src/index.ts" 2>/dev/null && echo "  后端已停" || echo "  后端未在跑"
  pkill -f "vite" 2>/dev/null && echo "  前端已停" || echo "  前端未在跑"
  echo "依赖容器如需停止：docker-compose down"
  exit 0
fi

echo "==> 1/3 依赖容器 (pg/redis/nginx)"
docker-compose up -d >/dev/null
echo "  ok (pg:5433 redis:6380 nginx:8080)"

echo "==> 2/3 后端 :3000"
if port_up 3000; then
  echo "  已在运行，跳过"
else
  ( npm run dev >"$LOG_DIR/backend.log" 2>&1 & )
  echo "  启动中… 日志: $LOG_DIR/backend.log"
fi

echo "==> 3/3 前端 :5173"
if port_up 5173; then
  echo "  已在运行，跳过"
else
  ( cd web && [ -d node_modules ] || npm install >"$LOG_DIR/web-install.log" 2>&1; npm run dev >"$LOG_DIR/web.log" 2>&1 & )
  echo "  启动中… 日志: $LOG_DIR/web.log"
fi

echo "==> 等待健康检查…"
for i in $(seq 1 30); do
  if curl -s -m 2 http://localhost:3000/health >/dev/null 2>&1 && port_up 5173; then
    echo ""
    echo "✅ 全部就绪"
    echo "   前端(用户端) : http://localhost:5173"
    echo "   前端(经Nginx): http://localhost:8080"
    echo "   后端 API     : http://localhost:3000  (GET /health)"
    echo "   超管登录     : admin / admin12345  (登录后尽快改密)"
    exit 0
  fi
  sleep 1
done
echo "⚠️ 超时未全部就绪，请看 $LOG_DIR/*.log"
exit 1
