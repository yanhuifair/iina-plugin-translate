var consoleAPI = iina.console;
var core = iina.core;
var event = iina.event;
var file = iina.file;
var http = iina.http;
var menu = iina.menu;
var mpv = iina.mpv;
var preferences = iina.preferences;
var utils = iina.utils;

var subtitle = require("./lib/subtitle.js");
var translator = require("./lib/translator.js");
var util = require("./lib/util.js");
var overlayProgressLib = require("./lib/overlay-progress.js");

// IINA's require() relies on "the file currently being evaluated". It must be
// called during plugin loading, never later from a menu callback.
var pluginBundlePath = null;
try {
  if (typeof __require__ === "function") {
    var pathProbe = __require__("./lib/path-probe.js");
    if (pathProbe && pathProbe.path) {
      pluginBundlePath = pathProbe.path.replace(/\/lib\/path-probe\.js$/, "");
    }
  }
} catch (e) {
  consoleAPI.warn("无法定位插件目录：" + String(e));
}

var busy = false;
var backendStarting = false;
var lastTranslation = null;

// IINA UI APIs must be called on the main thread. setTimeout() callbacks run
// on the main runloop in IINA's JS polyfill, so all UI work goes through it.
function osd(message) {
  consoleAPI.log(message);
  setTimeout(function () { core.osd("[Hy-MT3] " + message); }, 0);
}

function formatError(error) {
  if (error === null || typeof error === "undefined") return "未知错误";
  if (typeof error === "string") return error;
  if (typeof error.message === "string" && error.message.length > 0) return error.message;
  var parts = [];
  var keys = ["error", "status", "stderr", "stdout", "description", "reason"];
  for (var i = 0; i < keys.length; i += 1) {
    var value = error[keys[i]];
    if (value !== null && typeof value !== "undefined" && String(value).length > 0) {
      parts.push(keys[i] + ": " + String(value));
    }
  }
  if (parts.length > 0) return parts.join("；");
  try {
    var json = JSON.stringify(error);
    if (json && json !== "{}") return json;
  } catch (e) {}
  return String(error);
}

function alert(message) {
  var text = formatError(message);
  setTimeout(function () {
    consoleAPI.error(text);
    utils.ask("Hy-MT3 字幕翻译：" + text);
  }, 0);
}

// Before writing a same-named output file that already exists, ask the user
// whether to overwrite it. The dialog runs on the main thread like alert().
// A rejection (or a dialog failure) cancels the translation without touching
// the existing file.
function confirmOverwrite(path) {
  return new Promise(function (resolve) {
    setTimeout(function () {
      var ok = false;
      try {
        ok = utils.ask("输出字幕文件已存在：\n" + path +
          "\n\n覆盖这个文件吗？\n选“取消”将不写入、保留原文件不变。");
      } catch (e) {
        ok = false;
      }
      resolve(ok === true || ok === 1);
    }, 0);
  });
}

// IINA's file.write refuses to overwrite an existing file on a real path (only
// @tmp and @data may be overwritten). After the user confirms replacement,
// move the old subtitle to the Trash first: it stays recoverable, and the new
// file can then be written at the exact same path.
function moveExistingSubtitleToTrash(path) {
  if (!file.exists(path)) return;
  if (typeof file.trash !== "function") {
    throw new Error("当前 IINA 版本不支持把旧字幕移入废纸篓，请手动删除后重试：" + path);
  }
  try {
    file.trash(path);
  } catch (e) {
    throw new Error("无法把旧字幕移入废纸篓，原文件未改动：" + path + "\n" + formatError(e));
  }
  if (file.exists(path)) {
    throw new Error("旧字幕仍在原位置，已中止写入以免数据丢失：" + path);
  }
  consoleAPI.log("旧字幕文件已移入废纸篓：" + path);
}

// Progress is reported per translated line. Keep OSD updates readable: at
// least 2% or 250 ms apart, but always show the first and final update.
var PROGRESS_MIN_STEP = 2;
var PROGRESS_THROTTLE_MS = 250;

// mpv hides a plain OSD message after about one second (osd-duration). When a
// translation batch takes longer than that, the progress line disappears even
// though translation is still running. Re-post the latest progress text on a
// short heartbeat while translating, then stop before the final message so the
// heartbeat cannot cover "done". A token invalidates callbacks already queued
// via setTimeout(0) when the heartbeat is cleared.
var PROGRESS_HEARTBEAT_MS = 1000;
var progressHeartbeatTimer = null;
var progressHeartbeatToken = 0;
var latestProgressText = null;

function clearProgressHeartbeat() {
  progressHeartbeatToken += 1;
  if (progressHeartbeatTimer !== null) {
    clearInterval(progressHeartbeatTimer);
    progressHeartbeatTimer = null;
  }
  latestProgressText = null;
}

function startProgressHeartbeat() {
  clearProgressHeartbeat();
  var token = progressHeartbeatToken;
  progressHeartbeatTimer = setInterval(function () {
    if (token !== progressHeartbeatToken || latestProgressText === null) return;
    var text = latestProgressText;
    setTimeout(function () {
      if (token === progressHeartbeatToken) core.osd("[Hy-MT3] " + text);
    }, 0);
  }, PROGRESS_HEARTBEAT_MS);
}

// Subtitle loading is asynchronous: loadTrack() returns immediately and the
// new track only becomes selectable ~400 ms later (or after a few retries).
// mpv hides OSD text within ~1 s, so without a heartbeat the "done" message
// disappears while the subtitle is still loading. Keep a loading line alive
// until selectNewestSubtitle calls back, then replace it with a final message.
var LOAD_HEARTBEAT_MS = 1000;
var LOADING_TEXT = "正在加载译文字幕轨…";
var loadHeartbeatTimer = null;
var loadHeartbeatToken = 0;

function clearLoadHeartbeat() {
  loadHeartbeatToken += 1;
  if (loadHeartbeatTimer !== null) {
    clearInterval(loadHeartbeatTimer);
    loadHeartbeatTimer = null;
  }
}

function startLoadHeartbeat() {
  clearLoadHeartbeat();
  var token = loadHeartbeatToken;
  setTimeout(function () {
    if (token === loadHeartbeatToken) core.osd("[Hy-MT3] " + LOADING_TEXT);
  }, 0);
  loadHeartbeatTimer = setInterval(function () {
    if (token !== loadHeartbeatToken) return;
    setTimeout(function () {
      if (token === loadHeartbeatToken) core.osd("[Hy-MT3] " + LOADING_TEXT);
    }, 0);
  }, LOAD_HEARTBEAT_MS);
}

// Optional native bridge that forwards progress to a macOS Live Activity.
var LIVE_ACTIVITY_DEFAULT_URL = "http://127.0.0.1:9934";
var LIVE_ACTIVITY_MIN_INTERVAL_MS = 1000;

function makeProgressReporter(total, enabled) {
  var count = Math.max(0, Number(total) || 0);
  var startedAt = Date.now();
  var lastAt = 0;
  var lastPercent = -1;
  return function (done) {
    if (!enabled) return;
    var value = Math.max(0, Math.min(count, Number(done) || 0));
    var percent = count > 0 ? Math.floor(value * 100 / count) : 100;
    var now = Date.now();
    var final = value >= count;
    if (!final && lastPercent >= 0 &&
        (percent - lastPercent < PROGRESS_MIN_STEP || now - lastAt < PROGRESS_THROTTLE_MS)) {
      return;
    }
    lastPercent = percent;
    lastAt = now;
    // Plain-text OSD: percentage, done/total lines, average speed and ETA.
    // No ASCII progress bar (the in-player overlay card keeps the real bar).
    var elapsed = Math.max(0, now - startedAt);
    var text = "翻译中 " + percent + "% " + value + "/" + count + " 行";
    var rate = util.formatRate(value, elapsed);
    if (rate) text += " " + rate;
    if (!final && value > 0) {
      text += " 剩余 " + util.formatDuration(elapsed / value * (count - value) / 1000);
    }
    latestProgressText = text;
    osd(latestProgressText);
  };
}

// Bridge to the native "HyMT 灵动岛进度" helper. All posts are fire-and-forget:
// if the helper is not installed or Live Activities are disabled, translation
// continues normally and the in-player OSD remains the visible progress.
function makeLiveActivityBridge(opts, total, title) {
  var enabled = !!opts.liveActivity;
  var base = String(opts.liveActivityUrl || LIVE_ACTIVITY_DEFAULT_URL).replace(/\/+$/, "");
  var startedAt = Date.now();
  var lastAt = 0;
  var lastPercent = -1;
  var ended = false;

  function post(route, payload) {
    if (!enabled) return;
    if (ended && route !== "/end") return;
    try {
      http.post(base + route, {
        headers: { "Content-Type": "application/json" },
        data: payload
      }).then(function () {}, function () {});
    } catch (e) {
      // The helper is optional; never let it break a translation.
    }
  }

  post("/start", {
    title: title || "Hy-MT3 字幕翻译",
    done: 0,
    total: total,
    percent: 0,
    label: "准备中"
  });

  return {
    update: function (done) {
      if (!enabled || ended) return;
      var value = Math.max(0, Math.min(total, Number(done) || 0));
      var percent = total > 0 ? Math.floor(value * 100 / total) : 100;
      var now = Date.now();
      var final = value >= total;
      if (!final && lastPercent >= 0 &&
          (percent - lastPercent < PROGRESS_MIN_STEP || now - lastAt < LIVE_ACTIVITY_MIN_INTERVAL_MS)) {
        return;
      }
      lastPercent = percent;
      lastAt = now;
      var elapsed = Math.max(1, now - startedAt);
      var etaSeconds = value > 0 ? Math.ceil((total - value) * elapsed / value / 1000) : 0;
      post("/update", {
        done: value,
        total: total,
        percent: percent,
        etaSeconds: etaSeconds,
        label: "翻译中",
        finished: false
      });
    },
    end: function (ok) {
      if (!enabled || ended) return;
      ended = true;
      post("/end", {
        done: total,
        total: total,
        percent: 100,
        label: ok ? "翻译完成" : "翻译中断",
        finished: true
      });
    }
  };
}

function countTranslatableLines(doc) {
  // Each subtitle block is merged into one sentence before translation, so
  // progress is counted per non-empty block, not per physical line.
  var total = 0;
  for (var i = 0; i < doc.segments.length; i += 1) {
    if (String(subtitle.mergeSegmentLines(doc.segments[i].lines)).trim().length > 0) total += 1;
  }
  return total;
}

function readTrackNamePref() {
  var value = null;
  try {
    value = preferences.get("subtitleTrackName");
  } catch (e) {
    value = null;
  }
  if (value === null || typeof value === "undefined") return "Hy-MT3 译文";
  return String(value).trim();
}

function readOptions() {
  var bilingualPref = util.getPref(preferences, "bilingual", false);
  var autoStartPref = util.getPref(preferences, "autoStartBackend", true);
  var showProgressPref = util.getPref(preferences, "showProgress", true);
  return {
    endpoint: String(util.getPref(preferences, "endpoint", "http://127.0.0.1:9931/v1/chat/completions")),
    model: String(util.getPref(preferences, "model", "hy-mt3-7b")),
    sourceLang: String(util.getPref(preferences, "sourceLang", "auto")),
    targetLang: String(util.getPref(preferences, "targetLang", "中文")),
    // An explicitly empty name is meaningful here: it means "keep mpv's
    // default (filename)". The generic getPref() treats "" as unset, so read
    // this one directly and only fall back when the key is missing entirely.
    subtitleTrackName: readTrackNamePref(),
    batchSize: Number(util.getPref(preferences, "batchSize", 12)),
    concurrency: Number(util.getPref(preferences, "concurrency", 4)),
    maxTokens: Number(util.getPref(preferences, "maxTokens", 1024)),
    temperature: Number(util.getPref(preferences, "temperature", 0.7)),
    topP: Number(util.getPref(preferences, "topP", 0.6)),
    topK: Number(util.getPref(preferences, "topK", 20)),
    repeatPenalty: Number(util.getPref(preferences, "repeatPenalty", 1.05)),
    autoStartBackend: autoStartPref !== false && autoStartPref !== "false",
    showProgress: showProgressPref !== false && showProgressPref !== "false",
    showOverlayProgress: util.getPref(preferences, "showOverlayProgress", true) !== false &&
      util.getPref(preferences, "showOverlayProgress", true) !== "false",
    liveActivity: util.getPref(preferences, "liveActivity", false) === true ||
      util.getPref(preferences, "liveActivity", false) === "true",
    liveActivityUrl: String(util.getPref(preferences, "liveActivityUrl", LIVE_ACTIVITY_DEFAULT_URL)),
    bilingual: bilingualPref === true || bilingualPref === "true",
    bilingualOrder: String(util.getPref(preferences, "bilingualOrder", "original-first")),
    keepTags: util.getPref(preferences, "keepTags", true) !== false && util.getPref(preferences, "keepTags", true) !== "false"
  };
}

function trackList() {
  try {
    return mpv.getNative("track-list") || [];
  } catch (e) {
    return [];
  }
}

function currentTrack() {
  var id = core.subtitle.id;
  var tracks = trackList();
  for (var i = 0; i < tracks.length; i += 1) {
    if (tracks[i].type === "sub" && tracks[i].id === id) return tracks[i];
  }
  return null;
}

function subtitleStreamIndex(track) {
  var tracks = trackList();
  var index = 0;
  for (var i = 0; i < tracks.length; i += 1) {
    if (tracks[i].type !== "sub") continue;
    if (tracks[i].id === track.id) return index;
    index += 1;
  }
  return 0;
}

function findFfmpeg() {
  var configured = String(util.getPref(preferences, "ffmpegPath", "")).trim();
  var candidates = [];
  if (configured) candidates.push(configured);
  candidates.push("/opt/homebrew/bin/ffmpeg");
  candidates.push("/usr/local/bin/ffmpeg");
  candidates.push("/usr/bin/ffmpeg");

  for (var i = 0; i < candidates.length; i += 1) {
    try {
      var resolved = utils.resolvePath(candidates[i]);
      if (resolved && file.exists(resolved)) return resolved;
    } catch (e) {
      consoleAPI.warn("ffmpeg 候选路径检查失败：" + candidates[i] + " " + String(e));
    }
  }
  if (utils.fileInPath("ffmpeg")) return "ffmpeg";
  return null;
}

async function exportEmbeddedSubtitle(track) {
  var ffmpegPath = findFfmpeg();
  if (!ffmpegPath) {
    throw new Error("未找到 ffmpeg，无法导出内嵌字幕；请安装 ffmpeg，或在插件偏好设置中填写 ffmpeg 完整路径");
  }
  var videoPath = mpv.getString("path");
  if (!videoPath) throw new Error("无法获取当前视频路径");

  var tempPath = utils.resolvePath("@tmp/hy-mt3-export-" + track.id + ".srt");
  var args = [
    "-y", "-v", "error",
    "-i", videoPath,
    "-map", "0:s:" + subtitleStreamIndex(track),
    "-c:s", "srt",
    tempPath
  ];
  var result = await utils.exec(ffmpegPath, args);
  if (result.status !== 0) {
    throw new Error("ffmpeg 导出字幕失败：" + (result.stderr || "exit " + result.status));
  }
  return { content: file.read(tempPath), path: tempPath, tmp: true };
}

// Embedded subtitles are exported to @tmp first. IINA cleans @tmp on exit,
// but remove ours promptly so repeated translations don't accumulate files.
function cleanupTempExport(path) {
  if (!path) return;
  try {
    if (typeof file.delete === "function") file.delete(path);
    else if (typeof file.remove === "function") file.remove(path);
  } catch (e) {
    consoleAPI.warn("清理临时字幕文件失败：" + String(e));
  }
}

async function readSubtitleSource(track) {
  var pseudo = "@sub/" + track.id;
  try {
    if (file.exists(pseudo)) {
      return { content: file.read(pseudo), path: pseudo };
    }
  } catch (e) {
    consoleAPI.warn("读取 @sub 失败，尝试外挂文件路径：" + String(e));
  }

  var external = track["external-filename"] || track.filename;
  if (external && file.exists(external)) {
    return { content: file.read(external), path: external };
  }

  return exportEmbeddedSubtitle(track);
}

function selectNewestSubtitle(originalTrackId, attempt, done) {
  var tracks = trackList();
  var newest = null;
  var highest = null;
  for (var i = 0; i < tracks.length; i += 1) {
    if (tracks[i].type !== "sub") continue;
    if (!highest || tracks[i].id > highest.id) highest = tracks[i];
    if (tracks[i].id > originalTrackId && (!newest || tracks[i].id > newest.id)) {
      newest = tracks[i];
    }
  }
  if (newest) {
    core.subtitle.id = newest.id;
    if (typeof done === "function") done();
    return;
  }
  if (attempt < 5) {
    setTimeout(function () { selectNewestSubtitle(originalTrackId, attempt + 1, done); }, 200);
    return;
  }
  // Fallback: at least activate the highest subtitle track if IDs are reused.
  if (highest) core.subtitle.id = highest.id;
  if (typeof done === "function") done();
}

// IINA's core.subtitle.loadTrack(url) has no name argument, and mpv's
// track-list/N/title is read-only. However mpv's `sub-add` command accepts
// `sub-add <url> [flags] [title] [lang]`; the title becomes track-list/N/title,
// which is exactly what IINA shows in its subtitle track menu. Use that when a
// custom name is configured, and fall back to IINA's own loader on any failure
// (older mpv without the title argument) or when the name is left empty.
function loadTranslatedTrack(path, opts) {
  var name = opts && typeof opts.subtitleTrackName === "string" ? opts.subtitleTrackName.trim() : "";
  if (name && typeof mpv.command === "function") {
    try {
      mpv.command("sub-add", [path, "select", name]);
      return;
    } catch (e) {
      consoleAPI.warn("自定义字幕轨名称失败，改用 IINA 默认加载：" + formatError(e));
    }
  }
  core.subtitle.loadTrack(path);
}

async function translateCurrent(bilingualOverride) {
  if (busy) {
    osd("正在翻译，请稍候");
    return;
  }
  busy = true;
  var live = null;
  var card = null;
  var tempExportPath = null;
  try {
    var track = currentTrack();
    if (!track) throw new Error("当前没有选中的字幕轨");

    var source = await readSubtitleSource(track);
    if (source.tmp) tempExportPath = source.path;
    var doc = subtitle.parse(source.content);
    if (!doc.segments.length) throw new Error("字幕为空或格式不受支持（仅支持 SRT / ASS）");

    var opts = readOptions();
    if (typeof bilingualOverride === "boolean") opts.bilingual = bilingualOverride;

    var outPath = util.makeOutputPath(
      mpv.getString("path"),
      source.path,
      opts.targetLang,
      opts.bilingual
    );
    // Same-named output may already exist (a previous translation, or an
    // external subtitle that happens to match the video name). Let the user
    // decide before doing the work or touching the file.
    if (file.exists(outPath)) {
      var overwrite = await confirmOverwrite(outPath);
      if (!overwrite) {
        osd("已取消翻译，保留原字幕文件");
        return;
      }
    }

    if (opts.autoStartBackend) await ensureBackendReady(opts);

    var totalLines = countTranslatableLines(doc);
    live = makeLiveActivityBridge(opts, totalLines, "Hy-MT3 字幕翻译");
    var reportProgress = makeProgressReporter(totalLines, opts.showProgress);
    osd("开始翻译 " + doc.segments.length + " 条字幕 / " + totalLines + " 行 → " +
      translator.normalizeLang(opts.targetLang) + (opts.bilingual ? "（双语）" : ""));
    startProgressHeartbeat();
    reportProgress(0);

    // In-player progress card: appears when translation starts, disappears
    // when it ends. Kept independent from the Live Activity helper.
    var translateStartedAt = Date.now();
    if (opts.showOverlayProgress && iina.overlay) {
      card = overlayProgressLib.makeOverlayProgress(iina.overlay);
      card.start("Hy-MT3 字幕翻译 → " + translator.normalizeLang(opts.targetLang));
      card.update(0, totalLines, translateStartedAt);
    }

    var translated = await translator.translateDocument(doc, opts, {
      http: http,
      console: consoleAPI
    }, function (done) {
      reportProgress(done);
      if (card) card.update(done, totalLines, translateStartedAt);
      if (live) live.update(done);
    });

    moveExistingSubtitleToTrash(outPath);
    file.write(outPath, subtitle.serialize(translated));
    var realOutPath = utils.resolvePath(outPath);
    var originalTrackId = track.id;
    // Switch from the progress heartbeat to the loading heartbeat so the user
    // keeps seeing feedback while IINA loads and selects the new track.
    clearProgressHeartbeat();
    startLoadHeartbeat();
    setTimeout(function () {
      loadTranslatedTrack(realOutPath, opts);
      setTimeout(function () {
        selectNewestSubtitle(originalTrackId, 0, function () {
          clearLoadHeartbeat();
          osd("翻译完成：" + doc.segments.length + " 条，已加载译文轨");
        });
      }, 400);
    }, 0);

    lastTranslation = { originalTrackId: originalTrackId, outputPath: outPath };
    if (card) card.hide();
    if (live) live.end(true);
  } catch (error) {
    if (card) card.hide();
    if (live) live.end(false);
    clearProgressHeartbeat();
    clearLoadHeartbeat();
    clearDownloadHeartbeat();
    alert(error);
  } finally {
    if (card) card.hide();
    if (live) live.end(false);
    clearProgressHeartbeat();
    clearDownloadHeartbeat();
    // Release the multi-GB model as soon as translation ends (success or
    // failure). The next translation starts a fresh backend on demand.
    await stopBackend();
    cleanupTempExport(tempExportPath);
    busy = false;
  }
}

function restoreOriginalTrack() {
  if (!lastTranslation) {
    osd("本次播放还没有生成译文轨");
    return;
  }
  var tracks = trackList();
  for (var i = 0; i < tracks.length; i += 1) {
    if (tracks[i].type === "sub" && tracks[i].id === lastTranslation.originalTrackId) {
      core.subtitle.id = tracks[i].id;
      osd("已切回原字幕轨");
      return;
    }
  }
  osd("原字幕轨已不存在");
}

function healthEndpoint(endpoint) {
  return String(endpoint).replace(/\/v1\/chat\/completions.*$/, "") + "/health";
}

function pluginRootPath() {
  return pluginBundlePath;
}

// If the detached startup script died, its log contains a clear fatal line.
// Detect it so we fail fast with the real reason instead of polling for 180s.
function fatalBackendError() {
  try {
    var log = file.read(backendLogPath());
    if (!log || typeof log !== "string") return null;
    var patterns = [
      "unbound variable",
      "command not found",
      "not found. Install",
      "Permission denied",
      "No such file or directory",
      "failed to load model"
    ];
    var lines = log.split(/\r?\n/);
    for (var i = 0; i < lines.length; i += 1) {
      for (var j = 0; j < patterns.length; j += 1) {
        if (lines[i].indexOf(patterns[j]) >= 0) return lines[i].trim();
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

function waitForBackend(url, elapsed) {
  return new Promise(function (resolve, reject) {
    setTimeout(function () {
      function retry() {
        var fatal = fatalBackendError();
        if (fatal) {
          backendStarting = false;
          clearDownloadHeartbeat();
          reject(new Error("本地模型服务启动失败：" + fatal + "\n日志：" + backendLogPath()));
          return;
        }
        var dl = readDownloadStatus();
        if (dl && dl.phase === "error") {
          backendStarting = false;
          clearDownloadHeartbeat();
          reject(new Error("下载模型失败：" + formatError(dl.error || "未知错误") +
            "\n日志：" + backendLogPath()));
          return;
        }
        if (dl && dl.phase === "downloading") {
          // Download progress is its own phase: don't consume the 180 s server
          // timeout while a multi-GB model is still being fetched. It still
          // needs a hard ceiling, otherwise a stalled transfer hangs forever.
          if (!downloadPhaseStartedAt) downloadPhaseStartedAt = Date.now();
          if (Date.now() - downloadPhaseStartedAt > DOWNLOAD_TIMEOUT_MS) {
            backendStarting = false;
            clearDownloadHeartbeat();
            reject(new Error("模型下载超时（30 分钟），请检查网络或代理后重试\n日志：" + backendLogPath()));
            return;
          }
          latestProgressText = formatDownloadText(dl);
          startDownloadHeartbeat();
          osd(latestProgressText);
          waitForBackend(url, elapsed).then(resolve, reject);
          return;
        }
        clearDownloadHeartbeat();
        var next = elapsed + 1;
        if (next > 180) {
          backendStarting = false;
          reject(new Error("本地模型服务启动超时（180 秒），请查看插件日志：" + backendLogPath()));
          return;
        }
        osd("等待本地模型服务启动 " + next + "s");
        waitForBackend(url, next).then(resolve, reject);
      }
      http.get(url, {}).then(function (reply) {
        if (reply && reply.statusCode === 200) {
          backendStarting = false;
          clearDownloadHeartbeat();
          downloadPhaseStartedAt = null;
          resolve(true);
        } else {
          retry();
        }
      }, retry);
    }, 1000);
  });
}

// Format a download status record into a single OSD line. Example:
// "下载 Hy-MT3 7B 模型 45% 3.9/8.7GB 12.3MB/s 剩余 6分"
function formatDownloadText(dl) {
  var done = Number(dl.done) || 0;
  var total = Number(dl.total) || 0;
  var percent = total > 0 ? Math.floor(done * 100 / total) : 0;
  var text = "下载模型 " + percent + "% " + formatBytes(done) + "/" + formatBytes(total);
  var speed = Number(dl.speed) || 0;
  if (speed > 0) {
    text += " " + formatBytes(speed) + "/s";
    if (done > 0 && total > done) {
      text += " 剩余 " + util.formatDuration((total - done) / speed);
    }
  }
  return text;
}

// Download progress changes once per second (same cadence as the poll). A
// short heartbeat keeps the line visible against mpv's ~1 s OSD auto-hide.
var DOWNLOAD_HEARTBEAT_MS = 1000;
// A stalled download must not wait forever: 30 minutes is far beyond a normal
// 8.7 GB fetch but still gives slow connections room to finish.
var DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;
var downloadPhaseStartedAt = null;
var downloadHeartbeatTimer = null;
var downloadHeartbeatToken = 0;

function clearDownloadHeartbeat() {
  downloadHeartbeatToken += 1;
  if (downloadHeartbeatTimer !== null) {
    clearInterval(downloadHeartbeatTimer);
    downloadHeartbeatTimer = null;
  }
}

function startDownloadHeartbeat() {
  if (downloadHeartbeatTimer !== null) return;
  var token = downloadHeartbeatToken;
  downloadHeartbeatTimer = setInterval(function () {
    if (token !== downloadHeartbeatToken || latestProgressText === null) return;
    var text = latestProgressText;
    setTimeout(function () {
      if (token === downloadHeartbeatToken) core.osd("[Hy-MT3] " + text);
    }, 0);
  }, DOWNLOAD_HEARTBEAT_MS);
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function backendLogPath() {
  return utils.resolvePath("@data/hy-mt3-backend.log");
}

// The bundled download wrapper writes byte-level progress here while fetching
// the GGUF model. The plugin polls it during waitForBackend() so a multi-GB
// first download shows real numbers instead of a silent "waiting" line.
function downloadStatusPath() {
  return utils.resolvePath("@data/hy-mt3-download.json");
}

// The detached start script writes the llama-server PID here. After a
// translation finishes the plugin kills that PID to release the ~8.7 GB model
// from memory instead of leaving the backend resident until IINA exits.
function backendPidPath() {
  return utils.resolvePath("@data/hy-mt3-server.pid");
}

function stopBackend() {
  // Always clear the starting flag: a previous launch may have completed, and
  // a killed server must not be mistaken for one still booting on next run.
  backendStarting = false;
  var pidPath = backendPidPath();
  var pid = "";
  try { pid = file.read(pidPath); } catch (e) { return; }
  if (!pid || typeof pid !== "string") return;
  pid = pid.trim();
  if (!/^\d+$/.test(pid)) return;
  try { file.write(pidPath, ""); } catch (e) {}
  return utils.exec("/bin/kill", [pid]).then(function () {
    return true;
  }, function () {
    return false;
  });
}

function readDownloadStatus() {
  try {
    var raw = file.read(downloadStatusPath());
    if (!raw || typeof raw !== "string") return null;
    var data = JSON.parse(raw);
    if (!data || typeof data !== "object") return null;
    return data;
  } catch (e) {
    return null;
  }
}

function formatBytes(bytes) {
  var n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return Math.round(n) + "B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + "KB";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + "MB";
  return (n / 1024 / 1024 / 1024).toFixed(2) + "GB";
}

function launchBackend(url) {
  var root = pluginRootPath();
  var script = root ? root + "/start-server.command" : null;
  if (!script || !file.exists(script)) {
    return Promise.reject(new Error("找不到插件内的启动脚本 start-server.command，请重新安装插件包"));
  }
  // Run the bundled script detached via nohup with all stdio redirected. This
  // avoids opening a Terminal window, and utils.exec returns as soon as the
  // short-lived `bash -c` wrapper exits while the server keeps running.
  var logPath = backendLogPath();
  // Clear stale fatal lines and any previous download status before retrying.
  try { file.write(logPath, ""); } catch (e) {}
  var statusPath = downloadStatusPath();
  try { file.write(statusPath, ""); } catch (e) {}
  var pidPath = backendPidPath();
  try { file.write(pidPath, ""); } catch (e) {}
  downloadPhaseStartedAt = null;
  // Match the backend slot count to the plugin's concurrency preference so
  // parallel batches are not queued behind too few slots.
  var parallel = Number(util.getPref(preferences, "concurrency", 4));
  if (!isFinite(parallel)) parallel = 4;
  parallel = Math.max(1, Math.min(8, Math.round(parallel)));
  var command = "HYMT_DOWNLOAD_STATUS=" + shellQuote(statusPath) +
    " HYMT_PID_FILE=" + shellQuote(pidPath) +
    " HYMT_PARALLEL=" + parallel +
    " nohup /bin/bash " + shellQuote(script) + " > " + shellQuote(logPath) + " 2>&1 < /dev/null &";
  return new Promise(function (resolve, reject) {
    setTimeout(function () {
      utils.exec("/bin/bash", ["-c", command]).then(function (result) {
        if (result && result.status !== 0) {
          backendStarting = false;
          reject(new Error("后台启动本地模型服务失败：" + (result.stderr || ("exit " + result.status))));
          return;
        }
        backendStarting = true;
        osd("正在后台启动本地模型服务（无窗口）...");
        waitForBackend(url, 0).then(resolve, reject);
      }, function (error) {
        backendStarting = false;
        reject(new Error("后台启动本地模型服务失败：" + formatError(error)));
      });
    }, 0);
  });
}

function ensureBackendReady(opts) {
  var url = healthEndpoint(opts.endpoint);
  return http.get(url, {}).then(function (reply) {
    // http.get resolves for HTTP error statuses too (only transport failures
    // reject). A 200 is the only proof the model is actually ready; anything
    // else means the server is up but still loading, so keep waiting instead
    // of sending a translation into a half-started backend.
    if (reply && reply.statusCode === 200) return true;
    return waitForBackend(url, 0);
  }, function () {
    if (backendStarting) return waitForBackend(url, 0);
    return launchBackend(url);
  });
}

function checkService() {
  var url = healthEndpoint(readOptions().endpoint);
  http.get(url, {}).then(function (reply) {
    if (reply && reply.statusCode === 200) {
      osd("本地 Hy-MT3 服务正常");
    } else {
      osd("服务返回 HTTP " + (reply ? reply.statusCode : "unknown"));
    }
  }, function (error) {
    alert("本地服务当前未运行（后端按需启动，翻译时会自动拉起）。\n" +
      "如需手动确认，可先执行一次翻译。\n日志：" + backendLogPath() + "\n" + formatError(error));
  });
}

menu.addItem(menu.item("翻译当前字幕", function () { translateCurrent(); }));
menu.addItem(menu.item("翻译当前字幕（双语）", function () { translateCurrent(true); }));
menu.addItem(menu.item("恢复原字幕轨", restoreOriginalTrack));
menu.addItem(menu.separator());
menu.addItem(menu.item("检查本地服务", checkService));

event.on("mpv.file-loaded", function () {
  lastTranslation = null;
});

osd("插件已加载，模型：Hy-MT3-7B（本地）");
