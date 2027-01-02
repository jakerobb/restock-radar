#!/bin/sh
# Starts the server for the tests (playwright.config.ts's webServer) on a fresh
# database loaded from fixture.sql, so every run starts from the same data.
set -eu
cd "$(dirname "$0")"

bin=.server/restock-radar
if [ ! -x "$bin" ]; then
  echo "no $bin: run 'npm run build:server' first" >&2
  exit 1
fi
rm -f .server/restock-radar.db .server/restock-radar.db-shm .server/restock-radar.db-wal
rm -rf .server/backups
mkdir .server/backups
"$bin" fixture load fixture.sql .server/restock-radar.db
CONFIG_PATH=config.yaml exec "$bin"
