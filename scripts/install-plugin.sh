#!/bin/bash
# Sync the plugin into IINA's plugin folder.
#
# IINA installs by identifier, not by the bundle folder name: the live folder
# is com.fair.iina.hymt-subtitle.iinaplugin. Earlier versions of this script
# symlinked to "HyMTSubtitle.iinaplugin", which created a second, wrong plugin
# folder. Copy the files instead so the running plugin is updated in place.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLUGIN="$ROOT/HyMTSubtitle.iinaplugin"
TARGET_DIR="$HOME/Library/Application Support/com.colliderli.iina/plugins"
TARGET="$TARGET_DIR/com.fair.iina.hymt-subtitle.iinaplugin"

if [ ! -d "$PLUGIN" ]; then
  echo "Plugin folder not found: $PLUGIN" >&2
  exit 1
fi

# Remove a stale symlink/wrong-name folder left by older script versions.
if [ -L "$TARGET_DIR/HyMTSubtitle.iinaplugin" ]; then
  /bin/rm -f "$TARGET_DIR/HyMTSubtitle.iinaplugin"
  echo "Removed stale symlink: $TARGET_DIR/HyMTSubtitle.iinaplugin"
fi

mkdir -p "$TARGET"
# Copy contents (not the wrapping folder) so Info.json sits directly in TARGET.
( cd "$PLUGIN" && /usr/bin/tar -cf - . ) | ( cd "$TARGET" && /usr/bin/tar -xf - )
echo "Synced plugin files to: $TARGET"

# Verify every file matches the source.
if diff -rq "$PLUGIN" "$TARGET" >/dev/null 2>&1; then
  echo "Verified: installed files match the source tree."
else
  echo "Warning: installed files differ from the source tree." >&2
fi

echo "Restart IINA to load the updated plugin."
