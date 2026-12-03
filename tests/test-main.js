// Smoke test for the real plugin entry with a mocked IINA environment.
const assert = require("assert");
const path = require("path");

const pluginDir = path.join(__dirname, "..", "HyMTSubtitle.iinaplugin");
const defaults = {
  endpoint: "http://127.0.0.1:9931/v1/chat/completions",
  model: "hy-mt3-7b",
  sourceLang: "auto",
  targetLang: "中文",
  subtitleTrackName: "Hy-MT3 译文",
  batchSize: 10,
  maxTokens: 1024,
  temperature: 0.7,
  topP: 0.6,
  topK: 20,
  repeatPenalty: 1.05,
  ffmpegPath: "",
  autoStartBackend: true,
  showProgress: true,
  showOverlayProgress: true,
  liveActivity: false,
  liveActivityUrl: "http://127.0.0.1:9934",
  bilingual: false,
  bilingualOrder: "original-first",
  keepTags: true
};

const files = new Map();
files.set("@sub/1", "1\n00:00:01,000 --> 00:00:03,000\nHello world.\n");
const scriptPath = path.join(pluginDir, "start-server.command");
files.set(scriptPath, "");
const osds = [];
const alerts = [];
const overwriteDialogs = [];
const loaded = [];
const trashed = [];
const legacyLoaded = [];
const subAddCalls = [];
let failSubAdd = false;
let failTrash = false;
const opened = [];
const execCalls = [];
const liveRoutes = [];
const overlayCalls = [];
const items = [];
let selectedSubtitleId = 1;
let requests = 0;
let healthCalls = 0;
let overwriteAnswer = true;
let downloadStatus = null;
const downloadStatusPath = "/mock@data/hy-mt3-download.json";
const pidPath = "/mock@data/hy-mt3-server.pid";

global.__require__ = function (file) {
  return { path: path.join(pluginDir, file) };
};

global.iina = {
  console: { log() {}, warn() {}, error() {} },
  core: {
    osd(message) { osds.push(message); },
    subtitle: {
      get id() { return selectedSubtitleId; },
      set id(value) { selectedSubtitleId = value; },
      tracks: [],
      loadTrack(url) { loaded.push(url); legacyLoaded.push(url); }
    }
  },
  event: { on() {} },
  overlay: {
    simpleMode() { overlayCalls.push("simpleMode"); },
    setStyle() { overlayCalls.push("setStyle"); },
    setClickable() {},
    setContent(html) { overlayCalls.push("content:" + html); },
    show() { overlayCalls.push("show"); },
    hide() { overlayCalls.push("hide"); }
  },
  file: {
    exists(p) { return files.has(p); },
    read(p) { return p === downloadStatusPath && downloadStatus !== null ? downloadStatus : files.get(p); },
    write(p, content) {
      // Match IINA: overwriting a real path throws unless it was trashed first.
      if (!/@(tmp|data)\//.test(p) && files.has(p)) {
        throw new Error("Cannot overwrite existing file at " + p +
          ". Overwriting is only supported for @tmp and @data files.");
      }
      files.set(p, content);
    },
    trash(p) {
      if (failTrash) throw new Error("trash denied");
      trashed.push(p);
      files.delete(p);
    },
    delete(p) { files.delete(p); },
    remove(p) { files.delete(p); }
  },
  http: {
    post(url, options) {
      if (String(url).indexOf("http://127.0.0.1:9934/") === 0) {
        liveRoutes.push("/" + String(url).split("/").pop());
        return Promise.resolve({ statusCode: 200 });
      }
      requests += 1;
      const prompt = options.data.messages[0].content;
      const parts = prompt.split("\n\n");
      const lines = parts[parts.length - 1]
        .split("\n")
        .filter((line) => /^【\d+】/.test(line))
        .map((line) => line.replace(/^【\d+】\s*/, ""));
      return Promise.resolve({
        statusCode: 200,
        data: {
          choices: [{
            message: { content: lines.map((line, i) => "【" + (i + 1) + "】译:" + line).join("\n") }
          }]
        }
      });
    },
    get(url) {
      if (String(url).indexOf("/health") >= 0) {
        healthCalls += 1;
        if (healthCalls <= 4) {
          // While the model is downloading, health is still down; the plugin
          // should show the download progress instead of "waiting for service".
          downloadStatus = JSON.stringify({
            phase: "downloading",
            done: 3.9 * 1024 * 1024 * 1024,
            total: 8.7 * 1024 * 1024 * 1024,
            speed: 12.3 * 1024 * 1024,
            ts: Date.now()
          });
          return Promise.reject({ status: -1, error: "Connection refused" });
        }
        downloadStatus = null;
        return Promise.resolve({ statusCode: 200 });
      }
      return Promise.reject({ status: -1, error: "Connection refused" });
    }
  },
  menu: {
    item(title, action, options) { return { title, action, options }; },
    separator() { return { separator: true }; },
    addItem(item) { items.push(item); }
  },
  mpv: {
    getNative() {
      const tracks = [{ id: 1, type: "sub", title: "English", "external-filename": "/tmp/movie.eng.srt" }];
      for (let i = 0; i < loaded.length; i += 1) {
        const named = subAddCalls.find((call) => call[0] === loaded[i]);
        tracks.push({
          id: i + 2,
          type: "sub",
          title: named ? named[2] : "Translated",
          "external-filename": loaded[i]
        });
      }
      return tracks;
    },
    command(name, args) {
      if (name !== "sub-add") throw new Error("unexpected mpv command: " + name);
      if (failSubAdd) throw new Error("sub-add failed");
      subAddCalls.push(args);
      loaded.push(args[0]);
    },
    getString(name) { return name === "path" ? "/tmp/movie.mp4" : ""; }
  },
  preferences: { get(key) { return defaults[key]; } },
  utils: {
    resolvePath(p) { return p.charAt(0) === "@" ? "/mock" + p : p; },
    fileInPath() { return false; },
    ask(message) {
      if (String(message).indexOf("覆盖这个文件吗") >= 0) {
        overwriteDialogs.push(message);
        return overwriteAnswer;
      }
      alerts.push(message);
      return true;
    },
    open(target) { opened.push(target); return true; },
    exec(command, args) {
      execCalls.push({ command, args });
      // Simulate the bundled start script recording the server PID.
      if (command === "/bin/bash" && args[0] === "-c" && String(args[1]).indexOf("nohup") >= 0) {
        files.set(pidPath, "424242");
      }
      if (command.indexOf("ffmpeg") >= 0) {
        const dest = args[args.length - 1];
        files.set(dest, "1\n00:00:01,000 --> 00:00:03,000\nEmbedded line.\n");
      }
      return Promise.resolve({ status: 0, stdout: "", stderr: "" });
    }
  }
};

require(path.join(pluginDir, "main.js"));

assert(!items.some((item) => item.title === "启动本地模型服务"),
  "manual start-server menu item should be removed; backend is on demand only");
const translateItem = items.find((item) => item.title === "翻译当前字幕");
assert(translateItem, "translation menu item should be registered");
const bilingualItem = items.find((item) => item.title === "翻译当前字幕（双语）");
assert(bilingualItem, "bilingual translation menu item should be registered");
const checkItem = items.find((item) => item.title === "检查本地服务");
assert(checkItem, "check-service menu item should be registered");
assert(!items.some((item) => String(item.title).includes("缓存")), "cache menus should be gone");
assert.strictEqual(items.length, 5, "expected 4 menu items plus a separator");

checkItem.action();
translateItem.action();

setTimeout(() => {
  assert.deepStrictEqual(opened, [], "backend should start in background without opening a Terminal window");
  const backendLaunch = execCalls.find((call) => call.command === "/bin/bash" && call.args[0] === "-c" && String(call.args[1]).indexOf("nohup") >= 0);
  assert(backendLaunch, "backend script should be launched detached via nohup");
  assert(backendLaunch.args[1].includes(scriptPath), "nohup command should target the bundled start-server script");
  assert(backendLaunch.args[1].includes("2>&1"), "backend output should be redirected to a log file");
  assert(backendLaunch.args[1].includes("HYMT_PID_FILE"), "backend script should receive the PID file path");
  assert(execCalls.some((call) => call.command === "/bin/kill" && call.args[0] === "424242"),
    "backend should be killed after translation finishes to release memory");
  assert.strictEqual(files.get(pidPath), "", "PID file should be cleared after stopping the backend");
  assert.strictEqual(requests, 1);
  assert.strictEqual(loaded.length, 1, "translated subtitle should be loaded as a track");
  assert.strictEqual(legacyLoaded.length, 0,
    "custom track name should load via mpv sub-add, not IINA's unnamed loadTrack");
  assert.deepStrictEqual(subAddCalls[0], ["/tmp/movie.srt", "select", "Hy-MT3 译文"],
    "sub-add should pass the configured name as the track title");
  assert.strictEqual(
    iina.mpv.getNative().find((track) => track.id === 2).title,
    "Hy-MT3 译文",
    "IINA's subtitle menu reads the title set by sub-add"
  );
  assert.strictEqual(selectedSubtitleId, 2, "translated track should be selected");
  const output = files.get("/tmp/movie.srt");
  assert(output, "translated file should be written next to the video with its exact base name");
  assert(output.includes("译:Hello world."), "translated file should contain translated text");
  assert.strictEqual(overwriteDialogs.length, 0, "first translation should not prompt to overwrite");
  assert.strictEqual(trashed.length, 0, "first translation should not trash an existing file");
  assert(alerts.some((text) => text.includes("Connection refused")), "HTTP errors should be readable, not [object Object]");
  assert(!alerts.some((text) => text.includes("[object Object]")), "no opaque object errors");
  assert(osds.some((text) => text.includes("后台启动本地模型服务")), "backend should be auto-started on demand");
  assert(osds.some((text) => text.includes("下载模型 44%")), "download progress OSD should show percentage");
  assert(osds.some((text) => text.includes("3.90GB/8.70GB")), "download progress OSD should show done/total bytes");
  assert(osds.some((text) => text.includes("12.3MB/s")), "download progress OSD should show speed");
  assert(osds.some((text) => text.includes("剩余")), "download progress OSD should show ETA");
  assert(!osds.some((text) => text.includes("等待本地模型服务启动")),
    "download phase should not consume the server-wait timeout");
  assert(osds.some((text) => text.includes("翻译中 0%")), "translation should report initial progress");
  assert(osds.some((text) => text.includes("翻译中 100%")), "translation should report completion progress");
  const progressOsd = osds.find((text) => /翻译中 \d+% \d+\/\d+ 行/.test(text));
  assert(progressOsd, "OSD progress should show percentage plus done/total lines");
  assert(!osds.some((text) => /[█░]/.test(text)), "OSD progress should have no ASCII progress bar");
  assert.strictEqual(liveRoutes.length, 0, "Live Activity bridge should stay off by default");
  assert(overlayCalls.includes("show"), "in-player progress card should be shown");
  assert(overlayCalls.includes("hide"), "in-player progress card should be hidden after translation");
  assert(overlayCalls.some((c) => c.startsWith("content:") && c.includes("100%")), "card should render final progress");

  // Embedded subtitle path: no @sub track, so the plugin must locate ffmpeg
  // through an absolute candidate path and export with utils.exec.
  files.delete("@sub/1");
  selectedSubtitleId = 1;
  files.set("/opt/homebrew/bin/ffmpeg", "");
  translateItem.action();

  setTimeout(() => {
    assert.strictEqual(requests, 2, "embedded subtitle should trigger another translation");
    assert.strictEqual(overwriteDialogs.length, 1, "overwriting the existing same-named file should prompt");
    assert(overwriteDialogs[0].includes("/tmp/movie.srt"), "overwrite prompt should name the output file");
    assert(trashed.includes("/tmp/movie.srt"),
      "confirmed overwrite must trash the existing file before writing a real path");
    assert(alerts.length === 1, "trashing before overwrite should not raise an error dialog");
    const ffmpegCall = execCalls.find((call) => call.command === "/opt/homebrew/bin/ffmpeg");
    assert(ffmpegCall, "ffmpeg should be called once with an absolute path");
    assert.strictEqual(loaded.length, 2, "second translated track should be loaded");
    assert.strictEqual(alerts.length, 1, "no extra error dialogs expected");
    assert(![...files.keys()].some((p) => String(p).includes("hy-mt3-export-")),
      "temporary embedded-subtitle export should be removed after translation");

    const progressCount = osds.filter((text) => text.includes("翻译中")).length;
    defaults.showProgress = false;
    bilingualItem.action();
    setTimeout(() => {
      assert.strictEqual(requests, 3, "no cache: every translation must call the model");
      assert.strictEqual(
        osds.filter((text) => text.includes("翻译中")).length,
        progressCount,
        "progress OSD should respect the showProgress preference"
      );
      const bilingualOutput = files.get("/tmp/movie.srt");
      assert(bilingualOutput, "bilingual file should use the video's exact base name");
      assert(bilingualOutput.includes("Embedded line."), "bilingual output should include the original line");
      assert(bilingualOutput.includes("译:Embedded line."), "bilingual output should include the translated line");

      defaults.liveActivity = true;
      defaults.showProgress = true;
      translateItem.action();
      setTimeout(() => {
        assert.strictEqual(requests, 4, "enabling Live Activity must not skip the actual translation");
        assert(liveRoutes.includes("/start"), "Live Activity should be started");
        assert(liveRoutes.includes("/end"), "Live Activity should be ended");
        assert(liveRoutes.includes("/update"), "Live Activity should receive progress updates");
        const showsBefore = overlayCalls.filter((c) => c === "show").length;
        defaults.showOverlayProgress = false;
        translateItem.action();
        setTimeout(() => {
          assert.strictEqual(requests, 5, "translation works with the overlay card disabled");
          assert.strictEqual(
            overlayCalls.filter((c) => c === "show").length,
            showsBefore,
            "progress card should respect the showOverlayProgress preference"
          );
          // Declining the overwrite prompt cancels translation and leaves the
          // existing same-named file untouched.
          const dialogsBefore = overwriteDialogs.length;
          const requestsBefore = requests;
          const fileBefore = files.get("/tmp/movie.srt");
          overwriteAnswer = false;
          translateItem.action();
          setTimeout(() => {
            assert.strictEqual(overwriteDialogs.length, dialogsBefore + 1, "declining overwrite should still prompt");
            assert.strictEqual(requests, requestsBefore, "declining overwrite must skip the model call");
            assert.strictEqual(files.get("/tmp/movie.srt"), fileBefore, "declining overwrite must keep the file unchanged");
            assert(osds.some((text) => text.includes("已取消翻译")), "cancellation should be reported via OSD");

            // A blank name keeps mpv/IINA's default behavior (filename).
            overwriteAnswer = true;
            defaults.subtitleTrackName = "";
            const subAddBeforeBlank = subAddCalls.length;
            const alertsBeforeBlank = alerts.length;
            translateItem.action();
            setTimeout(() => {
              assert.strictEqual(subAddCalls.length, subAddBeforeBlank, "blank name should not call sub-add");
              assert.strictEqual(legacyLoaded.length, 1, "blank name should fall back to IINA loadTrack");
              assert.strictEqual(alerts.length, alertsBeforeBlank, "fallback should not raise an error dialog");

              // If mpv.command is unavailable or rejects, still load the track.
              defaults.subtitleTrackName = "自定义轨名";
              failSubAdd = true;
              translateItem.action();
              setTimeout(() => {
                assert.strictEqual(subAddCalls.length, subAddBeforeBlank, "failed sub-add must not be recorded");
                assert.strictEqual(legacyLoaded.length, 2, "failed sub-add should fall back to IINA loadTrack");
                assert.strictEqual(alerts.length, alertsBeforeBlank, "name failure should only warn, not alert");

                // If trashing the old file fails, report it clearly and leave
                // the existing subtitle untouched instead of a raw write error.
                const fileBeforeTrashFailure = files.get("/tmp/movie.srt");
                const alertsBeforeTrashFailure = alerts.length;
                failTrash = true;
                translateItem.action();
                setTimeout(() => {
                  assert.strictEqual(files.get("/tmp/movie.srt"), fileBeforeTrashFailure,
                    "failed trash must leave the existing subtitle file unchanged");
                  assert(alerts.length > alertsBeforeTrashFailure &&
                    alerts[alerts.length - 1].includes("无法把旧字幕移入废纸篓"),
                    "trash failure should be reported with a readable message");
                  console.log("Smoke test passed: no cache, exact video-named output, overwrite prompt + cancel, bilingual, progress toggles, overlay card, Live Activity bridge, subtitle track name + fallback, trash-before-overwrite.");
                }, 500);
              }, 500);
              }, 500);
            }, 500);
          }, 1500);
        }, 1500);
      }, 1500);
  }, 3600);
}, 3600);
