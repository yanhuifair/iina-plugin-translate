// In-player translation progress card, drawn with IINA's overlay API.
// The overlay is a web view layered on top of the video. We use "simple
// mode" and update its HTML as translation advances, then hide it when the
// translation finishes (success or failure). All overlay calls are routed
// through `schedule` so they run on IINA's main thread, like osd().
//
// This module is deliberately framework-free so it can be unit tested with a
// fake overlay object.

var STYLE = [
  "html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; }",
  ".hymt-card {",
  "  position: absolute; right: 24px; top: 24px; min-width: 310px;",
  "  padding: 14px 18px 16px;",
  "  font-family: -apple-system, 'PingFang SC', 'Helvetica Neue', sans-serif;",
  "  color: #fff; background: rgba(18, 22, 30, 0.82);",
  "  border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 12px;",
  "  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.38);",
  "  backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);",
  "}",
  ".hymt-title { font-size: 13px; font-weight: 600; letter-spacing: 0.3px;",
  "  color: #9fd8ff; margin-bottom: 10px; }",
  ".hymt-row { display: flex; align-items: baseline; justify-content: space-between;",
  "  margin-bottom: 8px; }",
  ".hymt-percent { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; }",
  ".hymt-detail { font-size: 12px; color: rgba(255, 255, 255, 0.72);",
  "  font-variant-numeric: tabular-nums; }",
  ".hymt-track { height: 7px; border-radius: 4px; overflow: hidden;",
  "  background: rgba(255, 255, 255, 0.16); }",
  ".hymt-fill { height: 100%; border-radius: 4px;",
  "  background: linear-gradient(90deg, #2f9bff, #6be0c0);",
  "  transition: width 0.18s ease-out; }"
].join("\n");

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Build the card markup. `percent` is 0-100, `detail` is a short status line
// such as "126/300 行 · 预计剩余 18s".
function progressMarkup(title, percent, detail) {
  var value = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  return '<div class="hymt-card">' +
    '<div class="hymt-title">' + escapeHtml(title || "Hy-MT3 字幕翻译") + "</div>" +
    '<div class="hymt-row">' +
    '<span class="hymt-percent">' + value + "%</span>" +
    '<span class="hymt-detail">' + escapeHtml(detail || "") + "</span>" +
    "</div>" +
    '<div class="hymt-track"><div class="hymt-fill" style="width:' + value + '%"></div></div>' +
    "</div>";
}

function formatEta(ms) {
  var seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (seconds < 60) return seconds + "s";
  if (seconds < 3600) return Math.floor(seconds / 60) + "分" + (seconds % 60) + "s";
  return Math.floor(seconds / 3600) + "时" + Math.floor(seconds % 3600 / 60) + "分";
}

// Average translation speed, matching util.formatRate. Inlined to keep this
// module dependency-free and unit-testable on its own.
function formatRate(done, elapsedMs) {
  var value = Math.max(0, Number(done) || 0);
  var elapsed = Math.max(0, Number(elapsedMs) || 0);
  if (value <= 0 || elapsed < 500) return null;
  var rate = value * 1000 / elapsed;
  if (!isFinite(rate) || rate <= 0) return null;
  return (rate >= 10 ? rate.toFixed(0) : rate.toFixed(1)) + "行/s";
}

// Compute percent + detail from a done/total/staredAt triple.
function stats(done, total, startedAt) {
  var count = Math.max(0, Number(total) || 0);
  var value = Math.max(0, Math.min(count, Number(done) || 0));
  var percent = count > 0 ? Math.floor(value * 100 / count) : 100;
  var detail = value + "/" + count + " 行";
  var elapsed = Date.now() - (Number(startedAt) || Date.now());
  var rate = formatRate(value, elapsed);
  if (rate) detail += " · " + rate;
  if (value > 0 && value < count) {
    detail += " · 预计剩余 " + formatEta(elapsed / value * (count - value));
  }
  return { percent: percent, detail: detail, rate: rate };
}

// Create a controller around an IINA overlay object.
// - overlay: iina.overlay (may be null in unsupported builds)
// - schedule: function(fn) that runs fn on the main thread (defaults to setTimeout 0)
function makeOverlayProgress(overlay, schedule) {
  var run = typeof schedule === "function" ? schedule : function (fn) { setTimeout(fn, 0); };
  var shown = false;
  var title = "Hy-MT3 字幕翻译";
  var lastPercent = -1;

  function safeCall(fn) {
    run(function () {
      try { fn(); } catch (e) { /* overlay is cosmetic; never break translation */ }
    });
  }

  return {
    start: function (cardTitle) {
      if (!overlay) return;
      title = cardTitle || title;
      lastPercent = -1;
      safeCall(function () {
        overlay.simpleMode();
        overlay.setStyle(STYLE);
        overlay.setClickable(false);
        overlay.setContent(progressMarkup(title, 0, "准备中…"));
        overlay.show();
      });
      shown = true;
    },
    // Accept either (percent, detail) or (done, total, startedAt).
    update: function (done, total, startedAt) {
      if (!overlay || !shown) return;
      var percent, detail;
      if (arguments.length >= 3) {
        var s = stats(done, total, startedAt);
        percent = s.percent;
        detail = s.detail;
      } else {
        percent = done;
        detail = total;
      }
      percent = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
      if (percent === lastPercent) return;
      lastPercent = percent;
      var markup = progressMarkup(title, percent, detail);
      safeCall(function () { overlay.setContent(markup); });
    },
    hide: function () {
      if (!overlay || !shown) return;
      shown = false;
      safeCall(function () { overlay.hide(); });
    },
    isShown: function () { return shown; }
  };
}

module.exports = {
  STYLE: STYLE,
  progressMarkup: progressMarkup,
  escapeHtml: escapeHtml,
  formatRate: formatRate,
  stats: stats,
  makeOverlayProgress: makeOverlayProgress
};
