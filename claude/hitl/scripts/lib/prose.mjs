// 0.26 reader review (config `readerReview`): the region of a file that a run just wrote, and the deterministic guard
// that checks the main session's clarity edits against the snapshot taken before them.
// The guard accepts only in-line edits on flagged lines that keep every id, number, code span, path, label, modal and
// negation word of the line; anything else fails and the caller restores the snapshot.

/** Inbox paths (project-relative). */
export const PROSE_DIR = ".hitl/.inbox/prose";
export const PROSE_REVIEW = ".hitl/.inbox/prose-review.json";
export const PROSE_FILES = { plan: ["plan-brief.md", "proposal.md"], design: ["design-brief.md", "design.md"] };

const splitLines = (t) => String(t ?? "").replace(/\r\n/g, "\n").split("\n");

/** 1-based line numbers of `cur` that an LCS line diff does not match to a line of `base`. */
export function changedLines(base, cur) {
  const a = splitLines(base), b = splitLines(cur);
  // trim the common head and tail first; the LCS runs on the middle only
  let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length; while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const A = a.slice(s, ea), B = b.slice(s, eb);
  const n = A.length, m = B.length;
  const out = [];
  if (!n) { for (let j = 0; j < m; j++) out.push(s + j + 1); return out; }
  if (n * m > 4e6) { for (let j = 0; j < m; j++) out.push(s + j + 1); return out; } // too big: treat the middle as new
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0, j = 0;
  while (j < m) {
    if (i < n && A[i] === B[j]) { i++; j++; }
    else if (i < n && dp[i + 1][j] >= dp[i][j + 1]) i++;
    else { out.push(s + j + 1); j++; }
  }
  return out;
}

/** A line the reader never checks: blank, a `>` answer or meta line, a code fence, an HTML comment. */
const skipLine = (l) => !l.trim() || /^\s*>/.test(l) || /^\s*```/.test(l) || /^\s*<!--.*-->\s*$/.test(l);

/**
 * Lines to check (1-based) in a file the run wrote. `brief`: the last `## Round <n>` / `## Close` section to the end,
 * plus lines changed against `base` (the text after the previous reader pass) when there is one. Other files: lines
 * changed against `base`, or every line without a base. `>` lines (the user's answers, meta lines) are never checked.
 */
export function proseRegion(text, { brief = false, base = null } = {}) {
  const lines = splitLines(text);
  const set = new Set();
  if (brief) {
    let start = -1;
    lines.forEach((l, i) => { if (/^## (?:Round \d+|Close)\b/.test(l)) start = i; });
    if (start >= 0) for (let i = start; i < lines.length; i++) set.add(i + 1);
  }
  if (base != null) for (const n of changedLines(base, text)) set.add(n);
  else if (!brief) lines.forEach((_, i) => set.add(i + 1));
  let inFence = false;
  const out = [];
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) inFence = !inFence;
    if (set.has(i + 1) && !skipLine(l) && !inFence) out.push(i + 1);
  });
  return out;
}

/** [3,4,5,9] → "3-5,9". */
export function toRanges(nums) {
  const s = [...new Set(nums)].sort((x, y) => x - y);
  const parts = [];
  for (let i = 0; i < s.length; i++) {
    let j = i; while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    parts.push(i === j ? `${s[i]}` : `${s[i]}-${s[j]}`); i = j;
  }
  return parts.join(",");
}
/** Ranges for a reader prompt: region lines joined across gaps of lines the reader never checks (blank, `>`). */
export function promptRanges(text, region) {
  const lines = splitLines(text);
  const s = [...new Set(region)].sort((x, y) => x - y);
  const parts = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && lines.slice(s[j], s[j + 1] - 1).every(skipLine)) j++;
    parts.push(i === j ? `${s[i]}` : `${s[i]}-${s[j]}`); i = j;
  }
  return parts.join(",");
}
/** "3-5,9" → [3,4,5,9]. */
export function fromRanges(str) {
  const out = [];
  for (const p of String(str ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(p); if (!m) continue;
    for (let n = Number(m[1]); n <= Number(m[2] ?? m[1]); n++) out.push(n);
  }
  return out;
}

// ---- tokens a clarity edit must keep (multiset, per line)
const TOKEN_RES = [
  /`[^`\n]+`/g, // code spans
  /https?:\/\/[^\s)>\]]+/g, // URLs
  /(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z]\w*/g, // paths with an extension
  /\b[A-Z][A-Z0-9]{0,5}-[A-Z]{0,3}\d+(?:\.[A-Z]{1,3}\d+)*\b/g, // ids: PWR-R1, PWR-R1.S2, F-3, N-1, SC-1
  /\b[QO]\d+\b/g, // brief question / overlap numbers
  /\d+(?:[.,:]\d+)*/g, // numbers
  /_[A-Z][A-Za-z ?]*:?_/g, // labels: _Rec:_, _Disc:_, _Assumed:_, _Hot_
  /\[[A-Z]\]/g, // question tags
  /✅|❌|⚠️|—/g, // status marks
];
// modal and negation words (EN, case-insensitive) and their Vietnamese counterparts
const WORD_RE = /\b(?:shall|must|should|may|not|no|never|none|nothing|nobody|without|only|unless|except|cannot|can't|don't|doesn't|won't|isn't|aren't|mustn't|neither|nor)\b/gi;
const VI_WORD_RE = /(?<!\p{L})(?:không|chưa|chỉ|trừ|ngoại trừ|chẳng|đừng|cấm|bắt buộc|phải|nên|có thể)(?!\p{L})/giu;

/** Multiset of the tokens a clarity edit must keep in one line. */
export function lineTokens(line) {
  const m = new Map();
  const add = (k) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const re of TOKEN_RES) for (const x of String(line).matchAll(re)) add(x[0]);
  for (const x of String(line).matchAll(WORD_RE)) add(`w:${x[0].toLowerCase()}`);
  for (const x of String(line).matchAll(VI_WORD_RE)) add(`w:${x[0].toLowerCase()}`);
  return m;
}

/** Structure of a line an edit must keep: heading level and its id/tag, list/quote/table marker, leading label. */
export function lineShape(line) {
  const l = String(line);
  const h = /^(#{1,6})\s+((?:[QO]\d+|[A-Z][A-Z0-9]{0,5}-[A-Z]{0,3}\d+(?:\.[A-Z]{1,3}\d+)*)\b)?\s*(\[[A-Z]\])?/.exec(l);
  if (h) return `h${h[1].length}|${h[2] ?? ""}|${h[3] ?? ""}`;
  const indent = /^\s*/.exec(l)[0].length;
  const marker = (/^\s*(?:[-*+]\s|\d+\.\s|>|\|)/.exec(l) ?? [""])[0].trim();
  const label = (/^\s*(?:[-*+]\s+|\d+\.\s+)?(_[A-Z][A-Za-z ?]*:?_)/.exec(l) ?? [])[1] ?? "";
  const pipes = marker === "|" ? (l.replace(/\\\|/g, "").replace(/`[^`]*`/g, "").match(/\|/g) ?? []).length : 0;
  return `${indent}|${marker}|${label}|${pipes}|${l.trim() ? 1 : 0}`;
}

const lost = (a, b) => [...a].filter(([k, n]) => (b.get(k) ?? 0) < n).map(([k]) => k.replace(/^w:/, ""));

/** Paragraph blocks: maximal runs of non-blank lines, with their 1-based line range. */
export function blocks(text) {
  const out = []; let cur = null;
  splitLines(text).forEach((l, i) => {
    if (!l.trim()) { cur = null; return; }
    if (!cur) out.push((cur = { start: i + 1, end: i + 1, lines: [] }));
    cur.end = i + 1; cur.lines.push(l);
  });
  return out;
}
const flat = (lines) => lines.map((l) => l.trim()).join(" ").replace(/\s+/g, " ");
/** Lines that start a structure (heading, list item, `>`, table row, fence, leading label); continuation lines are free. */
const structural = (l) => /^\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|>|\||```|_[A-Z][A-Za-z ?]*:?_)/.test(l);
const tokensOf = (lines) => { const m = new Map(); for (const l of lines) for (const [k, n] of lineTokens(l)) m.set(k, (m.get(k) ?? 0) + n); return m; };

/**
 * Compare the snapshot `before` with the edited `after` of one file, paragraph by paragraph (a wrapped paragraph may be
 * re-wrapped). opts: region (1-based line numbers of `before` the reader checked), findings ([{id, line, quote}] of
 * this file). Each changed paragraph must lie in the region, hold a finding (its line, or its quote with the wrapping
 * removed), keep its `>` lines and the shape of its structural lines, keep every token, and grow or shrink only a little.
 * → {ok, errors: [{code, line, msg}], changed: [first line of each changed paragraph], findings: [{id, applied}], counts}
 */
export function guardText(before, after, { region = null, findings = [] } = {}) {
  const A = blocks(before), B = blocks(after);
  const errors = [];
  const err = (code, line, msg) => errors.push({ code, line, msg });
  const counts = { before: docCounts(before), after: docCounts(after) };
  for (const k of Object.keys(counts.before)) if (counts.before[k] !== counts.after[k]) err("PROSE_COUNT", null, `${k}: ${counts.before[k]} → ${counts.after[k]}`);
  if (A.length !== B.length) {
    err("PROSE_BLOCKS", null, `paragraph count ${A.length} → ${B.length} (no paragraph added, removed or split)`);
    return { ok: false, errors, changed: [], findings: findings.map((f) => ({ id: f.id, applied: false })), counts };
  }
  const inRegion = region ? new Set(region) : null;
  const changed = [];
  const applied = new Set();
  for (let i = 0; i < A.length; i++) {
    const a = A[i], b = B[i];
    if (a.lines.join("\n") === b.lines.join("\n")) continue;
    const n = a.start; changed.push(n);
    if (inRegion && !a.lines.some((_, k) => inRegion.has(a.start + k))) { err("PROSE_OUTSIDE", n, "a paragraph outside the checked lines changed"); continue; }
    const ans = (x) => x.lines.filter((l) => /^\s*>/.test(l)).join("\n");
    if (ans(a) !== ans(b)) { err("PROSE_ANSWER", n, "a > line changed"); continue; }
    const shape = (x) => x.lines.filter(structural).map(lineShape).join("\n");
    if (shape(a) !== shape(b)) err("PROSE_SHAPE", n, "structure changed (heading, list item, label or table cells)");
    const gone = lost(tokensOf(a.lines), tokensOf(b.lines));
    if (gone.length) err("PROSE_TOKEN_LOST", n, `lost: ${gone.join(", ")}`);
    // every changed span of words must sit next to a flagged reference (its quote, or its line when the quote is not found)
    const fa = flat(a.lines), fb = flat(b.lines);
    const spans = [];
    let off = 0;
    a.lines.forEach((l, k) => { const t = l.trim(); for (const f of findings) if (f.line === a.start + k && !(f.quote && fa.includes(flat([f.quote])))) spans.push({ f, s: off, e: off + t.length }); off += t.length + 1; });
    for (const f of findings) if (f.quote) { const q = flat([f.quote]); for (let p = fa.indexOf(q); q && p >= 0; p = fa.indexOf(q, p + 1)) spans.push({ f, s: p, e: p + q.length }); }
    const { at: edits, added } = wordEdits(fa, fb);
    // an added phrase with a number or a quantity/boundary word must be copied from the file, never restated
    const hay = norm(before);
    const had = new Set(norm(fa).split(" "));
    for (const run of added) {
      const fresh = norm(run).split(" ").filter((w) => w && !had.has(w)).join(" ");
      if (CLAIM_RE.test(fresh) && !hay.includes(norm(run))) err("PROSE_NEW_CLAIM", n, `added "${run}" holds a number or a limit word ("${fresh}") that the file does not already say`);
    }
    const NEAR = 40;
    for (const o of edits) {
      const near = spans.filter((x) => o >= x.s - NEAR && o <= x.e + NEAR);
      if (!near.length) { err("PROSE_UNFLAGGED", n, `an edit at "${fa.slice(Math.max(0, o - 20), o + 20)}" is not next to a flagged reference`); break; }
      for (const x of near) applied.add(x.f);
    }
    const mine = new Set(spans.map((x) => x.f)).size;
    if (fa.length - fb.length > Math.max(15, fa.length * 0.1)) err("PROSE_SHRUNK", n, `${fa.length - fb.length} chars removed`);
    if (fb.length - fa.length > 160 * Math.max(1, mine)) err("PROSE_GROWN", n, `${fb.length - fa.length} chars added for ${mine} finding(s)`);
  }
  return { ok: !errors.length, errors, changed, findings: findings.map((f) => ({ id: f.id, applied: applied.has(f) })), counts };
}

// numbers and quantity/boundary words (EN, VI): an edit that adds one restates a condition unless it copies it
const CLAIM_RE = /\d|[<>≤≥=]|\b(?:than|older|younger|newer|less|more|fewer|under|over|above|below|within|least|most|longer|shorter|max|min|maximum|minimum|exactly|until|at most|at least)\b|(?<!\p{L})(?:hơn|dưới|trên|trong vòng|tối đa|tối thiểu|ít nhất|nhiều nhất)(?!\p{L})/iu;
const norm = (t) => String(t).toLowerCase().replace(/[|*_`"“”()[\],.;:!?]/g, " ").replace(/\s+/g, " ").trim();

/**
 * Word-level LCS diff of `a` → `b`: `at` = character offsets in `a` where words are inserted, deleted or replaced;
 * `added` = the inserted runs of words, as text of `b`.
 */
function wordEdits(a, b) {
  const re = /\S+/g;
  const wa = [...a.matchAll(re)], wb = [...b.matchAll(re)].map((m) => m[0]);
  const n = wa.length, m = wb.length;
  if (n * m > 4e6) return { at: [0], added: [b] };
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = wa[i][0] === wb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [], added = []; let i = 0, j = 0, open = false, run = [];
  const at = (k) => (k < n ? wa[k].index : a.length);
  const flush = () => { if (run.length) added.push(run.join(" ")); run = []; };
  while (i < n || j < m) {
    if (i < n && j < m && wa[i][0] === wb[j]) { i++; j++; open = false; flush(); continue; }
    if (!open) { out.push(at(i)); open = true; }
    if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) { run.push(wb[j]); j++; } else i++;
  }
  flush();
  return { at: out, added };
}

/** Counts the edit must not change: questions, `_Rec:_`, requirements, scenarios, decisions, headings, table rows. */
export function docCounts(text) {
  const t = String(text ?? "");
  const n = (re) => (t.match(re) ?? []).length;
  return {
    questions: n(/^###\s+Q\d+\b/gm),
    recs: n(/_Rec:_/g),
    requirements: n(/^###\s+Requirement:/gm),
    scenarios: n(/^####\s+Scenario:/gm),
    decisions: n(/^###\s+[A-Z]{2,5}-D\d+\b/gm),
    headings: n(/^#{1,6}\s/gm),
    tableRows: n(/^\s*\|/gm),
    answers: n(/^\s*>/gm),
  };
}

// ---- id titles (0.26): conventions.md "An id is never alone in prose" applied by the CLI, from the titles the
// project's files already hold, with no model call

const ID_IN_PROSE = /(?<![A-Za-z0-9_`-])([A-Z]{2,5}-(?:R\d+(?:\.S\d+)?|BR\d+|UC\d+|D\d+|T\d+)|SC-\d+)(?![A-Za-z0-9_]|\.[A-Za-z0-9])/g;
const TITLE_MAX = 80;
const STOP = new Set("the a an and or of to in on for with by is are be as at it its this that from into not no each one".split(" "));
const LIVING = ".hitl/" + "specs/";

/**
 * id → title from the project's own files: spec blocks and scenarios (living specs, active and archived deltas), MADR
 * headings `### <KEY>-D<n> <title>` (else a decision text of ≤ 60 chars, else for another change's decision
 * `decision of change <name>`), task titles, and the change's own `SC-<n>`
 * lines (`success criterion in proposal.md` when the line is longer than a title). The active change wins on a clash.
 * files: [{rel, text}] (root-relative paths under .hitl/); change: the change being reviewed.
 */
export async function collectTitles(files, change = null) {
  const { parseDelta, parseDesign, parseLivingSpec } = await import("./specmd.mjs");
  const { parseTasksMd } = await import("./tasksmd.mjs");
  const out = new Map();
  const put = (id, title) => {
    const t = String(title ?? "").trim().replace(/[.;:,]+$/, "");
    if (id && t && t.length <= TITLE_MAX && !out.has(id)) out.set(id, t);
  };
  const own = (r) => change && r.includes(`/changes/${change}/`);
  const rank = (r) => (own(r) ? 0 : r.startsWith(".hitl/changes/") ? 1 : r.startsWith(LIVING) ? 2 : 3);
  for (const { rel, text } of [...files].sort((a, b) => rank(a.rel) - rank(b.rel))) {
    const base = rel.split("/").pop();
    try {
      if (base === "spec.md") {
        const doc = rel.startsWith(LIVING) ? parseLivingSpec(text, rel) : parseDelta(text, rel);
        for (const b of doc.blocks) { put(b.id, b.title); for (const s of b.scenarios || []) put(s.id, s.title); }
      } else if (base === "design.md") {
        const doc = parseDesign(text, rel);
        for (const d of doc.decisionDetails || []) put(d.id, d.title);
        const from = rel.match(/\/(?:changes|archive)\/(?:\d{4}-\d{2}-\d{2}-)?([^/]+)\//)?.[1];
        for (const d of doc.decisions || []) put(d.id, String(d.decision ?? "").length <= 60 ? d.decision : !own(rel) && from ? `decision of change ${from}` : null);
      } else if (base === "tasks.md") {
        for (const t of parseTasksMd(text, rel).tasks) put(t.id, t.title);
      } else if (base === "proposal.md" && own(rel)) {
        for (const m of String(text).matchAll(/^- (SC-\d+) (.+)$/gm)) put(m[1], m[2].length <= TITLE_MAX ? m[2] : "success criterion in proposal.md");
      }
    } catch { /* an unparsable file gives no titles */ }
  }
  return out;
}

const words = (t) => norm(t).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w));
/** The sentence already says what the id is: most of the title's words stand in the paragraph. */
function saysTitle(para, title) {
  const t = words(title);
  if (!t.length) return false;
  const p = new Set(words(para));
  return t.filter((w) => p.has(w)).length / t.length >= 0.6;
}

/**
 * Append ` (<title>)` to the first bare mention of each id in `text` (conventions.md "An id is never alone in prose").
 * Mentions count from the top of the file, but only lines in `region` are edited. Never a mention and never edited:
 * headings (a heading's id list names scope, not prose), table rows (a title column is fine), `>` answer lines, `→`
 * record lines, code fences and spans, HTML comments. A first mention is left as is when the id is unknown, when it
 * starts a list item (the item defines it: `- SC-1 …`), when a
 * parenthesis or a dash already follows it, or when its paragraph already says what it is (≥ 60 % of the title's
 * words stand in the paragraph: `the link expires after 30 minutes (PWR-BR1)`).
 * → {text, added: [{line, id, title, ins}]}
 */
export function addIdTitles(text, titles, region = null) {
  const lines = splitLines(text);
  const inRegion = region ? new Set(region) : null;
  const paraOf = new Map();
  for (const b of blocks(text)) { const p = flat(b.lines); for (let k = 0; k < b.lines.length; k++) paraOf.set(b.start + k, p); }
  const seen = new Set();
  const added = [];
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) { fence = !fence; continue; }
    if (fence || /^\s*(?:#{1,6}\s|\||>|→|<!--)/.test(l) || !l.trim()) continue;
    const masked = l.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));
    const edits = [];
    for (const m of masked.matchAll(ID_IN_PROSE)) {
      const id = m[1];
      if (seen.has(id)) continue;
      seen.add(id);
      const title = titles.get(id);
      // a list item that starts with the id defines it (`- SC-1 …` in proposal.md): never titled
      if (!title || (inRegion && !inRegion.has(i + 1)) || /^\s*(?:[-*+]|\d+\.)\s+$/.test(masked.slice(0, m.index))) continue;
      const after = l.slice(m.index + id.length);
      if (/^\s?[(—–]|^\s-\s/.test(after) || saysTitle(paraOf.get(i + 1) ?? l, title)) continue;
      edits.push({ at: m.index + id.length, ins: ` (${title})`, id, title });
    }
    if (!edits.length) continue;
    let s = l;
    for (const e of [...edits].sort((a, b) => b.at - a.at)) s = s.slice(0, e.at) + e.ins + s.slice(e.at);
    lines[i] = s;
    for (const e of edits) added.push({ line: i + 1, id: e.id, title: e.title, ins: e.ins });
  }
  return { text: lines.join("\n"), added };
}

/** Undo the CLI's id titles in `text` (the guard then judges only the main session's edits); a title the session changed stays.
 *  0.28.1: a title a formatter moved (the post-edit hook formats `.hitl/` markdown after the session's edit: a rewrapped
 *  paragraph, a `\_` escape) is found anyway: across line breaks, with optional backslash escapes, the occurrence
 *  nearest the line it was added on. */
export function stripIdTitles(text, added = []) {
  const lines = splitLines(text);
  const moved = [];
  for (const a of added) {
    const l = lines[a.line - 1];
    if (typeof l === "string" && l.includes(a.id + a.ins)) lines[a.line - 1] = l.replace(a.id + a.ins, a.id);
    else moved.push(a);
  }
  let t = lines.join("\n");
  for (const a of moved) {
    const rx = new RegExp(`(${loose(a.id)})${loose(a.ins)}`, "g");
    let best = null;
    for (const m of t.matchAll(rx)) {
      const ln = t.slice(0, m.index).split("\n").length;
      if (!best || Math.abs(ln - a.line) < Math.abs(best.ln - a.line)) best = { m, ln };
    }
    if (best) t = t.slice(0, best.m.index) + best.m[1] + t.slice(best.m.index + best.m[0].length);
  }
  return t;
}
/** RegExp source for `s` as a formatter may print it: any whitespace run as `\s+`, ASCII punctuation maybe escaped. */
const loose = (s) => [...String(s).replace(/\s+/g, " ")].map((c) => (c === " " ? "\\s+" : /[!-/:-@[-`{-~]/.test(c) ? `\\\\?\\${c}` : c)).join("");

/**
 * Reader chunks: the checked lines of each file cut into pieces of at most `max` lines, cut at a `## `/`### ` heading
 * once a piece holds half of `max`, so each round or question block of a long brief gets a reader's full attention
 * (the reader still reads the whole file: earlier text is context). Small pieces of several files share one chunk.
 * files: [{path, text, region:[n…]}] → [[{path, lines:[n…]}]]
 */
export function readerChunks(files, max = 120) {
  const pieces = [];
  for (const f of files) {
    const L = splitLines(f.text);
    let cur = [];
    const flush = () => { if (cur.length) pieces.push({ path: f.path, lines: cur }); cur = []; };
    for (const n of f.region) {
      const heading = /^#{2,3}\s/.test(L[n - 1] ?? "");
      if (cur.length && ((heading && cur.length >= max / 2) || cur.length >= max)) flush();
      cur.push(n);
    }
    flush();
  }
  const out = [];
  let group = [], size = 0;
  for (const p of pieces) {
    if (group.length && size + p.lines.length > max) { out.push(group); group = []; size = 0; }
    group.push(p); size += p.lines.length;
  }
  if (group.length) out.push(group);
  // pieces of one file in one chunk are one entry
  return out.map((g) => g.reduce((acc, p) => { const x = acc.find((y) => y.path === p.path); if (x) x.lines.push(...p.lines); else acc.push({ ...p, lines: [...p.lines] }); return acc; }, []));
}
