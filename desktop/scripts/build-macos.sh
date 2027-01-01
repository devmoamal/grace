#!/usr/bin/env bash
# Builds the native Grace desktop agent for this Mac into desktop/dist/.
#
# Run this ON macOS: Blood's macOS target needs the macOS SDK, Xcode Command Line
# Tools (clang 16+), and the ApplicationServices / CoreGraphics / ImageIO /
# CoreFoundation frameworks. It cannot be cross-built from Linux.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ "$(uname -s)" != "Darwin" ]; then
    echo "build-macos.sh: must run on macOS (detected $(uname -s)); build the macOS binary on a Mac" >&2
    exit 1
fi

arch="$(uname -m)"
case "$arch" in
    arm64) arch="arm64" ;;
    x86_64) arch="x86_64" ;;
    *)
        echo "build-macos.sh: unsupported architecture '$arch' (expected arm64 or x86_64)" >&2
        exit 1
        ;;
esac

if ! command -v blood >/dev/null 2>&1; then
    echo "build-macos.sh: 'blood' was not found in PATH (install the Blood toolchain first)" >&2
    exit 1
fi

if ! command -v clang >/dev/null 2>&1; then
    echo "build-macos.sh: 'clang' was not found; install the Xcode Command Line Tools" >&2
    exit 1
fi

if [ ! -f platform/macos.c ]; then
    echo "build-macos.sh: missing platform/macos.c" >&2
    exit 1
fi

mkdir -p dist
out="dist/grace-agent-macos-$arch"
blood build agent.main --release -o "$out"
echo "built $out"
echo "Note: run scripts/package-macos.sh to build Grace.app (.dmg/.pkg)."
echo "Grant Screen Recording and Accessibility permissions to Grace in System Settings -> Privacy & Security."
