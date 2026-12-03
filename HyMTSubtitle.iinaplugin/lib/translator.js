// Local Hy-MT3 translation client. Uses an OpenAI-compatible chat completions
// endpoint exposed by llama-server. No remote service is contacted.

var subtitle = require("./subtitle.js");

var LANG_NAMES = {
  auto: "auto",
  "zh-hans": "中文",
  "zh-hant": "繁體中文",
  zh: "中文",
  en: "英语",
  ja: "日语",
  ko: "韩语",
  fr: "法语",
  de: "德语",
  es: "西班牙语",
  pt: "葡萄牙语",
  ru: "俄语",
  it: "意大利语",
  ar: "阿拉伯语",
  th: "泰语",
  vi: "越南语",
  id: "印度尼西亚语",
  hi: "印地语"
};

function normalizeLang(value) {
  var raw = String(value == null ? "" : value).trim();
  var key = raw.toLowerCase().replace("_", "-");
  if (Object.prototype.hasOwnProperty.call(LANG_NAMES, key)) return LANG_NAMES[key];
  return raw;
}

function numberOr(value, fallback) {
  var n = Number(value);
  return isFinite(n) ? n : fallback;
}

function buildPrompt(lines, opts, retry) {
  var target = normalizeLang(opts.targetLang || "中文");
  var source = normalizeLang(opts.sourceLang || "auto");
  var prompt = "将以下带序号的文本逐行翻译为" + target + "，注意只需要输出翻译后的结果，不要额外解释。\n";
  prompt += "要求：严格输出 " + lines.length + " 行，每行格式为【序号】译文，一行对应一行；";
  prompt += "不要合并或拆分句子，不要输出序号之外的说明；只输出译文文字本身，不要添加任何标签、标记或符号。";
  if (source && source !== "auto") {
    prompt += "原文语言是" + source + "。";
  }
  prompt += "\n\n";
  for (var i = 0; i < lines.length; i += 1) {
    prompt += "【" + (i + 1) + "】" + lines[i] + "\n";
  }
  if (retry) {
    prompt += "\n再次强调：必须恰好输出 " + lines.length + " 行，每行以【序号】开头，不要合并行。";
  }
  return prompt;
}

function buildBody(lines, opts, retry) {
  return {
    model: opts.model || "hy-mt3-7b",
    messages: [{ role: "user", content: buildPrompt(lines, opts, retry) }],
    stream: false,
    temperature: numberOr(opts.temperature, 0.7),
    top_p: numberOr(opts.topP, 0.6),
    top_k: Math.round(numberOr(opts.topK, 20)),
    repeat_penalty: numberOr(opts.repeatPenalty, 1.05),
    max_tokens: Math.round(numberOr(opts.maxTokens, 1024))
  };
}

function cleanLine(value) {
  var line = String(value == null ? "" : value).trim();
  line = line.replace(/^```[a-zA-Z]*\s*/, "").replace(/```$/, "").trim();
  line = line.replace(/^(译文|翻译|Translation)\s*[:：]\s*/i, "");
  return line;
}

function parseReply(reply, expected) {
  var data = reply && reply.data;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch (e) {
      data = null;
    }
  }
  var choice = data && data.choices && data.choices[0];
  var content = choice && ((choice.message && choice.message.content) || choice.text || "");
  var lines = String(content).split(/\r?\n/);
  var found = {};
  for (var i = 0; i < lines.length; i += 1) {
    var text = lines[i].trim();
    var m = /^【(\d+)/.exec(text);
    if (!m) continue;
    var n = Number(m[1]);
    if (n < 1 || n > expected) continue;
    var rest = text.slice(m[0].length).replace(/^[】\]}\s]+/, "");
    var cleaned = cleanLine(rest);
    if (cleaned.length > 0) found[n] = cleaned;
  }
  if (Object.keys(found).length > 0) {
    var result = [];
    for (var j = 1; j <= expected; j += 1) {
      if (typeof found[j] !== "string") return null;
      result.push(found[j]);
    }
    return result;
  }
  // Tolerate models that ignore numbering and emit one plain line per input.
  var plain = [];
  for (var k = 0; k < lines.length; k += 1) {
    var line = cleanLine(lines[k]);
    if (line.length > 0) plain.push(line);
  }
  return plain.length === expected ? plain : null;
}

function callChat(body, opts, deps) {
  return deps.http.post(opts.endpoint, {
    headers: { "Content-Type": "application/json" },
    data: body
  }).then(function (reply) {
    if (reply && reply.statusCode && reply.statusCode >= 300) {
      throw new Error("HTTP " + reply.statusCode + " " + (reply.reason || ""));
    }
    return reply;
  });
}

// If the model merges or splits subtitle lines, alignment fails. Split the
// batch in half and translate each half separately instead of falling back to
// the original text (which produced two English lines in bilingual mode).
function splitBatch(lines, opts, deps) {
  if (lines.length <= 1) return Promise.resolve({ lines: null, raw: null });
  var mid = Math.ceil(lines.length / 2);
  return requestBatch(lines.slice(0, mid), opts, deps, false).then(function (a) {
    return requestBatch(lines.slice(mid), opts, deps, false).then(function (b) {
      return { lines: a.lines && b.lines ? a.lines.concat(b.lines) : null, raw: null };
    });
  });
}

function requestBatch(lines, opts, deps, retry) {
  return callChat(buildBody(lines, opts, retry), opts, deps).then(function (reply) {
    var parsed = parseReply(reply, lines.length);
    if (parsed || retry) return { lines: parsed, raw: reply };
    if (deps.console && deps.console.warn) {
      deps.console.warn("Hy-MT3 line alignment failed; splitting batch of " + lines.length);
    }
    return splitBatch(lines, opts, deps);
  }, function (error) {
    if (deps.console && deps.console.warn) {
      deps.console.warn("Hy-MT3 request failed: " + (error && error.message ? error.message : String(error)));
    }
    if (!retry) return requestBatch(lines, opts, deps, true);
    throw error;
  });
}

// No translation cache: every run calls the local model so the output always
// reflects the current preferences and cannot be poisoned by stale entries.
// Batches run concurrently (llama-server exposes several slots by default);
// results are written back by offset so subtitle order is never shuffled, and
// progress only advances on completed batches so it never goes backwards.
function translateLines(lines, opts, deps, onProgress) {
  var batchSize = Math.max(1, Math.min(40, Math.round(numberOr(opts.batchSize, 12))));
  var concurrency = Math.max(1, Math.min(8, Math.round(numberOr(opts.concurrency, 4))));
  var results = new Array(lines.length);
  var completed = 0;
  var failed = false;
  var failure = null;

  var batches = [];
  for (var offset = 0; offset < lines.length; offset += batchSize) {
    var end = Math.min(offset + batchSize, lines.length);
    batches.push({ offset: offset, lines: lines.slice(offset, end) });
  }
  if (batches.length === 0) {
    if (onProgress) onProgress(0, 0);
    return Promise.resolve(results);
  }

  return new Promise(function (resolve, reject) {
    var next = 0;
    var active = 0;
    var settled = false;

    function finish() {
      if (settled) return;
      settled = true;
      if (failed) {
        reject(failure);
      } else {
        // Last completed batch already reported the final count; do not
        // emit a duplicate update that would re-trigger OSD/overlay refresh.
        resolve(results);
      }
    }

    function pump() {
      while (!failed && active < concurrency && next < batches.length) {
        var batch = batches[next++];
        active += 1;
        (function (batch) {
          requestBatch(batch.lines, opts, deps, false).then(function (out) {
            var translated = out.lines || batch.lines;
            for (var k = 0; k < batch.lines.length; k += 1) {
              var value = translated[k];
              if (typeof value !== "string" || value.length === 0) value = batch.lines[k];
              results[batch.offset + k] = value;
            }
            completed += batch.lines.length;
            if (onProgress) onProgress(completed, lines.length);
          }, function (error) {
            if (!failed) {
              failed = true;
              failure = error;
            }
          }).then(function () {
            active -= 1;
            if (!failed && next < batches.length) {
              pump();
            } else if (active === 0) {
              finish();
            }
          });
        })(batch);
      }
      if (!failed && next >= batches.length && active === 0) finish();
    }

    pump();
  });
}

function translateDocument(doc, opts, deps, onProgress) {
  // Each subtitle block is merged into a single sentence before translation.
  // Styling is stripped first and re-applied afterwards, so the model only
  // ever sees plain text and can never corrupt a tag into the output.
  var units = [];
  var keepTags = opts.keepTags !== false;
  var i;

  for (i = 0; i < doc.segments.length; i += 1) {
    var segment = doc.segments[i];
    var merged = subtitle.mergeSegmentLines(segment.lines);
    if (String(merged).trim().length === 0) {
      units.push({ skip: true, value: "", segmentIndex: i });
    } else {
      var stripped = subtitle.stripTags(merged, keepTags);
      units.push({ skip: false, value: stripped.text, stripped: stripped, merged: merged, segmentIndex: i });
    }
  }

  var texts = [];
  for (i = 0; i < units.length; i += 1) {
    if (!units[i].skip) texts.push(units[i].value);
  }

  return translateLines(texts, opts, deps, onProgress).then(function (translated) {
    var cursor = 0;
    var translationFirst = opts.bilingualOrder === "translation-first";
    for (var u = 0; u < units.length; u += 1) {
      var unit = units[u];
      var seg = doc.segments[unit.segmentIndex];
      if (unit.skip) {
        seg.lines = [""];
        continue;
      }
      var output = translated[cursor++];
      var translatedLine = subtitle.applyTags(output, unit.stripped, keepTags);
      if (opts.bilingual) {
        // Both original and translation are one line each.
        seg.lines = translationFirst
          ? [translatedLine, unit.merged]
          : [unit.merged, translatedLine];
      } else {
        seg.lines = [translatedLine];
      }
    }

    for (i = 0; i < doc.segments.length; i += 1) {
      doc.segments[i].text = doc.segments[i].lines.join("\n");
    }
    return doc;
  });
}

module.exports = {
  LANG_NAMES: LANG_NAMES,
  normalizeLang: normalizeLang,
  buildPrompt: buildPrompt,
  buildBody: buildBody,
  parseReply: parseReply,
  translateLines: translateLines,
  translateDocument: translateDocument
};
