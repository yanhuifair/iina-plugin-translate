#!/bin/bash
# Start a local llama.cpp server for Tencent Hy-MT3-7B.
# Launched on demand by the IINA plugin (detached, no Terminal window).
# The IINA plugin talks to http://127.0.0.1:9931/v1/chat/completions by default.
# A watchdog stops this server when IINA exits; the plugin also stops it after
# each translation via HYMT_PID_FILE.

set -euo pipefail

# IINA launches this script through a detached shell with a minimal
# environment: HOME and PATH are often unset. Provide safe fallbacks before
# they are referenced, otherwise `set -u` aborts immediately.
export HOME="${HOME:-$(/usr/bin/id -un >/dev/null 2>&1 && eval echo "~$(/usr/bin/id -un)" || /usr/bin/printf '%s' /tmp)}"
export PATH="${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}:/opt/homebrew/bin:/usr/local/bin"

MODEL_DIR="${HYMT_MODEL_DIR:-$HOME/.cache/hymt-7b}"
GGUF_FILE="${HYMT_GGUF_FILE:-Hy-MT3-7B-Q8_0.gguf}"     # IQ2 / Q4_K_M / Q8_0
PORT="${HYMT_PORT:-9931}"
CTX="${HYMT_CTX:-8192}"
NGL="${HYMT_NGL:-all}"                                  # set to 0 for CPU only
FLASH_ATTN="${HYMT_FLASH_ATTN:-on}"
PARALLEL="${HYMT_PARALLEL:-4}"                           # slots for concurrent batches
PID_FILE="${HYMT_PID_FILE:-}"                            # optional: let the plugin stop this server
MODEL_PATH="$MODEL_DIR/$GGUF_FILE"
IINA_PID="${HYMT_IINA_PID:-$(pgrep -x IINA 2>/dev/null | head -n 1 || true)}"

if ! command -v llama-server >/dev/null 2>&1; then
  echo "llama-server not found. Install llama.cpp first, e.g. brew install llama.cpp" >&2
  echo "See hy-mt3-backend.log in the plugin data folder for details." >&2
  exit 1
fi

if [ ! -f "$MODEL_PATH" ]; then
  if ! command -v hf >/dev/null 2>&1; then
    echo "hf CLI not found. Install huggingface_hub first, e.g. pip install -U huggingface_hub" >&2
    echo "See hy-mt3-backend.log in the plugin data folder for details." >&2
    exit 1
  fi
  mkdir -p "$MODEL_DIR"
  echo "Downloading tencent/Hy-MT3-7B-GGUF/$GGUF_FILE ..."
  # Prefer the bundled wrapper: it writes byte-level progress to
  # $HYMT_DOWNLOAD_STATUS so the IINA plugin can show a live download bar.
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  WRAPPER="$SCRIPT_DIR/download-model.py"
  HF_PATH="$(command -v hf || true)"
  HF_PYTHON="$(head -n 1 "$HF_PATH" 2>/dev/null | sed 's/^#!//' || true)"
  PYTHON_BIN="${HYMT_PYTHON:-${HF_PYTHON:-$(command -v python3 || true)}}"
  if [ -n "$PYTHON_BIN" ] && [ -f "$WRAPPER" ] && "$PYTHON_BIN" -c 'import huggingface_hub' >/dev/null 2>&1; then
    "$PYTHON_BIN" "$WRAPPER" tencent/Hy-MT3-7B-GGUF "$GGUF_FILE" "$MODEL_DIR"
  else
    echo "Progress wrapper unavailable; falling back to hf download." >&2
    hf download tencent/Hy-MT3-7B-GGUF "$GGUF_FILE" --local-dir "$MODEL_DIR"
  fi
fi

echo "Loading $MODEL_PATH"
echo "OpenAI-compatible endpoint: http://127.0.0.1:$PORT/v1/chat/completions"
echo "Backend running in the background. It stops after translation or when IINA exits."

llama-server \
  -m "$MODEL_PATH" \
  --host 127.0.0.1 \
  --port "$PORT" \
  --alias hy-mt3-7b \
  --ctx-size "$CTX" \
  --parallel "$PARALLEL" \
  --n-predict 1024 \
  --temp 0.7 \
  --top-p 0.6 \
  --top-k 20 \
  --repeat-penalty 1.05 \
  --flash-attn "$FLASH_ATTN" \
  --n-gpu-layers "$NGL" &
SERVER_PID=$!
WATCHDOG_PID=""
if [ -n "$PID_FILE" ]; then
  /usr/bin/printf '%s' "$SERVER_PID" > "$PID_FILE" 2>/dev/null || true
fi

cleanup() {
  trap - EXIT INT TERM HUP
  if [ -n "$PID_FILE" ]; then
    /bin/rm -f "$PID_FILE" 2>/dev/null || true
  fi
  if [ -n "$WATCHDOG_PID" ] && kill -0 "$WATCHDOG_PID" 2>/dev/null; then
    kill "$WATCHDOG_PID" 2>/dev/null || true
  fi
  if kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if [ -n "$IINA_PID" ]; then
  (
    while kill -0 "$IINA_PID" 2>/dev/null; do
      kill -0 "$SERVER_PID" 2>/dev/null || exit 0
      sleep 2
    done
    echo "IINA exited; stopping the translation backend."
    kill "$SERVER_PID" 2>/dev/null || true
  ) &
  WATCHDOG_PID=$!
  echo "Will stop this server automatically when IINA (pid $IINA_PID) exits."
else
  echo "IINA process not detected; the server will keep running until you stop it."
fi

if wait "$SERVER_PID"; then
  STATUS=0
else
  STATUS=$?
fi
exit "$STATUS"
