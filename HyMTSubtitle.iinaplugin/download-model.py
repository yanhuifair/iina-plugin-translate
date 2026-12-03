#!/usr/bin/env python3
"""Download a Hugging Face GGUF model and report byte-level progress.

This is a thin wrapper around huggingface_hub.hf_hub_download. It injects a
custom tqdm class so every progress tick is written as JSON to the status file
named by HYMT_DOWNLOAD_STATUS. The IINA plugin polls that file while waiting
for the local server, so a multi-GB first download shows real progress instead
of a silent "waiting for service" line.

Usage: download-model.py <repo_id> <filename> <local_dir>

The status file is rewritten atomically (write .tmp then os.replace) so the
plugin never reads a half-written JSON document. xet is disabled to keep the
download on the classic HTTP path where tqdm_class is honored.
"""
import json
import os
import sys
import time

# Must be set before huggingface_hub is imported.
os.environ["HF_HUB_DISABLE_XET"] = "1"


def main():
    if len(sys.argv) < 4:
        sys.stderr.write("usage: download-model.py <repo_id> <filename> <local_dir>\n")
        return 2
    repo_id, filename, local_dir = sys.argv[1], sys.argv[2], sys.argv[3]
    status_path = os.environ.get("HYMT_DOWNLOAD_STATUS", "")

    state = {
        "phase": "downloading",
        "done": 0,
        "total": 0,
        "speed": 0,
        "ts": int(time.time() * 1000),
    }

    def publish():
        if not status_path:
            return
        state["ts"] = int(time.time() * 1000)
        try:
            tmp = status_path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as handle:
                json.dump(state, handle)
            os.replace(tmp, status_path)
        except OSError:
            # Reporting is cosmetic; a bad path must never abort the download.
            pass

    publish()

    try:
        from huggingface_hub import hf_hub_download
        from tqdm import tqdm
    except Exception as exc:  # noqa: BLE001 - report and fall back to CLI
        state["phase"] = "error"
        state["error"] = "import failed: " + str(exc)
        publish()
        sys.stderr.write("huggingface_hub/tqdm import failed: " + str(exc) + "\n")
        return 1

    # Keep tqdm counting bytes but send its bar to /dev/null; we only need the
    # counters for the status file.
    devnull = open(os.devnull, "w")
    last_publish = [0.0]

    class StatusTqdm(tqdm):
        def __init__(self, *args, **kwargs):
            kwargs["file"] = devnull
            super().__init__(*args, **kwargs)
            if self.total:
                state["total"] = int(self.total)
            publish()

        def update(self, n=1):
            result = super().update(n)
            state["done"] = int(self.n)
            if self.total:
                state["total"] = int(self.total)
            # tqdm's rate is bytes/second here (unit_scale is set by huggingface_hub).
            rate = self.format_dict.get("rate") or 0
            state["speed"] = int(rate) if isinstance(rate, (int, float)) else 0
            now = time.monotonic()
            if now - last_publish[0] >= 0.4:
                last_publish[0] = now
                publish()
            return result

        def close(self):
            state["done"] = int(self.n)
            publish()
            return super().close()

    try:
        hf_hub_download(
            repo_id=repo_id,
            filename=filename,
            local_dir=local_dir,
            tqdm_class=StatusTqdm,
        )
        state["phase"] = "done"
        if state["total"]:
            state["done"] = state["total"]
        publish()
        return 0
    except Exception as exc:  # noqa: BLE001 - any failure is reported to plugin
        state["phase"] = "error"
        state["error"] = str(exc)[:300]
        publish()
        sys.stderr.write("download failed: " + str(exc) + "\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
