# Hy-MT3 Subtitle Translator (IINA Plugin)

Translate the current subtitle in IINA with **Tencent Hy-MT3-7B** running on your own machine. Subtitle text never leaves the computer: plugin → local llama.cpp HTTP server → local model.

## How it works

```
IINA plugin (JavaScript)
  ├─ reads the current subtitle track (external SRT/ASS, or ffmpeg export for embedded subs)
  ├─ parses timings and builds batch translation prompts
  └─ POST http://127.0.0.1:9931/v1/chat/completions
          └─ llama-server + Hy-MT3-7B GGUF (local)
```

The translation is written to an SRT/ASS file **next to the video, using the video's exact base name** (`movie.mkv` → `movie.srt`; bilingual is also `movie.srt`) and loaded immediately as a new subtitle track. The original track is kept and can be restored from the menu. If a same-named file already exists, the plugin **asks for confirmation before overwriting** — choosing Cancel skips translation and leaves the existing file untouched; confirming moves the old subtitle to the Trash (recoverable) before writing the new one.

The plugin **does not cache translations**: every run calls the local model again, so stale entries that echoed the source text can never produce two English lines in bilingual mode.

## Requirements

- IINA 1.3.2+ (1.5.x recommended)
- `llama.cpp`: `brew install llama.cpp`
- `huggingface_hub`: `pip install -U huggingface_hub` (first-time model download)
- `ffmpeg`: `brew install ffmpeg` (needed for embedded subtitles; the plugin auto-detects `/opt/homebrew/bin/ffmpeg`, `/usr/local/bin/ffmpeg`, `/usr/bin/ffmpeg`, or you can set the full path in preferences)
- Memory: Q8_0 weights are about 8.73 GB; roughly 14 GB available RAM is recommended. The default llama.cpp backend uses Metal GPU acceleration on Apple Silicon (`-ngl all`) with no extra setup.

Official GGUF builds: `Hy-MT3-7B-IQ2.gguf` (3.87 GB), `Hy-MT3-7B-Q4_K_M.gguf` (5.15 GB), `Hy-MT3-7B-Q8_0.gguf` (8.73 GB). Q8_0 is the default (`tencent/Hy-MT3-7B-GGUF:Q8_0`).

## Install

### Option A: `.iinaplgz` package

Double-click the current `HyMTSubtitle.iinaplugin-<version>.iinaplgz` (e.g. `1.0.36`), or open it with IINA. IINA unpacks and installs it automatically. Restart IINA and enable the plugin in Preferences → Plugins.

To rebuild the package:

```bash
# Run from anywhere (recommended): builds the version from Info.json, then
# moves older packages to the Trash so only the latest remains
scripts/build.sh

# Or use IINA's official tool directly (does not clean up old packages)
/Applications/IINA.app/Contents/MacOS/iina-plugin pack HyMTSubtitle.iinaplugin
# outputs HyMTSubtitle.iinaplugin-<version from Info.json>.iinaplgz
```

### Option B: development sync install

```bash
./scripts/install-plugin.sh
```

It copies the plugin files into `~/Library/Application Support/com.colliderli.iina/plugins/com.fair.iina.hymt-subtitle.iinaplugin/` (IINA identifies plugins by the identifier in Info.json; the old script's symlink folder name was wrong and is now corrected and cleaned up). Restart IINA, then enable the plugin and its permissions (network, file system, OSD, alerts) in Preferences → Plugins.

## Start the local model server

```bash
./scripts/start-hy-mt3-7b.sh
```

On first run it downloads `tencent/Hy-MT3-7B-GGUF/Hy-MT3-7B-Q8_0.gguf` (~8.7 GB). During the download the IINA OSD shows `下载模型 45% 3.9/8.7GB 12.3MB/s 剩余 6分` (percentage, downloaded/total, speed and ETA); a failed download pops the real error immediately. Once the server listens on `127.0.0.1:9931`, the plugin is ready. The startup script records the IINA process and **stops this translation backend within about 2 seconds after IINA exits**. If no IINA process is found at startup, the server keeps running until you stop it manually.

Environment overrides:

| Variable | Default | Meaning |
| --- | --- | --- |
| `HYMT_GGUF_FILE` | `Hy-MT3-7B-Q8_0.gguf` | Try `Hy-MT3-7B-IQ2.gguf` or `Hy-MT3-7B-Q4_K_M.gguf` |
| `HYMT_MODEL_DIR` | `~/.cache/hymt-7b` | Model directory |
| `HYMT_PORT` | `9931` | Port; update the plugin preference if changed |
| `HYMT_CTX` | `8192` | Context length |
| `HYMT_NGL` | `all` | GPU layers; `0` for CPU only |
| `HYMT_FLASH_ATTN` | `on` | Set `off` if your build has issues |

Equivalent manual command:

```bash
llama-server -m ~/.cache/hymt-7b/Hy-MT3-7B-Q8_0.gguf \
  --host 127.0.0.1 --port 9931 --alias hy-mt3-7b \
  -c 8192 --temp 0.7 --top-p 0.6 --top-k 20 --repeat-penalty 1.05
```

### Optional: use the original safetensors model

If you want the exact `tencent/Hy-MT3-7B` weights from the model card instead of a GGUF quantization:

```bash
python3 -m pip install -U 'transformers>=5.6.0' accelerate torch
./scripts/start-hy-mt3-7b-transformers.sh
```

This backend listens on `http://127.0.0.1:9932/v1/chat/completions`; point the plugin preference at that URL. The original BF16 weights are about 14 GB and are downloaded from Hugging Face on first run. On Apple Silicon the GGUF backend is usually lighter and starts faster.

The transformers backend automatically uses **PyTorch MPS** on Apple Silicon (`device_map="mps"`) and logs `Backend: device_map=mps dtype=bfloat16`. Override with `HYMT_DEVICE_MAP=cpu` to force CPU, or `HYMT_DTYPE=float16` if bfloat16 is unsupported.

## Usage

1. On each translation the plugin checks the local service. If it is not running, the plugin starts it **silently in the background (no Terminal window)** and waits until the model is ready; no manual start is needed (disable this in preferences if you prefer). The first run downloads a ~8.7 GB model: the on-screen OSD shows live percentage, downloaded/total, speed and remaining time, and a failed download reports the real error at once. Backend logs go to `hy-mt3-backend.log` in the plugin data folder (the **Check local service** notice shows the full path), useful if startup fails. **There is no manual start menu** — the backend is fully on-demand: it is stopped immediately after every translation (success or failure) to release ~8.7 GB of memory, and relaunched on the next translation. It also stops when IINA exits.
2. Open a video in IINA and select the subtitle track to translate.
3. Choose **Plugin → Hy-MT3 Subtitle Translator → Translate current subtitle**, or **Translate current subtitle (bilingual)** for dual-language output.
4. During translation the on-screen OSD shows `翻译中 45% 90/200 行 3.2行/s 剩余 12秒` (percentage, translated/total lines, average speed and estimated time remaining, no ASCII bar), while a separate card overlays the top-right with a real progress bar. Both hide automatically when translation finishes or fails. The same information is written to the plugin console. Progress is counted in **merged non-empty sentences** (one per subtitle block). The OSD text and the progress card can be toggled independently in preferences.
5. The subtitle is written next to the video with the video's exact name (e.g. `movie.srt`) and loaded immediately as a new track. Its name in IINA's Subtitle → Subtitle Track menu comes from the **Translated track name** preference (default `Hy-MT3 译文`). Use **Restore original track** to switch back. Translating again first asks whether to overwrite the existing same-named file. IINA cannot directly overwrite an existing file on a real path, so after confirmation the old subtitle is moved to the Trash (recoverable) before the new file is written.

Each subtitle block is **merged into a single line before translation**: text split across several lines in one cue (SRT text lines or ASS `\N` hard breaks) becomes one sentence for the model, and the original and translated texts each occupy one line. In bilingual mode a cue is simply one original line + one translated line (switchable to translation-first); the output uses the video's exact name (e.g. `movie.srt`).

Styling tags (`<i>`, `{\i1}`, etc.) are **never sent to the model** — they are stripped before translation and the original tags are re-applied to the translated text afterwards. The model cannot rewrite or drop a tag it never sees, so the output never contains leftover `⟦0⟩` / `⟦0⟩` placeholders, and a cross-line `<i>…</i>` correctly wraps the whole sentence. Turn this off with **Keep subtitle tags** in preferences.

### Progress in the Mac Dynamic Island

The IINA plugin cannot create a system Live Activity by itself. `HyMTLiveActivity/` is a native SwiftUI helper (app + widget extension) that uses ActivityKit to show progress in the Dynamic Island / menu bar. ActivityKit on the Mac starts at **macOS 27.3**, so Xcode 27.3+ is required:

```bash
cd HyMTLiveActivity
./build.sh
# copy dist/HyMTProgressBridge.app to /Applications and launch it once
# allow it under System Settings → Menu Bar → Live Activities
```

Then enable **Show progress in Mac Dynamic Island** in the plugin preferences. The helper listens on `127.0.0.1:9934` for start/update/end events. If it is missing, unauthorized, or cannot be built with a beta SDK, the plugin silently falls back to the in-player OSD. Use **Launch at login** in the helper's menu bar item to start it automatically.

Other menu items: **Check local service**. The backend is on-demand, so seeing it stopped when idle is normal; it starts automatically when you translate.

Backend lifecycle: **start on translation → stop immediately after translation to free memory → relaunch on next translation**. No multi-GB model stays resident while you just watch videos without translating.

## Preferences

| Setting | Default | Meaning |
| --- | --- | --- |
| Endpoint | `http://127.0.0.1:9931/v1/chat/completions` | llama-server OpenAI-compatible endpoint |
| ffmpeg path | empty (auto-detect) | For embedded subtitles; set the full path such as `/opt/homebrew/bin/ffmpeg` if auto-detection fails |
| Model alias | `hy-mt3-7b` | Must match `--alias` in the start script |
| Source language | `auto` | Auto-detect; full language names also accepted |
| Target language | `中文` | Use full names, e.g. `英语`, `日语`, `繁體中文` |
| Translated track name | `Hy-MT3 译文` | Name shown for the translated track in IINA's Subtitle → Subtitle Track menu; leave empty to use the filename |
| Auto-start backend | on | If the backend is down when translating, start it automatically and wait until ready |
| Show translation progress | on | Show an OSD text with percentage, done/total lines, average speed and ETA (e.g. "翻译中 45% 90/200 行 3.2行/s 剩余 12秒", no ASCII bar); when off, only start/finish notices remain. The real progress bar is on the top-right card |
| Show progress card on video | on | Overlay a progress card on the top-right of the video; auto-hidden when translation finishes or fails |
| Show progress in Mac Dynamic Island | off | Requires the native helper; pushes a system Live Activity and falls back to OSD when unavailable |
| Dynamic Island helper URL | `http://127.0.0.1:9934` | Loopback endpoint of the helper; normally unchanged |
| Bilingual by default | off | When on, even the regular translate item produces bilingual output; the bilingual menu item forces it on for one run |
| Bilingual order | Original first | Either `Original first` or `Translation first` |
| Batch size | `12` | Larger values mean fewer requests but more context usage |
| Concurrency | `4` | Batches sent to the model at once. The backend exposes 4 slots by default; measured ~3x faster than serial (2.4 → 7.4 lines/s). Raising this also requires raising the backend `--parallel`, otherwise extra requests just queue up |
| Max tokens | `1024` | Output cap per request |
| Sampling | `0.7 / 0.6 / 20 / 1.05` | Official recommended values |
| Keep subtitle tags | on | Strip `<i>`, `{\...}` and other tags before translation, then re-apply the original tags to the result; off translates tags as plain text |

Preferences use IINA's default behavior: they are saved when you close the settings window, and read back on the next launch.

Prompts follow the model card instruction: “Translate the following text into {target}. Note that you should only output the translated result without any additional explanation”. The plugin requires one output line per input line and retries once if the count is wrong.

**No cache**: every translation calls the local model again and writes the output next to the video. Stale cached source text can no longer produce two English lines, and there is nothing to clear manually.

Each line is submitted with a `【number】` marker to enforce one-to-one alignment. If the model merges adjacent subtitle lines into fewer output lines (the other root cause of duplicated English lines), the batch is automatically split in half and retried instead of falling back to the source text.

## Known limitations

- Only text subtitles (SRT/ASS) are supported; bitmap subtitles such as PGS/VOBSUB cannot be translated.
- Embedded subtitles are exported to SRT with ffmpeg, so ASS styling is lost. External ASS keeps its style tags.
- 7B inference takes time on long subtitles; 4-way concurrency is on by default. For long videos, increase both batch size and concurrency (concurrency is capped by the backend `--parallel` slot count; extra requests queue up).
- Tags are stripped before translation and re-applied from the source, so no `⟦0⟩` placeholder can leak into the output.

## Tests

```bash
node tests/test.js           # parsing, prompts, retry, progress formatting
node tests/test-main.js      # full flow with a mocked IINA environment, including Live Activity pushes
node tests/test-heartbeat.js # progress and subtitle-loading OSD heartbeats stay alive, then stop
node tests/test-download.js  # model download progress display and fast failure
```

Model weights are distributed under Tencent Hy-MT3's Apache-2.0 license; this plugin is distributed separately from the weights.


## Donate

If this project helps you, feel free to buy me a coffee:

<a href="assets/tip.JPG"><img src="assets/tip.JPG" width="240" alt="WeChat tip QR code" /></a>
