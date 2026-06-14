#!/usr/bin/env bash
# PostgreSQL 每日备份(全量)。建议配 cron：0 3 * * * /path/scripts/backup.sh
# 恢复：gunzip -c <文件> | docker exec -i <pg容器> psql -U aiagent -d ai_agent
set -euo pipefail

CONTAINER="${PG_CONTAINER:-ai-agent-pg-prod}"
OUT_DIR="${BACKUP_DIR:-./backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STAMP="$(date +%Y%m%d_%H%M%S)"

mkdir -p "$OUT_DIR"
echo "==> 备份 $CONTAINER → $OUT_DIR/ai_agent_$STAMP.sql.gz"
docker exec "$CONTAINER" pg_dump -U aiagent -d ai_agent | gzip > "$OUT_DIR/ai_agent_$STAMP.sql.gz"

echo "==> 清理 $KEEP_DAYS 天前的旧备份"
find "$OUT_DIR" -name 'ai_agent_*.sql.gz' -mtime +"$KEEP_DAYS" -delete

echo "✅ 备份完成"
