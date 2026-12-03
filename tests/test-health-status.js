// If /health answers with a non-200 status (server up but model still
// loading), the plugin must keep waiting instead of treating the reply as a
// ready backend and sending a translation into a half-started server.
const assert = require("assert");
const path = require("path");

const pluginDir = path.join(__dirname, "..", "HyMTSubtitle.iinaplugin");
const scriptPath = path.join(pluginDir, "start-server.command");
const pidPath = "/health@data/hy-mt3-server.pid";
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
files.set(scriptPath, "");
const items = [];
const execCalls = [];
const osds = [];
let healthPolls = 0;
let translationPosts = 0;
let serverReady = false;

global.__require__ = function (file) { return { path: path.join(pluginDir, file) }; };
global.iina = {
  console: { log() {}, warn() {}, error() {} },
  core: { osd(m) { osds.push(m); }, subtitle: { get id() { return 1; }, set id(v) {}, tracks: [], loadTrack() {} } },
  event: { on() {} },
  file: { exists(p) { return files.has(p); }, read(p) { return files.get(p); }, write(p, c) { files.set(p, c); } },
  http: {
    post(url, options) {
      translationPosts += 1;
      const lines = options.data.messages[0].content.split("\n\n").pop()
        .split("\n").filter((l) => /^【\d+】/.test(l))
        .map((l) => l.replace(/^【\d+】\s*/, ""));
      return Promise.resolve({ statusCode: 200, data: { choices: [{ message: {
        content: lines.map((l, i) => "【" + (i + 1) + "】译:" + l).join("\n")
      } }] } });
    },
    get() {
      healthPolls += 1;
      // First three polls report "loading" (503) without rejecting; the
      // plugin must not launch a second backend or translate during that.
      if (healthPolls <= 3) return Promise.resolve({ statusCode: 503 });
      serverReady = true;
      return Promise.resolve({ statusCode: 200 });
    }
  },
  menu: { item(title, action) { return { title, action }; }, separator() { return {}; }, addItem(i) { items.push(i); } },
  mpv: {
    getNative() { return [{ id: 1, type: "sub", "external-filename": "/tmp/movie.eng.srt" }]; },
    getString(n) { return n === "path" ? "/tmp/movie.mp4" : ""; }
  },
  preferences: { get(k) { return defaults[k]; } },
  utils: {
    resolvePath(p) { return p.charAt(0) === "@" ? "/health" + p : p; },
    fileInPath() { return false; },
    ask() { return true; },
    open() { return true; },
    exec(command, args) {
      execCalls.push({ command, args });
      if (command === "/bin/bash" && String(args[1]).indexOf("nohup") >= 0) {
        files.set(pidPath, "50001");
      }
      return Promise.resolve({ status: 0, stdout: "", stderr: "" });
    }
  }
};

require(path.join(pluginDir, "main.js"));
const translate = items.find((i) => i.title === "翻译当前字幕").action;
const deadline = Date.now() + 8000;

(async () => {
  await translate();
  while (!osds.some((m) => m.indexOf("翻译完成") >= 0)) {
    if (Date.now() > deadline) throw new Error("translation never completed after 503 health replies");
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(serverReady, "backend should eventually report healthy");
  assert(healthPolls >= 4, "should keep polling while health returns 503");
  assert.strictEqual(translationPosts, 1, "translation should run exactly once, only after 200");
  assert(!execCalls.some((c) => c.command === "/bin/bash" && String(c.args[1]).indexOf("nohup") >= 0),
    "no new backend should be launched when /health answers 503");
  const firstPostIndex = osds.findIndex((m) => m.indexOf("开始翻译") >= 0);
  assert(firstPostIndex >= 0, "translation should start only after backend is healthy");
  console.log("Health-status test passed: 503 replies keep the plugin waiting; translation runs once after 200.");
})().catch((error) => { console.error(error); process.exit(1); });
