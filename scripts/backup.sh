#!/usr/bin/env bash
# 备份数据目录（数据库 + 上传文件）为 tar.gz，默认输出到 backups/
# 用法：pnpm backup            输出到 ./backups
#       BACKUP_DIR=/path pnpm backup
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${KB_DATA_DIR:-$ROOT/data}"
OUT_DIR="${BACKUP_DIR:-$ROOT/backups}"

if [ ! -d "$DATA_DIR" ]; then
  echo "数据目录不存在：$DATA_DIR" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
TARGET="$OUT_DIR/zhiji-$STAMP.tar.gz"

# 先做一次 WAL checkpoint，尽量把数据合并进主库，减少不一致窗口
if command -v sqlite3 >/dev/null 2>&1 && [ -f "$DATA_DIR/kb.db" ]; then
  sqlite3 "$DATA_DIR/kb.db" 'PRAGMA wal_checkpoint(TRUNCATE);' >/dev/null 2>&1 || true
fi

# 只打包数据本体，排除 WAL 临时文件与回收站
tar -czf "$TARGET" \
  -C "$(dirname "$DATA_DIR")" \
  --exclude='*.db-wal' --exclude='*.db-shm' --exclude='.trash' --exclude='*.part' --exclude='*.tmp' \
  "$(basename "$DATA_DIR")"

echo "已备份 → $TARGET ($(du -h "$TARGET" | cut -f1))"
echo "恢复：停止服务 → tar -xzf \"$TARGET\" -C \"$(dirname "$DATA_DIR")\" → 重新启动"
