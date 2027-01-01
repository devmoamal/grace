#!/usr/bin/env bash
# Run the full Grace test suite on Linux.
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== server unit tests =="
(cd server && blood test)
echo "== UI unit tests + typecheck =="
(cd ui && bun run test && bun run typecheck)
echo "== desktop agent unit tests =="
(cd desktop && blood test)
echo "== HTTP + security end-to-end =="
python3 tests/e2e.py server/build/grace-server
echo "== full-stack browser + Blood agent + X11 =="
node tests/fullstack.js
echo "All test suites passed."
