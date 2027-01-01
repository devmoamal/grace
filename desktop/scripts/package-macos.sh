#!/usr/bin/env bash
# Builds the macOS installer package (.pkg) from the compiled arm64 agent.
# Run on macOS:  scripts/package-macos.sh [BINARY] [VERSION] [OUTPUT]
set -euo pipefail

cd "$(dirname "$0")/.."

BIN="${1:-dist/grace-agent-macos-arm64}"
VERSION="${2:-1.0.0}"
OUT="${3:-dist/grace-agent-macos-arm64.pkg}"

if [ ! -f "$BIN" ]; then
    echo "package-macos.sh: missing binary '$BIN' (build it first)" >&2
    exit 1
fi
if ! command -v pkgbuild >/dev/null 2>&1; then
    echo "package-macos.sh: pkgbuild not found (install Xcode Command Line Tools)" >&2
    exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/root/usr/local/bin"
install -m 0755 "$BIN" "$WORK/root/usr/local/bin/grace-agent"

echo "building macOS installer $OUT (version $VERSION)"
pkgbuild \
    --root "$WORK/root" \
    --identifier dev.moamal.grace.agent \
    --version "$VERSION" \
    --install-location / \
    "$OUT"

if ! pkgutil --payload-files "$OUT" | grep -q 'usr/local/bin/grace-agent'; then
    echo "package-macos.sh: installer payload verification failed" >&2
    exit 1
fi

echo "built macOS installer: $OUT"
ls -lh "$OUT"
