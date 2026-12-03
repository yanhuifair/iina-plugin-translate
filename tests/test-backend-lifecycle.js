// Verifies the backend is started on demand and stopped after each
// translation, and that a stopped backend can be launched again next time
// (i.e. backendStarting is reset, not left pointing at a dead process).
const assert = require("assert");
const path = require("path");

const pluginDir = path.join(__dirname, "..", "HyMTSubtitle.iinaplugin");
const scriptPath = path.join(pluginDir, "start-server.command");
const pidPath = "/life@data/hy-mt3-server.pid";
const defaults = {
  endpoint: "http://127.0.0.1:9931/v1/chat/completions",
  model: "hy-mt3-7b", targetLang: "中文", sourceLang: "auto",
  batchSize: 10, maxTokens: 1024, temperature: 0.7, topP: 0.6,
  topK: 20, repeatPenalty: 1.05, ffmpegPath: "", autoStartBackend: true,
  showProgress: false, showOverlayProgress: false, liveActivity: false,
  liveActivityUrl: "http://127.0.0.1:9934", bilingual: false,
  bilingualOrder: "original-first", keepTags: true
};

const files = new Map();
files.set("@sub/1", "1\n00:00:01,000 --> 00:00:03,000\nHello world.\n");
files.set(scriptPath, ""); // file.exists() must find the bundled start script
const execCalls = [];
const items = [];
let backendAlive = false;
let launchCount = 0;
let killCount = 0;

global.__require__ = function (file) { return { path: path.join(pluginDir, file) }; };
global.iina = {
  console: { log() {}, warn() {}, error() {} },
  core: { osd() {}, subtitle: { get id() { return 1; }, set id(v) {}, tracks: [], loadTrack() {} } },
  event: { on() {} },
  overlay: null,
  file: { exists(p) { return files.has(p); }, read(p) { return files.get(p); }, write(p, c) { files.set(p, c); } },
  http: {
    post(url, options) {
      const lines = options.data.messages[0].content.split("\n\n").pop()
        .split("\n").filter((l) => /^【\d+】/.test(l))
        .map((l) => l.replace(/^【\d+】\s*/, ""));
      return Promise.resolve({ statusCode: 200, data: { choices: [{ message: {
        content: lines.map((l, i) => "【" + (i + 1) + "】译:" + l).join("\n")
      } }] } });
    },
    get(url) {
      if (String(url).indexOf("/health") >= 0) {
        return backendAlive
          ? Promise.resolve({ statusCode: 200 })
          : Promise.reject({ status: -1, error: "Connection refused" });
      }
      return Promise.reject({ status: -1, error: "Connection refused" });
    }
  },
  menu: { item(title, action) { return { title, action }; }, separator() { return {}; }, addItem(i) { items.push(i); } },
  mpv: {
    getNative() { return [{ id: 1, type: "sub", "external-filename": "/tmp/movie.eng.srt" }]; },
    getString(n) { return n === "path" ? "/tmp/movie.mp4" : ""; }
  },
  preferences: { get(k) { return defaults[k]; } },
  utils: {
    resolvePath(p) { return p.charAt(0) === "@" ? "/life" + p : p; },
    fileInPath() { return false; },
    ask() { return true; },
    open() { return true; },
    exec(command, args) {
      execCalls.push({ command, args });
      if (command === "/bin/bash" && String(args[1]).indexOf("nohup") >= 0) {
        launchCount += 1;
        backendAlive = true;
        files.set(pidPath, String(40000 + launchCount));
      }
      if (command === "/bin/kill") {
        killCount += 1;
        backendAlive = false; // killed server no longer answers /health
        files.set(pidPath, "");
      }
      return Promise.resolve({ status: 0, stdout: "", stderr: "" });
    }
  }
};

require(path.join(pluginDir, "main.js"));
const translate = items.find((i) => i.title === "翻译当前字幕").action;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  assert.strictEqual(items.length, 5, "expected 4 menu items plus a separator");
  assert(!items.some((i) => i.title === "启动本地模型服务"), "manual start menu should be gone");

  // First translation: backend down -> launches on demand -> killed after.
  await translate();
  await wait(1800);
  assert.strictEqual(launchCount, 1, "first translation should launch the backend once");
  assert.strictEqual(killCount, 1, "backend should be killed once after first translation");
  assert.strictEqual(backendAlive, false, "backend should be stopped after translation");
  assert.strictEqual(files.get(pidPath), "", "pid file cleared after stop");

  // Second translation: backend is down again -> MUST launch a fresh backend
  // rather than wait on the dead one (backendStarting was reset by stopBackend).
  await translate();
  await wait(1800);
  assert.strictEqual(launchCount, 2, "second translation should relaunch the stopped backend");
  assert.strictEqual(killCount, 2, "backend should be killed again after second translation");
  assert.strictEqual(backendAlive, false, "backend stopped again");

  console.log("Backend lifecycle test passed: on-demand start, stop after each translation, relaunch on next translation.");
})().catch((error) => { console.error(error); process.exit(1); });
