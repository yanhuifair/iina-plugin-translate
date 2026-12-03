// Small helpers that do not rely on Node or browser globals.

function getPref(preferences, key, fallback) {
  var value = null;
  try {
    value = preferences.get(key);
  } catch (e) {
    value = null;
  }
  if (value === null || value === undefined || value === "") return fallback;
  return value;
}

function readJson(file, path, fallback) {
  try {
    if (!file.exists(path)) return fallback;
    return JSON.parse(file.read(path));
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, path, value) {
  try {
    file.write(path, JSON.stringify(value));
    return true;
  } catch (e) {
    return false;
  }
}

function dirname(path) {
  var index = String(path).lastIndexOf("/");
  return index < 0 ? "" : String(path).slice(0, index);
}

function basename(path) {
  return String(path).slice(String(path).lastIndexOf("/") + 1);
}

function extname(path) {
  var name = basename(path);
  var index = name.lastIndexOf(".");
  return index < 0 ? "" : name.slice(index).toLowerCase();
}

function stripExtension(path) {
  var ext = extname(path);
  return ext ? String(path).slice(0, String(path).length - ext.length) : String(path);
}

function formatDuration(seconds) {
  var total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return total + "秒";
  var minutes = Math.floor(total / 60);
  var rest = total % 60;
  if (minutes < 60) return minutes + "分" + (rest ? rest + "秒" : "");
  var hours = Math.floor(minutes / 60);
  var minutePart = minutes % 60;
  return hours + "时" + (minutePart ? minutePart + "分" : "");
}

function formatProgress(done, total, elapsedMs) {
  var count = Math.max(0, Number(total) || 0);
  var value = Math.max(0, Math.min(count, Number(done) || 0));
  var percent = count > 0 ? Math.floor(value * 100 / count) : 100;
  var filled = Math.round(percent / 10);
  var bar = "";
  for (var i = 0; i < 10; i += 1) bar += i < filled ? "\u2588" : "\u2591";
  var text = percent + "% (" + value + "/" + count + " 行) [" + bar + "]";
  if (value > 0 && value < count) {
    var remainingMs = (Number(elapsedMs) || 0) / value * (count - value);
    if (remainingMs > 0) text += " 预计剩余 " + formatDuration(remainingMs / 1000);
  }
  return text;
}

// Average translation speed as "X.X 行/s". Returns null until there is enough
// elapsed time to produce a stable number (a sub-second sample would show a
// misleadingly high rate on the first batch).
function formatRate(done, elapsedMs) {
  var value = Math.max(0, Number(done) || 0);
  var elapsed = Math.max(0, Number(elapsedMs) || 0);
  if (value <= 0 || elapsed < 500) return null;
  var rate = value * 1000 / elapsed;
  if (!isFinite(rate) || rate <= 0) return null;
  return (rate >= 10 ? rate.toFixed(0) : rate.toFixed(1)) + "行/s";
}

// Output next to the video with the video's exact base name, so IINA and mpv
// auto-associate it: movie.mkv -> movie.srt (or movie.ass). targetLang and
// bilingual are kept in the signature for callers but no longer affect the
// file name -- the translated file is always the video's same-named subtitle.
function makeOutputPath(videoPath, sourcePath, targetLang, bilingual) {
  var baseSource = String(videoPath || sourcePath || "subtitle");
  if (baseSource.charAt(0) === "@") baseSource = String(sourcePath || "subtitle");
  var ext = extname(sourcePath) === ".ass" ? ".ass" : ".srt";
  var dir = dirname(baseSource);
  var name = stripExtension(basename(baseSource)) + ext;
  return (dir ? dir + "/" : "") + name;
}

module.exports = {
  getPref: getPref,
  readJson: readJson,
  writeJson: writeJson,
  dirname: dirname,
  basename: basename,
  extname: extname,
  stripExtension: stripExtension,
  makeOutputPath: makeOutputPath,
  formatDuration: formatDuration,
  formatProgress: formatProgress,
  formatRate: formatRate
};
