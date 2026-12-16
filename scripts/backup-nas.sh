#!/usr/bin/env bash
# Safe SQLite online backup for Fluid Travel NAS node (retains latest 14 snapshots).
set -euo pipefail

DATA_DIR="${NAS_DATA_DIR:-./nas-data}"
BACKUP_DIR="${NAS_BACKUP_DIR:-./nas-backups}"
DB_FILE="${DATA_DIR}/travel_planner.db"

if [ ! -f "$DB_FILE" ]; then
  echo "[SKIP] Database not found: $DB_FILE"
  exit 0
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="${BACKUP_DIR}/travel_planner-${STAMP}.db"

if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$DB_FILE" ".backup '${OUT_FILE}'"
else
  python3 -c "import sqlite3; src=sqlite3.connect('${DB_FILE}'); dst=sqlite3.connect('${OUT_FILE}'); src.backup(dst); dst.close(); src.close()"
fi

ls -1t "${BACKUP_DIR}"/travel_planner-*.db | tail -n +15 | xargs -r rm -f
echo "[OK] NAS backup created: $OUT_FILE"
