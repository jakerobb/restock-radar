#!/bin/sh
# Builds the server as the Dockerfile does, minus the image: the web UI, then
# the Go binary with it embedded, into .server/restock-radar. Run it after
# changing the server or the UI; serve.sh runs whatever was built last.
set -eu
cd "$(dirname "$0")/.."

(cd ui && npm ci --no-audit --no-fund && npm run build)
find src/internal/webui/dist -mindepth 1 -maxdepth 1 ! -name .gitkeep -exec rm -rf {} +
cp -R ui/dist/. src/internal/webui/dist/

mkdir -p e2e/.server
(cd src && CGO_ENABLED=0 go build -trimpath -o ../e2e/.server/restock-radar ./cmd)
echo "built e2e/.server/restock-radar"
