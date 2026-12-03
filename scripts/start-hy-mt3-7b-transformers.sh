#!/bin/bash
# Alternative backend: load the original tencent/Hy-MT3-7B safetensors weights
# with transformers, exposing the same OpenAI-compatible endpoint on port 9932.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if ! python3 -c 'import transformers, torch, accelerate' >/dev/null 2>&1; then
  echo "Missing Python packages. Install them first:" >&2
  echo "  python3 -m pip install -U 'transformers>=5.6.0' accelerate torch" >&2
  exit 1
fi

echo "Endpoint: http://127.0.0.1:${HYMT_TF_PORT:-9932}/v1/chat/completions"
echo "Device: ${HYMT_DEVICE_MAP:-auto} (Apple Silicon uses MPS automatically when available)"
echo "Remember to update the plugin preference endpoint to the port above."
exec python3 "$ROOT/server/transformers_server.py"
