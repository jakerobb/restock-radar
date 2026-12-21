#!/bin/sh
# Serves the public site for the tests (playwright.config.ts's webServer): the
# snapshot and the UI's public build that `restock-radar snapshot` writes, from
# a database of its own loaded from fixture.sql.
set -eu
cd "$(dirname "$0")"

bin=.server/restock-radar
if [ ! -x "$bin" ]; then
  echo "no $bin: run 'npm run build:server' first" >&2
  exit 1
fi
rm -rf .server/site .server/site.db .server/site.db-shm .server/site.db-wal
"$bin" fixture load fixture.sql .server/site.db
# --no-devices: the tests contact nothing outside this machine.
"$bin" snapshot --no-devices --config config.yaml --db .server/site.db --out .server/site
exec node serve-site.ts .server/site 18081
