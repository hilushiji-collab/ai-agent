#!/bin/sh
set -e
echo "==> 等待数据库就绪..."
# 简单重试迁移，直到 DB 可连
n=0
until node dist/migrate.mjs; do
  n=$((n+1))
  if [ "$n" -ge 30 ]; then echo "数据库连接超时"; exit 1; fi
  echo "   迁移失败，2s 后重试 ($n/30)"; sleep 2
done
echo "==> 执行种子(幂等)..."
node dist/seed.mjs || true
echo "==> 启动服务..."
exec node dist/server.mjs
