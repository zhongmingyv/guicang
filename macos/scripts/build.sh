#!/bin/bash
# 从项目目录构建本机测试版。正式发布需要另做 Developer ID 签名和公证。
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  echo "请在 Apple Silicon Mac 上构建归仓测试版。" >&2
  exit 1
fi
node -e 'if (process.arch !== "arm64" || process.platform !== "darwin" || !process.versions.node.startsWith("22.") || +process.versions.node.split(".")[1] < 13) throw new Error("请使用 arm64 Node 22.13 或更高的 22.x 版本")'
ROOT="$PWD"
# 版本号只在 Updater.cs 里改一处，Mac 版跟着用。
VERSION="$(sed -n 's/.*const string Current = "\([0-9][0-9.]*\)".*/\1/p' Updater.cs)"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "没能从 Updater.cs 读出版本号。" >&2
  exit 1
fi
mkdir -p "$ROOT/dist"
TEMP="$(mktemp -d "${TMPDIR:-/tmp}/guicang-mac.XXXXXXXX")"
IMAGE="$TEMP/image"
APP="$IMAGE/归仓.app"
CONTENTS="$APP/Contents"
RUNTIME="$CONTENTS/Resources/runtime"
ICONSET="$TEMP/Guicang.iconset"
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Helpers" "$CONTENTS/Resources" "$ICONSET"
swift build --package-path macos --configuration release
BIN="$(swift build --package-path macos --configuration release --show-bin-path)"
cp macos/Info.plist "$CONTENTS/Info.plist"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$CONTENTS/Info.plist"
plutil -replace CFBundleVersion -string "$VERSION" "$CONTENTS/Info.plist"
plutil -lint "$CONTENTS/Info.plist"
cp "$BIN/Guicang" "$CONTENTS/MacOS/Guicang"
cp "$BIN/GuicangOCR" "$CONTENTS/Helpers/ocr-macos"
cp "$(node -p 'process.execPath')" "$CONTENTS/Helpers/node"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" guicang.png --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size*2))" "$((size*2))" guicang.png --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$CONTENTS/Resources/Guicang.icns"

node macos/scripts/stage.mjs "$RUNTIME"
(cd "$RUNTIME" && npm ci --omit=dev --ignore-scripts --no-bin-links --no-audit --no-fund)
ln -s ../../Helpers/ocr-macos "$RUNTIME/ocr-macos"
for tool in "$CONTENTS/Helpers/node" "$CONTENTS/Helpers/ocr-macos"; do
  lipo "$tool" -verify_arch arm64
  codesign --force --sign - --timestamp=none "$tool"
done
lipo "$CONTENTS/MacOS/Guicang" -verify_arch arm64
codesign --force --sign - --timestamp=none "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
node macos/scripts/smoke.mjs "$APP"
codesign --verify --deep --strict "$APP"
ln -s /Applications "$IMAGE/Applications"
hdiutil create -quiet -volname 归仓 -srcfolder "$IMAGE" -format UDZO "$TEMP/Guicang.dmg"
hdiutil verify "$TEMP/Guicang.dmg"
cp "$TEMP/Guicang.dmg" "$ROOT/dist/guicang-mac-${VERSION}.dmg"
echo "已生成 dist/guicang-mac-${VERSION}.dmg（版本 ${VERSION}）。"
