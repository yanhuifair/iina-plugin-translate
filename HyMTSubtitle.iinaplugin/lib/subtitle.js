// SRT / ASS subtitle parsing and serialization.
// Kept dependency-free so it can also run under Node for tests.

function normalizeNewlines(text) {
  return String(text == null ? "" : text).replace(/\r\n?/g, "\n");
}

function parseSrt(content) {
  var blocks = normalizeNewlines(content).split(/\n\s*\n/);
  var segments = [];
  for (var i = 0; i < blocks.length; i += 1) {
    var lines = blocks[i].split("\n");
    var timingIndex = -1;
    for (var j = 0; j < lines.length; j += 1) {
      if (lines[j].indexOf("-->") >= 0) {
        timingIndex = j;
        break;
      }
    }
    if (timingIndex < 0) continue;
    var textLines = lines.slice(timingIndex + 1);
    segments.push({
      format: "srt",
      timing: lines[timingIndex].trim(),
      text: textLines.join("\n"),
      lines: textLines
    });
  }
  return { format: "srt", header: [], segments: segments };
}

// Split an ASS Dialogue line after its 9th comma. The remaining part is the text field.
function splitAssDialogue(line) {
  var commas = 0;
  for (var i = 0; i < line.length; i += 1) {
    if (line.charAt(i) === ",") {
      commas += 1;
      if (commas === 9) {
        return { prefix: line.slice(0, i + 1), text: line.slice(i + 1) };
      }
    }
  }
  return null;
}

function parseAss(content) {
  var lines = normalizeNewlines(content).split("\n");
  var header = [];
  var segments = [];
  for (var i = 0; i < lines.length; i += 1) {
    var line = lines[i];
    if (/^Dialogue:\s*/i.test(line)) {
      var parts = splitAssDialogue(line);
      if (!parts) continue;
      var text = parts.text;
      segments.push({
        format: "ass",
        timing: parts.prefix,
        text: text,
        lines: [text]
      });
    } else {
      header.push(line);
    }
  }
  return { format: "ass", header: header, segments: segments };
}

function parse(content) {
  var text = normalizeNewlines(content);
  if (/^\[Script Info\]/m.test(text) || /^Dialogue:\s*/mi.test(text)) {
    return parseAss(text);
  }
  return parseSrt(text);
}

function serializeSrt(doc) {
  var blocks = [];
  for (var i = 0; i < doc.segments.length; i += 1) {
    var segment = doc.segments[i];
    blocks.push((i + 1) + "\n" + segment.timing + "\n" + segment.lines.join("\n"));
  }
  return blocks.join("\n\n") + "\n";
}

function serializeAss(doc) {
  var out = doc.header.slice();
  for (var i = 0; i < doc.segments.length; i += 1) {
    var segment = doc.segments[i];
    out.push(segment.timing + segment.lines.join("\\N"));
  }
  return out.join("\n") + "\n";
}

function serialize(doc) {
  return doc.format === "ass" ? serializeAss(doc) : serializeSrt(doc);
}

// --- Tag handling ---------------------------------------------------------
// Styling must never reach the translation model: the model can rewrite or
// echo placeholders back (e.g. turn ⟦0⟧ into ⟦0⟩), leaving junk in the SRT.
// Instead we strip every tag before translating and re-apply the ORIGINAL tags
// to the translated text, so output styling is identical to the source.

// Tags that are opened before text and closed after it, e.g. <i> ... </i> or
// {\i1} ... {\i0}. Keeping their relative order on re-apply preserves styling.
function stripTags(text, keepTags) {
  var source = String(text == null ? "" : text);
  if (!keepTags) return { text: source, tokens: [], leading: "", trailing: "", middle: "" };

  var tokens = [];
  // \N is an ASS hard line break: the block is being merged into one line, so
  // drop it (turn it into a space) and never re-apply it.
  source = source.replace(/\\N/gi, " ");

  var plainParts = [];
  var cursor = 0;
  // Capture ASS overrides {\...} and HTML-ish <...> only. `afterPart` records
  // which plain-text chunk the tag immediately precedes, letting us classify
  // it as leading / trailing / middle below.
  var re = /\{\\[^}]*\}|<[^>]*>/g;
  var match;
  while ((match = re.exec(source)) !== null) {
    plainParts.push(source.slice(cursor, match.index));
    tokens.push({ original: match[0], afterPart: plainParts.length - 1 });
    cursor = match.index + match[0].length;
  }
  plainParts.push(source.slice(cursor));

  // First/last chunk that actually contains text.
  var firstText = -1;
  var lastText = -1;
  for (var p = 0; p < plainParts.length; p += 1) {
    if (plainParts[p].length > 0) {
      if (firstText < 0) firstText = p;
      lastText = p;
    }
  }

  var leading = [];
  var trailing = [];
  var middle = [];
  for (var i = 0; i < tokens.length; i += 1) {
    var t = tokens[i];
    if (firstText < 0 || t.afterPart < firstText) {
      t.group = "leading";
      leading.push(t.original);
    } else if (t.afterPart >= lastText) {
      t.group = "trailing";
      trailing.push(t.original);
    } else {
      t.group = "middle";
      middle.push(t.original);
    }
  }

  return {
    text: plainParts.join(""),
    tokens: tokens,
    leading: leading.join(""),
    trailing: trailing.join(""),
    middle: middle.join("")
  };
}

// Apply the original tags to translated text. Opening tags re-attach to the
// front, closing tags to the end; tags interleaved with text are appended in
// source order so styling is not silently dropped. No placeholder is ever
// parsed here, so a model-produced lookalike cannot leak into the output.
function applyTags(text, stripped, keepTags) {
  var out = String(text == null ? "" : text);
  if (!keepTags || !stripped) return out;
  var tokens = stripped.tokens || [];
  if (tokens.length === 0) return out;
  // Re-attach tags around the translated text in source order. Opening tags
  // keep the front, closing tags the end; interleaved tags sit between them.
  // Nothing is ever parsed back from the model output.
  return (stripped.leading || "") + (stripped.middle || "") + out + (stripped.trailing || "");
}

// Combine a subtitle block's physical lines into one sentence before sending
// it to the model. No tag is a line break here -- \N is stripped later by
// stripTags -- so joining with a single space is safe for both SRT and ASS.
function mergeSegmentLines(lines) {
  var arr = lines || [];
  var parts = [];
  for (var i = 0; i < arr.length; i += 1) {
    var line = String(arr[i] == null ? "" : arr[i]).trim();
    if (line.length > 0) parts.push(line);
  }
  return parts.join(" ");
}

module.exports = {
  normalizeNewlines: normalizeNewlines,
  parse: parse,
  parseSrt: parseSrt,
  parseAss: parseAss,
  serialize: serialize,
  serializeSrt: serializeSrt,
  serializeAss: serializeAss,
  splitAssDialogue: splitAssDialogue,
  stripTags: stripTags,
  applyTags: applyTags,
  mergeSegmentLines: mergeSegmentLines
};
