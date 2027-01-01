#!/usr/bin/env bash
# Build all Linux deliverables for Grace.
# Usage: scripts/build-all.sh [--release]
set -euo pipefail
cd "$(dirname "$0")/.."
MODE="${1:---release}"
cd ui
bun install
bun run build
cd ../server
if [ "$MODE" = "--release" ]; then
  blood build server.main --release -o build/grace-server
else
  blood build server.main --dev -o build/grace-server
fi
cd ../desktop
if [ -x scripts/build-linux.sh ]; then
  scripts/build-linux.sh
else
  blood build agent.main --release -o dist/grace-agent-linux
fi
echo "Built: server/build/grace-server, ui/dist, desktop/dist/grace-agent-linux"
