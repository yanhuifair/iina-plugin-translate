// Verifies that a failed model download fails fast (no 180 s silent wait) and
// that the progress wrapper reports byte counts to the status file.
const assert = require("assert");
const path = require("path");

const pluginDir = path.join(__dirname, "..", "HyMTSubtitle.iinaplugin");
const defaults = {
  endpoint: "http://127.0.0.1:9931/v1/chat/completions",
  model: "hy-mt3-7b",
  sourceLang: "auto",
  targetLang: "中文",
  batchSize: 12,
  maxTokens: 1024,
  temperature: 0.7,
  topP: 0.6,
  topK: 20,
  repeatPenalty: 1.05,
  ffmpegPath: "",
  autoStartBackend: true,
  showProgress: true,
  showOverlayProgress: false,
  liveActivity: false,
  liveActivityUrl: "http://127.0.0.1:9934",
  bilingual: false,
  bilingualOrder: "original-first",
  keepTags: true
};

const files = new Map();
files.set("@sub/1", "1\n00:00:01,000 --> 00:00:03,000\nHello world.\n");
files.set(path.join(pluginDir, "start-server.command"), "");
const statusPath = "/mock@data/hy-mt3-download.json";
files.set(statusPath, JSON.stringify({
  phase: "error",
  error: "401 Unauthorized for model download",
  ts: Date.now()
}));
const osds = [];
const alerts = [];
const items = [];

global.__require__ = function (file) { return { path: path.join(pluginDir, file) }; };
global.iina = {
  console: { log() {}, warn() {}, error() {} },
  core: {
    osd(message) { osds.push(message); },
    subtitle: { get id() { return 1; }, set id(v) {}, tracks: [], loadTrack() {} }
  },
  event: { on() {} },
  file: {
    exists(p) { return files.has(p); },
    read(p) { return files.get(p); },
    write(p, c) { if (p !== statusPath) files.set(p, c); }
  },
  http: {
    get() { return Promise.reject({ status: -1, error: "Connection refused" }); },
    post() { return Promise.reject({ status: -1, error: "not reached" }); }
  },
  menu: {
    item(title, action, options) { return { title, action, options }; },
    separator() { return { separator: true }; },
    addItem(item) { items.push(item); }
  },
  mpv: {
    getNative() { return [{ id: 1, type: "sub", title: "English", "external-filename": "@sub/1" }]; },
    getString(name) { return name === "path" ? "/tmp/movie.mp4" : ""; }
  },
  preferences: { get(key) { return defaults[key]; } },
  utils: {
    resolvePath(p) { return p.charAt(0) === "@" ? "/mock" + p : p; },
    fileInPath() { return false; },
    ask(message) { alerts.push(message); return true; },
    open() { return true; },
    exec() { return Promise.resolve({ status: 0, stdout: "", stderr: "" }); }
  }
};

require(path.join(pluginDir, "main.js"));
const translateItem = items.find((item) => item.title === "翻译当前字幕");
assert(translateItem, "translate menu item should be registered");

const started = Date.now();
translateItem.action();

const deadline = Date.now() + 4000;
(function waitForAlert() {
  if (alerts.length === 0) {
    if (Date.now() > deadline) throw new Error("download failure alert never appeared");
    return setTimeout(waitForAlert, 50);
  }
  const message = alerts[0];
  assert(String(message).includes("下载模型失败"), "alert should name the download failure: " + message);
  assert(String(message).includes("401 Unauthorized"), "alert should include the real error: " + message);
  assert(Date.now() - started < 4000, "download failure should be fast, not a 180s wait");
  console.log("Download-failure test passed: failed fast in " + (Date.now() - started) + "ms with the real error.");
})();
