const assert = require("assert");
const fs = require("fs");
const path = require("path");
const subtitle = require("../HyMTSubtitle.iinaplugin/lib/subtitle.js");
const translator = require("../HyMTSubtitle.iinaplugin/lib/translator.js");
const util = require("../HyMTSubtitle.iinaplugin/lib/util.js");
const overlayProgress = require("../HyMTSubtitle.iinaplugin/lib/overlay-progress.js");

const SRT = [
  "1",
  "00:00:01,000 --> 00:00:03,000",
  "Hello world.",
  "Second line.",
  "",
  "2",
  "00:00:04,000 --> 00:00:06,000",
  "Goodbye."
].join("\n");

const ASS = [
  "[Script Info]",
  "ScriptType: v4.00+",
  "",
  "[Events]",
  "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\i1}Hello\\Nworld",
  "Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,Goodbye, my friend"
].join("\n");

function testSrtRoundTrip() {
  const doc = subtitle.parse(SRT);
  assert.strictEqual(doc.format, "srt");
  assert.strictEqual(doc.segments.length, 2);
  assert.deepStrictEqual(doc.segments[0].lines, ["Hello world.", "Second line."]);
  const serialized = subtitle.serialize(doc);
  assert(serialized.includes("00:00:01,000 --> 00:00:03,000"));
  assert(serialized.includes("Second line."));
}

function testAssDialogueSplit() {
  const line = "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\i1}Hello, world";
  const parts = subtitle.splitAssDialogue(line);
  assert(parts, "Dialogue line should split");
  assert.strictEqual(parts.text, "{\\i1}Hello, world");
  assert(parts.prefix.endsWith(",,"));
}

function testStripApplyTags() {
  // Tags never reach the model: only plain text is sent, and the ORIGINAL tags
  // are re-applied. The model cannot corrupt a tag it never saw.
  const source = "{\\i1}Hello\\Nworld <i>tag</i>";
  const stripped = subtitle.stripTags(source, true);
  assert(!stripped.text.includes("{"), "ASS tag should be removed from prompt");
  assert(!stripped.text.includes("<i>"), "HTML tag should be removed from prompt");
  assert(!stripped.text.includes("\\N"), "hard line break should be removed from prompt");
  assert.strictEqual(subtitle.applyTags(stripped.text, stripped, true),
    "{\\i1}<i>" + stripped.text + "</i>",
    "mixed tags are re-applied in source order around the text");

  // Regression: the exact case the user reported. A two-line <i> block is
  // merged into one sentence, tags stripped, then reapplied around the
  // translation. Output must be one line with <i>...</i> and no ⟦ ⟩ junk.
  const merged = subtitle.mergeSegmentLines(["<i>We lay silent.", "In our piss and shit.</i>"]);
  assert.strictEqual(merged, "<i>We lay silent. In our piss and shit.</i>");
  const userStripped = subtitle.stripTags(merged, true);
  assert.strictEqual(userStripped.text, "We lay silent. In our piss and shit.");
  const translated = "我们沉默地躺着。浸在我们的尿和屎里。";
  const userOut = subtitle.applyTags(translated, userStripped, true);
  assert.strictEqual(userOut, "<i>我们沉默地躺着。浸在我们的尿和屎里。</i>");
  assert(!/[⟦⟧⟨⟩]/.test(userOut), "no placeholder glyph may leak into output");

  // Opening and closing tags keep their ends even when the sentence length
  // changes drastically after translation.
  const pair = subtitle.stripTags("<b>bold</b>", true);
  assert.strictEqual(pair.leading, "<b>");
  assert.strictEqual(pair.trailing, "</b>");
  assert.strictEqual(subtitle.applyTags("粗体", pair, true), "<b>粗体</b>");

  // ASS override tags on a single line, with \N removed for the one-line rule.
  const ass = subtitle.stripTags("{\\i1}Hello\\Nworld{\\i0}", true);
  assert.strictEqual(ass.text, "Hello world");
  assert.strictEqual(subtitle.applyTags("你好世界", ass, true), "{\\i1}你好世界{\\i0}");

  // keepTags false: no tag handling at all, text passed through untouched.
  const off = subtitle.stripTags("<i>Hello</i>", false);
  assert.strictEqual(off.text, "<i>Hello</i>");
  assert.strictEqual(subtitle.applyTags("你好", off, false), "你好");

  // Plain digits in translated text are unaffected (no placeholder parsing).
  const plain = subtitle.stripTags("plain", true);
  assert.strictEqual(subtitle.applyTags("普通文本 123 和 456", plain, true),
    "普通文本 123 和 456");
}

function testPromptAndBody() {
  const opts = { targetLang: "en", sourceLang: "ja", batchSize: 3, model: "hy-mt3-7b" };
  const prompt = translator.buildPrompt(["a", "b"], opts, false);
  assert(prompt.includes("逐行翻译为英语"));
  assert(prompt.includes("原文语言是日语"));
  assert(prompt.includes("严格输出 2 行"));
  assert(prompt.includes("【1】a\n【2】b"));
  const body = translator.buildBody(["a", "b"], opts, false);
  assert.strictEqual(body.model, "hy-mt3-7b");
  assert.strictEqual(body.messages[0].role, "user");
  assert.strictEqual(body.stream, false);
  assert.strictEqual(body.temperature, 0.7);
  assert.strictEqual(body.top_p, 0.6);
  assert.strictEqual(body.top_k, 20);
}

function testParseReply() {
  const reply = { statusCode: 200, data: { choices: [{ message: { content: "【1】译文一\n【2】译文二" } }] } };
  assert.deepStrictEqual(translator.parseReply(reply, 2), ["译文一", "译文二"]);
  assert.strictEqual(translator.parseReply(reply, 3), null);
  const tolerant = { statusCode: 200, data: { choices: [{ message: { content: "【1}译文一\n【2】译文二" } }] } };
  assert.deepStrictEqual(translator.parseReply(tolerant, 2), ["译文一", "译文二"]);
  const missing = { statusCode: 200, data: { choices: [{ message: { content: "【1】只有一行" } }] } };
  assert.strictEqual(translator.parseReply(missing, 2), null, "missing numbered lines must fail alignment");
  const plain = { statusCode: 200, data: { choices: [{ message: { content: "译文一\n译文二" } }] } };
  assert.deepStrictEqual(translator.parseReply(plain, 2), ["译文一", "译文二"]);
}

function makeHttp(handler) {
  return {
    post(url, options) {
      return Promise.resolve(handler(url, options));
    }
  };
}

function echoHttp(counter) {
  return makeHttp((url, options) => {
    counter.count += 1;
    assert.strictEqual(url, "http://127.0.0.1:9931/v1/chat/completions");
    assert.strictEqual(options.headers["Content-Type"], "application/json");
    const prompt = options.data.messages[0].content;
    const parts = prompt.split("\n\n");
    const sourceLines = parts[parts.length - 1]
      .split("\n")
      .filter((line) => /^【\d+】/.test(line))
      .map((line) => line.replace(/^【\d+】\s*/, ""));
    const translated = sourceLines.map((line, i) => "【" + (i + 1) + "】译:" + line);
    return {
      statusCode: 200,
      data: { choices: [{ message: { content: translated.join("\n") } }] }
    };
  });
}

async function testTranslateDocument() {
  const counter = { count: 0 };
  const opts = {
    endpoint: "http://127.0.0.1:9931/v1/chat/completions",
    sourceLang: "auto",
    targetLang: "中文",
    batchSize: 2,
    keepTags: true
  };
  const deps = { http: echoHttp(counter), console: { warn() {} } };
  const doc = subtitle.parse(SRT);
  const result = await translator.translateDocument(doc, opts, deps);
  assert.strictEqual(counter.count, 1, "2 merged sentences / batch size 2 = 1 request");
  assert.strictEqual(result.segments[0].lines.length, 1, "each block becomes a single line");
  assert.strictEqual(result.segments[0].lines[0], "译:Hello world. Second line.");
  assert.strictEqual(result.segments[1].lines[0], "译:Goodbye.");
  assert(subtitle.serialize(result).includes("00:00:04,000 --> 00:00:06,000"));

  // No cache: a second pass must call the model again.
  await translator.translateDocument(subtitle.parse(SRT), opts, deps);
  assert.strictEqual(counter.count, 2, "every pass should retranslate all sentences");
}

async function testBilingualDocument() {
  const counter = { count: 0 };
  const opts = {
    endpoint: "http://127.0.0.1:9931/v1/chat/completions",
    targetLang: "中文",
    batchSize: 10,
    bilingual: true,
    bilingualOrder: "original-first"
  };
  const deps = { http: echoHttp(counter), console: { warn() {} } };
  const result = await translator.translateDocument(subtitle.parse(SRT), opts, deps);
  // Merged into one sentence, then one original + one translated line.
  assert.deepStrictEqual(result.segments[0].lines, [
    "Hello world. Second line.",
    "译:Hello world. Second line."
  ]);
  assert(subtitle.serialize(result).includes("译:Hello world. Second line."));

  const reversed = await translator.translateDocument(subtitle.parse(SRT), {
    endpoint: opts.endpoint,
    targetLang: "中文",
    batchSize: 10,
    bilingual: true,
    bilingualOrder: "translation-first"
  }, deps);
  assert.deepStrictEqual(reversed.segments[0].lines.slice(0, 2), [
    "译:Hello world. Second line.",
    "Hello world. Second line."
  ]);
}

async function testFallbackReturnsOriginal() {
  const badHttp = makeHttp(() => ({
    statusCode: 200,
    data: { choices: [{ message: { content: "" } }] }
  }));
  const opts = {
    endpoint: "http://127.0.0.1:9931/v1/chat/completions",
    targetLang: "中文",
    batchSize: 10
  };
  const result = await translator.translateLines(["Hello.", "World."], opts, {
    http: badHttp,
    console: { warn() {} }
  });
  assert.deepStrictEqual(result, ["Hello.", "World."], "fallback should return original text");
}

async function testRetryOnNetworkError() {
  let attempts = 0;
  const flakyHttp = makeHttp(() => {
    attempts += 1;
    if (attempts === 1) return Promise.reject(new Error("connection refused"));
    return {
      statusCode: 200,
      data: { choices: [{ message: { content: "OK1\nOK2" } }] }
    };
  });
  const opts = {
    endpoint: "http://127.0.0.1:9931/v1/chat/completions",
    targetLang: "中文",
    batchSize: 10
  };
  const result = await translator.translateLines(["a", "b"], opts, {
    http: flakyHttp,
    console: { warn() {} }
  });
  assert.strictEqual(attempts, 2);
  assert.deepStrictEqual(result, ["OK1", "OK2"]);
}

async function testTagsStrippedBeforeModelAndMergedToOneLine() {
  // End-to-end regression for the user's exact case:
  //   <i>We lay silent.\nIn our piss and shit.</i>
  // Requirements: merge to one line, strip tags before the model sees them,
  // re-apply original tags, output one line, no ⟦ ⟩ placeholder junk.
  const srt = [
    "1",
    "00:00:01,000 --> 00:00:03,000",
    "<i>We lay silent.",
    "In our piss and shit.</i>"
  ].join("\n");
  let promptSeen = "";
  const http = makeHttp((url, options) => {
    promptSeen = options.data.messages[0].content;
    // Model echoes the numbered plain text; it never sees a tag.
    const content = "【1】我们沉默地躺着。浸在我们的尿和屎里。";
    return { statusCode: 200, data: { choices: [{ message: { content } }] } };
  });
  const result = await translator.translateDocument(subtitle.parse(srt), {
    endpoint: "http://x", targetLang: "中文", batchSize: 10, keepTags: true
  }, { http, console: { warn() {} } });

  assert(!promptSeen.includes("<i>"), "model prompt must not contain source tags");
  assert(!promptSeen.includes("⟦"), "model prompt must not contain placeholders");
  assert(promptSeen.includes("We lay silent. In our piss and shit."),
    "model should receive the merged plain sentence");
  assert.strictEqual(result.segments[0].lines.length, 1, "result must be a single line");
  assert.strictEqual(result.segments[0].lines[0],
    "<i>我们沉默地躺着。浸在我们的尿和屎里。</i>");
  assert(!/[⟦⟧⟨⟩]/.test(result.segments[0].lines[0]), "no placeholder glyph in output");
}

function testOutputPathUsesVideoBaseName() {
  // Output must be exactly the video's base name + subtitle extension, with
  // no language or bilingual suffix: movie.mkv -> movie.srt.
  assert.strictEqual(util.makeOutputPath("/videos/movie.mkv", "/subs/eng.srt", "中文", false), "/videos/movie.srt");
  assert.strictEqual(util.makeOutputPath("/videos/movie.mp4", "/subs/eng.srt", "中文", true), "/videos/movie.srt");
  assert.strictEqual(util.makeOutputPath("/videos/电影.mkv", "/subs/eng.ass", "中文", false), "/videos/电影.ass");
  assert.strictEqual(util.makeOutputPath("/videos/movie.mkv", "@sub/3", "中文", false), "/videos/movie.srt");
}

function testProgressFormat() {
  const mid = util.formatProgress(5, 10, 10000);
  assert(mid.includes("50%"), "progress should include a percentage");
  assert(mid.includes("5/10"), "progress should include raw counts");
  assert(mid.includes("预计剩余 10秒"), "progress should estimate remaining time");
  assert.strictEqual(mid.match(/[█░]/g).length, 10, "progress bar should have 10 cells");
  const done = util.formatProgress(10, 10, 10000);
  assert(done.includes("100%"));
  assert(!done.includes("预计剩余"), "final progress should not show ETA");
  assert.strictEqual(util.formatProgress(0, 0, 0), "100% (0/0 行) [██████████]");
  assert.strictEqual(util.formatDuration(65), "1分5秒");
  assert.strictEqual(util.formatDuration(3661), "1时1分");
  // Average speed: done / elapsed. Too-short samples are suppressed so the
  // first batch does not show a misleadingly high rate.
  assert.strictEqual(util.formatRate(50, 10000), "5.0行/s");
  assert.strictEqual(util.formatRate(450, 10000), "45行/s");
  assert.strictEqual(util.formatRate(5, 100), null, "sub-500ms sample should be suppressed");
  assert.strictEqual(util.formatRate(0, 10000), null, "zero done should have no rate");
}

function testOverlayProgress() {
  const markup = overlayProgress.progressMarkup("HY<MT3", 42, "126/300 行");
  assert(markup.includes("42%"), "card should show percent");
  assert(markup.includes("width:42%"), "card bar should reflect percent");
  assert(markup.includes("HY&lt;MT3"), "card should escape HTML in title");
  assert(markup.includes("126/300 行"), "card should show detail line");

  const s = overlayProgress.stats(50, 200, Date.now() - 10000);
  assert.strictEqual(s.percent, 25, "stats should compute percent");
  assert(s.detail.includes("50/200"), "stats should include counts");
  assert(s.detail.includes("5.0行/s"), "stats should include average speed");
  assert(s.detail.includes("预计剩余"), "stats should estimate remaining time");

  // Controller drives the overlay and hides on completion.
  const calls = [];
  const fake = {
    simpleMode() { calls.push("simpleMode"); },
    setStyle(css) { calls.push("setStyle:" + (css.length > 0)); },
    setClickable(v) { calls.push("clickable:" + v); },
    setContent(html) { calls.push("content:" + html); },
    show() { calls.push("show"); },
    hide() { calls.push("hide"); }
  };
  const sync = (fn) => fn();
  const card = overlayProgress.makeOverlayProgress(fake, sync);
  card.start("标题");
  card.update(5, 10, Date.now() - 1000);
  card.update(10, 10, Date.now() - 1000);
  card.hide();
  assert(calls.includes("show"), "start should show the overlay");
  assert(calls.includes("hide"), "hide should hide the overlay");
  assert(calls.some((c) => c.startsWith("content:") && c.includes("100%")), "card should reach 100%");
  assert.strictEqual(calls.filter((c) => c === "hide").length, 1, "hide should be idempotent");
}

function testPreferencePageBindings() {
  const root = path.join(__dirname, "..", "HyMTSubtitle.iinaplugin");
  const html = fs.readFileSync(path.join(root, "preferences.html"), "utf8");
  const info = JSON.parse(fs.readFileSync(path.join(root, "Info.json"), "utf8"));
  const keys = Object.keys(info.preferenceDefaults);
  for (const key of keys) {
    if (key === "bilingualOrder") {
      // IINA binds radio groups through name, not data-pref-key.
      assert(html.includes(`name="${key}"`), `radio group ${key} must be bound by name`);
    } else {
      assert(html.includes(`data-pref-key="${key}"`), `preference ${key} must have a bound input`);
    }
  }
}

async function testConcurrentTranslation() {
  // 12 lines / batch 2 = 6 batches. Make later batches finish FIRST so we can
  // prove results are written back by offset (order must never shuffle) and
  // progress never goes backwards.
  const total = 12;
  const lines = Array.from({ length: total }, (_, i) => "L" + (i + 1));
  let inFlight = 0;
  let peak = 0;
  let batchIndex = 0;
  const progress = [];

  const delayedHttp = {
    post(url, options) {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      const prompt = options.data.messages[0].content;
      const nums = [...prompt.matchAll(/【(\d+)】/g)].map((m) => Number(m[1]));
      const mine = batchIndex++;
      // Reply uses batch-local numbering (parseReply expects 1..batchSize),
      // but the text carries a GLOBAL id so we can verify write-back order.
      const out = nums.map((n) => "【" + n + "】T" + (mine * 2 + n));
      // Reverse completion order: batch 0 finishes last.
      const delay = (6 - mine) * 8;
      return new Promise((resolve) => setTimeout(() => {
        inFlight -= 1;
        resolve({ statusCode: 200, data: { choices: [{ message: { content: out.join("\n") } }] } });
      }, delay));
    }
  };

  const result = await translator.translateLines(lines, {
    endpoint: "http://x", batchSize: 2, concurrency: 3
  }, { http: delayedHttp, console: { warn() {} } }, (done, count) => {
    progress.push(done + "/" + count);
  });

  assert.deepStrictEqual(result, lines.map((_, i) => "T" + (i + 1)),
    "concurrent batches must keep source order");
  assert(peak <= 3, "concurrency must be capped at 3, saw " + peak);
  assert(peak > 1, "batches must actually overlap, peak was " + peak);
  const values = progress.map((p) => Number(p.split("/")[0]));
  for (let i = 1; i < values.length; i += 1) {
    assert(values[i] >= values[i - 1], "progress must never go backwards");
  }
  assert.strictEqual(values[values.length - 1], total, "progress must reach total");
}

async function testConcurrentFailureSettles() {
  // Every batch fails (including requestBatch's automatic retry), so the
  // whole promise must reject rather than hang or silently return originals.
  const http = {
    post() { return Promise.reject(new Error("boom")); }
  };
  let settled = false;
  try {
    await translator.translateLines(["a", "b", "c"], {
      endpoint: "http://x", batchSize: 1, concurrency: 3
    }, { http, console: { warn() {} } });
  } catch (error) {
    settled = true;
    assert(/boom/.test(error.message), "original failure reason should propagate");
  }
  assert(settled, "a failed batch must reject rather than hang");
}

async function main() {
  testSrtRoundTrip();
  testAssDialogueSplit();
  testStripApplyTags();
  testPromptAndBody();
  testParseReply();
  testOutputPathUsesVideoBaseName();
  testProgressFormat();
  testOverlayProgress();
  await testTranslateDocument();
  await testBilingualDocument();
  await testFallbackReturnsOriginal();
  await testRetryOnNetworkError();
  await testTagsStrippedBeforeModelAndMergedToOneLine();
  await testConcurrentTranslation();
  await testConcurrentFailureSettles();
  testPreferencePageBindings();
  console.log("All 16 tests passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
