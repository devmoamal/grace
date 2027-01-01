#!/usr/bin/env bash
# Builds Grace.app from the compiled macOS agent and packages it two ways:
#   - grace-agent-macos-<arch>.dmg  (Grace.app + Applications shortcut, drag to install)
#   - grace-agent-macos-<arch>.pkg  (installs Grace.app into /Applications)
#
# Run on macOS:  scripts/package-macos.sh [BINARY] [VERSION] [OUTPUT_DIR]
set -euo pipefail

cd "$(dirname "$0")/.."

BIN="${1:-dist/grace-agent-macos-arm64}"
VERSION="${2:-1.0.0}"
OUT_DIR="${3:-dist}"
ARCH="$(uname -m)"

if [ "$(uname -s)" != "Darwin" ]; then
    echo "package-macos.sh: must run on macOS (detected $(uname -s))" >&2
    exit 1
fi
if [ ! -f "$BIN" ]; then
    echo "package-macos.sh: missing binary '$BIN' (build it first)" >&2
    exit 1
fi
for tool in swiftc iconutil sips codesign hdiutil pkgutil pkgbuild xcrun; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "package-macos.sh: missing required tool '$tool' (install Xcode Command Line Tools)" >&2
        exit 1
    fi
done

case "$VERSION" in
    ''|*[!0-9.]*)
        echo "package-macos.sh: version '$VERSION' must contain only digits and dots" >&2
        exit 1
        ;;
esac

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

WORK="$(mktemp -d)"
MOUNT=""
cleanup() {
    if [ -n "$MOUNT" ] && mountpoint -q "$MOUNT" 2>/dev/null; then
        hdiutil detach "$MOUNT" -force >/dev/null 2>&1 || true
    fi
    rm -rf "$WORK"
}
trap cleanup EXIT

APP="$WORK/staging/Grace.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

install -m 0755 "$BIN" "$APP/Contents/MacOS/grace-agent"

echo "building Grace.app launcher"
xcrun swiftc -O -framework Cocoa \
    -o "$APP/Contents/MacOS/Grace" \
    installers/macos/main.swift

sed "s/__VERSION__/$VERSION/g" installers/macos/Info.plist.in > "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist" >/dev/null

# Build AppIcon.icns from the 1024px master icon.
ICONSET="$WORK/AppIcon.iconset"
mkdir -p "$ICONSET"
make_icon() {
    sips -z "$1" "$1" installers/macos/AppIcon-1024.png --out "$ICONSET/$2" >/dev/null
}
make_icon 16 icon_16x16.png
make_icon 32 icon_16x16@2x.png
make_icon 32 icon_32x32.png
make_icon 64 icon_32x32@2x.png
make_icon 128 icon_128x128.png
make_icon 256 icon_128x128@2x.png
make_icon 256 icon_256x256.png
make_icon 512 icon_256x256@2x.png
make_icon 512 icon_512x512.png
make_icon 1024 icon_512x512@2x.png
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

# Ad-hoc signature keeps the bundled arm64 binaries runnable on Apple Silicon.
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"
AGENT_VERSION="$("$APP/Contents/MacOS/grace-agent" --version)"
echo "bundled agent: $AGENT_VERSION"

# Drag-to-Applications disk image.
DMG_ROOT="$WORK/dmg"
mkdir -p "$DMG_ROOT"
cp -R "$APP" "$DMG_ROOT/Grace.app"
ln -s /Applications "$DMG_ROOT/Applications"
DMG="$OUT_DIR/grace-agent-macos-$ARCH.dmg"
echo "building macOS disk image $DMG (version $VERSION)"
hdiutil create -volname "Grace" -srcfolder "$DMG_ROOT" -ov -format UDZO "$DMG" >/dev/null
hdiutil verify "$DMG" >/dev/null

MOUNT="$WORK/mnt"
mkdir -p "$MOUNT"
hdiutil attach "$DMG" -nobrowse -readonly -mountpoint "$MOUNT" >/dev/null
if [ ! -d "$MOUNT/Grace.app" ]; then
    echo "package-macos.sh: dmg verification failed: Grace.app missing" >&2
    exit 1
fi
if [ ! -L "$MOUNT/Applications" ]; then
    echo "package-macos.sh: dmg verification failed: Applications shortcut missing" >&2
    exit 1
fi
codesign --verify --deep --strict "$MOUNT/Grace.app"
"$MOUNT/Grace.app/Contents/MacOS/grace-agent" --version >/dev/null
hdiutil detach "$MOUNT" >/dev/null
MOUNT=""

# Installer package that puts Grace.app into /Applications.
PKG_ROOT="$WORK/pkgroot"
mkdir -p "$PKG_ROOT/Applications"
cp -R "$APP" "$PKG_ROOT/Applications/Grace.app"
PKG="$OUT_DIR/grace-agent-macos-$ARCH.pkg"
echo "building macOS installer package $PKG (version $VERSION)"
pkgbuild \
    --root "$PKG_ROOT" \
    --identifier dev.moamal.grace \
    --version "$VERSION" \
    --install-location / \
    "$PKG"
if ! pkgutil --payload-files "$PKG" | grep -q 'Applications/Grace.app/Contents/MacOS/grace-agent'; then
    echo "package-macos.sh: pkg verification failed: Grace.app payload missing" >&2
    exit 1
fi

echo "built macOS assets:"
ls -lh "$DMG" "$PKG"
