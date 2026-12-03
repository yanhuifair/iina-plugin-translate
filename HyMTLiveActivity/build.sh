#!/bin/bash
# Build the native Live Activity bridge. Requires macOS 27.3+ SDK (Xcode 27.3+)
# because ActivityKit on macOS is available from 27.3.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PROJECT="$ROOT/HyMTLiveActivity.xcodeproj"
DERIVED="$ROOT/.build"
DIST="$ROOT/dist"

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "error: xcodegen is required (brew install xcodegen)" >&2
  exit 1
fi

echo "==> generating Xcode project"
xcodegen generate --spec "$ROOT/project.yml" --project "$ROOT"

echo "==> building HyMTProgressBridge"
xcodebuild \
  -project "$PROJECT" \
  -scheme HyMTProgressBridge \
  -configuration Release \
  -destination "platform=macOS" \
  -derivedDataPath "$DERIVED" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGN_IDENTITY=- \
  build

mkdir -p "$DIST"
rm -rf "$DIST/HyMTProgressBridge.app"
cp -R "$DERIVED/Build/Products/Release/HyMTProgressBridge.app" "$DIST/HyMTProgressBridge.app"

echo "==> done: $DIST/HyMTProgressBridge.app"
echo "    copy it to /Applications and launch it once."
