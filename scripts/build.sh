#!/bin/bash
# Build the IINA plugin package for the version in Info.json, then move older
# packages to the Trash so only the freshly built version remains.
# Run from anywhere:  scripts/build.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PLUGIN_DIR="$ROOT_DIR/HyMTSubtitle.iinaplugin"

VERSION="$(/usr/bin/sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$PLUGIN_DIR/Info.json" | head -1)"
if [ -z "$VERSION" ]; then
  echo "build.sh: cannot read version from Info.json" >&2
  exit 1
fi

PKG="$ROOT_DIR/HyMTSubtitle.iinaplugin-${VERSION}.iinaplgz"
rm -f "$PKG"
( cd "$PLUGIN_DIR" && zip -q -r "$PKG" start-server.command download-model.py preferences.html help.html main.js lib Info.json )
echo "Built: $(basename "$PKG")"

# Keep only the just-built package. Trash is used instead of rm so a cleanup
# is recoverable; if trash is unavailable, older packages are left untouched.
if command -v trash >/dev/null 2>&1; then
  shopt -s nullglob
  for old in "$ROOT_DIR"/HyMTSubtitle.iinaplugin-*.iinaplgz; do
    if [ "$old" = "$PKG" ]; then
      continue
    fi
    trash "$old" && echo "Trashed old package: $(basename "$old")"
  done
  shopt -u nullglob
else
  echo "build.sh: 'trash' CLI not found; older packages left in place." >&2
fi
