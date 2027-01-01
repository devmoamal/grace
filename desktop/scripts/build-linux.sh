#!/usr/bin/env bash
# Builds the native Grace desktop agent for this Linux machine into desktop/dist/.
#
# Requires: blood 0.0.28+ in PATH, Clang 16+ (BLOOD_CC), and the X11/XTest/libjpeg
# development packages (Debian/Ubuntu: libx11-dev libxtst-dev libjpeg-dev).
set -euo pipefail

cd "$(dirname "$0")/.."

if [ "$(uname -s)" != "Linux" ]; then
    echo "build-linux.sh: must run on Linux (detected $(uname -s))" >&2
    exit 1
fi

arch="$(uname -m)"
case "$arch" in
    x86_64 | amd64 | aarch64 | arm64) ;;
    *)
        echo "build-linux.sh: warning: untested architecture '$arch'; continuing" >&2
        ;;
esac

if ! command -v blood >/dev/null 2>&1; then
    echo "build-linux.sh: 'blood' was not found in PATH (install the Blood toolchain first)" >&2
    exit 1
fi

if [ ! -f platform/linux.c ]; then
    echo "build-linux.sh: missing platform/linux.c" >&2
    exit 1
fi

mkdir -p dist
blood build agent.main --release -o dist/grace-agent-linux
echo "built dist/grace-agent-linux ($arch)"
