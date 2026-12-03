// Verifies that the progress OSD is kept alive by a heartbeat during a slow
// translation, that a loading OSD stays visible while IINA selects the new
// subtitle track, and that both heartbeats stop cleanly with no stale callbacks.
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
  autoStartBackend: false, // skip health wait; go straight to a slow batch
  showProgress: true,
  showOverlayProgress: false,
  liveActivity: false,
  liveActivityUrl: "http://127.0.0.1:9934",
  bilingual: false,
  bilingualOrder: "original-first",
  keepTags: true
};

// Two batches of 12 lines: the first (slow) batch produces a mid-translation
// progress callback where rate and ETA are shown.
const subtitleBlocks = [];
for (let i = 1; i <= 24; i += 1) {
  const start = String(2 * i).padStart(2, "0");
  const end = String(2 * i + 1).padStart(2, "0");
  subtitleBlocks.push(i + "\n00:00:" + start + ",000 --> 00:00:" + end + ",900\nLine " + i);
}
const files = new Map();
files.set("@sub/1", subtitleBlocks.join("\n\n") + "\n");
const osds = [];
const items = [];
let selectedSubtitleId = 1;

global.__require__ = function (file) {
  return { path: path.join(pluginDir, file) };
};

global.iina = {
  console: { log() {}, warn() {}, error() {} },
  core: {
    osd(message) { osds.push({ text: message, at: Date.now() }); },
    subtitle: {
      get id() { return selectedSubtitleId; },
      set id(value) { selectedSubtitleId = value; },
      tracks: [],
      loadTrack() {}
    }
  },
  event: { on() {} },
  file: {
    exists(p) { return files.has(p); },
    read(p) { return files.get(p); },
    write(p, c) { files.set(p, c); }
  },
  http: {
    // A slow batch: the OSD would vanish after ~1s without a heartbeat.
    post(url, options) {
      const prompt = options.data.messages[0].content;
      const parts = prompt.split("\n\n");
      const lines = parts[parts.length - 1]
        .split("\n")
        .filter((line) => /^【\d+】/.test(line))
        .map((line) => line.replace(/^【\d+】\s*/, ""));
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve({
            statusCode: 200,
            data: {
              choices: [{
                message: { content: lines.map((line, i) => "【" + (i + 1) + "】译:" + line).join("\n") }
              }]
            }
          });
        }, 3200);
      });
    },
    get() { return Promise.resolve({ statusCode: 200 }); }
  },
  menu: {
    item(title, action, options) { return { title, action, options }; },
    separator() { return { separator: true }; },
    addItem(item) { items.push(item); }
  },
  mpv: {
    // No new track is ever added, so selectNewestSubtitle retries ~1s before
    // its done callback fires. The loading heartbeat must survive that wait.
    getNative() { return [{ id: 1, type: "sub", title: "English" }]; },
    getString(name) { return name === "path" ? "/tmp/movie.mp4" : ""; }
  },
  preferences: { get(key) { return defaults[key]; } },
  utils: {
    resolvePath(p) { return p.charAt(0) === "@" ? "/mock" + p : p; },
    fileInPath() { return false; },
    ask() { return true; },
    open() { return true; },
    exec() { return Promise.resolve({ status: 0, stdout: "", stderr: "" }); }
  }
};

require(path.join(pluginDir, "main.js"));

const translateItem = items.find((item) => item.title === "翻译当前字幕");
assert(translateItem, "translate menu item should be registered");
translateItem.action();

function findOsd(fragment) {
  return osds.findIndex((o) => o.text.indexOf(fragment) >= 0);
}
function countOsd(fragment) {
  return osds.filter((o) => o.text.indexOf(fragment) >= 0).length;
}

// Poll until the completion message appears (translation + loading retries),
// then verify ordering and that no heartbeat leaked past it.
const deadline = Date.now() + 9000;
(function waitForDone() {
  const doneIndex = findOsd("翻译完成");
  if (doneIndex < 0) {
    if (Date.now() > deadline) throw new Error("completion OSD never appeared");
    return setTimeout(waitForDone, 100);
  }

  const progressCount = countOsd("翻译中");
  const loadingCount = countOsd("正在加载");
  assert(progressCount >= 2,
    "progress heartbeat should re-post during a slow translation, got " + progressCount);
  assert(osds.some((o) => /翻译中 \d+% 12\/24 行/.test(o.text)),
    "slow-batch OSD should show percent and done/total lines");
  assert(osds.some((o) => /\d+(\.\d)?行\/s 剩余 \d+/.test(o.text)),
    "slow-batch OSD should show speed and remaining time");
  assert(loadingCount >= 2,
    "loading heartbeat should re-post while the subtitle track is being selected, got " + loadingCount);

  const afterDone = osds.slice(doneIndex + 1);
  assert.strictEqual(afterDone.filter((o) => o.text.indexOf("翻译中") >= 0).length, 0,
    "no progress OSD may appear after the completion message");
  assert.strictEqual(afterDone.filter((o) => o.text.indexOf("正在加载") >= 0).length, 0,
    "no loading OSD may appear after the completion message");

  // Wait past a full heartbeat tick: a leaked interval would add another OSD.
  setTimeout(() => {
    assert.strictEqual(countOsd("翻译中"), progressCount,
      "progress heartbeat must stop after translation ends");
    assert.strictEqual(countOsd("正在加载"), loadingCount,
      "loading heartbeat must stop after the track is selected");
    console.log("Heartbeat test passed: " + progressCount + " progress refreshes, " +
      loadingCount + " loading refreshes, both stopped cleanly.");
  }, 1300);
})();
