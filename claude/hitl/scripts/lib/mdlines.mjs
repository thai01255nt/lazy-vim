// Logical lines of the markdown files hitl parses. A formatter that wraps prose (prettier `--prose-wrap always`, as a
// project `.prettierrc` or an editor runs it on save) splits one record over several physical lines (a long list item
// gets indented continuation lines, a long `>` line gets `> ` continuation lines) and joins a key line that sits right
// under a paragraph onto that paragraph (`context. _Rec:_ …`). logicalLines() undoes both, the way CommonMark reads
// the text, so the line-based parsers see one record per entry again:
//  - a list item takes its continuation lines (indented, or lazy: not blank and not a block start);
//  - a key paragraph (a line that starts with a `keys` pattern or `**Word**:`) takes its continuation lines too;
//  - a `>` record takes the `> ` lines of the same quote paragraph when `quote` says so (header blockquotes);
//  - a plain paragraph line takes continuation lines only with `paragraphs: true` (hashing, never parsing: a parser
//    keeps reading the physical lines of free text as before);
//  - a `split` key found inside a record, after a space and outside a code span, starts a new record there.
// Never joined: headings, table rows (a `|` at column 0; an indented `| impl: …` is a list continuation), fenced code,
// HTML comments, blank lines. Every record keeps the physical line it starts on (`line`, 1-based) and the last physical
// line it uses (`endLine`); two records split from one physical line share it.
const FENCE = /^\s*(```+|~~~+)/;
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;
const LIST = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
const QUOTE = /^\s{0,3}>/;
const QUOTE_PREFIX = /^\s{0,3}>\s?/;
const TABLE = /^\|/;
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
/** `**Why**:`, `**Temp**:`, `**Dropped**:` … — a key line of its own. */
export const BOLD_KEY = /^\*\*[A-Z][\w ]*\*\*:/;

/**
 * 0.28.1: hitl's emphasized labels as hitl writes them, when prettier wrote them otherwise because a lone `_` stands in
 * the same paragraph: `\_Rec:_` (escaped opener) or `*Rec:*` (the other emphasis marker, same rendering) → `_Rec:_`;
 * likewise `_Disc:_`, `_Assumed:_`, `_Parked:_`, `_Forced:_`, `_Override:_`, `_Avoid_:` and the closing `\_` of an
 * `_e.g. …_` hint. Outside code spans; only those characters change, so line numbers and the rest of the text stay.
 */
export function unescapeKeys(text) {
  const src = String(text ?? "");
  if (!/\\_|\*[A-Z]|\*Avoid\*|\*(?:e\.g|z\.?b)\./.test(src)) return src;
  return src.split("\n").map((line) => {
    let l = line.split(/(`+[^`]*`+)/).map((p, i) => (i % 2 ? p : p
      .replace(/\\_(?=[A-Z][^_\n`]{0,60}?:_|Avoid_:|e\.g\.|z\.?b\.)/g, "_")
      .replace(/(?<![*\w\\])\*([A-Z][^*\n`]{0,60}?:)\*(?![*\w])/g, "_$1_")
      .replace(/(?<![*\w\\])\*Avoid\*:/g, "_Avoid_:")
      .replace(/^(\s*(?:>\s*)?)\*((?:e\.g\.|z\.?b\.)[^*\n]*)\*(\s*)$/, "$1_$2_$3"))).join("");
    if (/^\s*(?:>\s*)?_(?:e\.g\.|z\.?b\.)/.test(l)) l = l.replace(/\\_(\s*)$/, "_$1");
    return l;
  }).join("\n");
}

/** A code name a formatter turned into strong emphasis (`X.__init__` → `X.**init**`, CommonMark reads both alike), or
 *  wrote in backticks: the name again. Only for cells that hold a code name, never for prose. */
export const unboldIdent = (r) => String(r ?? "").replace(/`/g, "").replace(/\*\*(\w+)\*\*/g, "__$1__");
/** Index of `re` in `text` at a word start (after whitespace, index > 0) and outside an inline code span, or -1. */
export function findKey(text, re) {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  for (const m of text.matchAll(g)) {
    const i = m.index;
    if (i === 0 || !/\s/.test(text[i - 1])) continue;
    if (((text.slice(0, i).match(/`/g) || []).length % 2) === 1) continue; // inside `code`
    return i;
  }
  return -1;
}

/**
 * logicalLines(text, opts) -> [{text, line, endLine, kind}]; kind: list | key | quote | para | heading | table |
 * fence | comment | blank. Blank lines are records too (parsers that end a block on a blank line keep doing so).
 * opts: list (default true) · quote (false | true | (firstLineText) => bool) · paragraphs (default false) ·
 * keys (RegExp[], tested at the start of the trimmed line / quote body: a key paragraph, never a continuation) ·
 * split (RegExp[], split keys of non-quote records) · quoteSplit (RegExp[], split keys of quote records) ·
 * stop (RegExp, tested on the trimmed line: never a continuation) · splitFor ((trimmed record text) => RegExp[]: the
 * split keys of a non-quote record that starts so; default `split`).
 */
export function logicalLines(text, { list = true, quote = false, paragraphs = false, keys = [], split = [], quoteSplit = [], stop = null, splitFor = null } = {}) {
  const phys = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let cur = null; let fence = null; let inComment = false;
  const isKey = (s) => BOLD_KEY.test(s) || keys.some((k) => k.test(s));
  const blockStart = (s) => !s || HEADING.test(s) || LIST.test(s) || FENCE.test(s) || /^<!--/.test(s) || HR.test(s) || isKey(s) || (stop ? stop.test(s) : false);
  const quoteOk = (t) => (typeof quote === "function" ? !!quote(t) : !!quote);
  const push = (rec) => { out.push(rec); cur = rec; };
  const finish = () => { cur = null; };
  // the segment that holds character i of a record: its physical line
  const lineAt = (rec, i) => { let l = rec.line; for (const s of rec.segs) if (s.at <= i) l = s.line; return l; };
  const splitCur = () => {
    if (!cur) return;
    const q = cur.kind === "quote";
    if (q && !cur.quoteOpen) return; // only a quote record `quote` joins is split (an answer line never is)
    const res = q ? quoteSplit : splitFor ? splitFor(cur.text.trim()) : split; // e.g. a mark keeps the marks it quotes
    if (!res.length) return;
    for (;;) {
      const body = q ? cur.text.replace(QUOTE_PREFIX, "") : cur.text;
      const off = cur.text.length - body.length;
      let at = -1;
      for (const re of res) { const i = findKey(body, re); if (i > 0 && (at < 0 || i < at)) at = i; }
      if (at < 0) return;
      const i = off + at;
      const ln = lineAt(cur, i);
      const restText = (q ? "> " : "") + cur.text.slice(i).trimStart();
      const shift = i - (q ? 2 : 0);
      const rest = { text: restText, line: ln, endLine: cur.endLine, kind: q ? "quote" : "key",
        segs: cur.segs.filter((s) => s.at > i).map((s) => ({ at: s.at - shift, line: s.line })), quoteOpen: cur.quoteOpen };
      cur.text = cur.text.slice(0, i).replace(/\s+$/, "");
      cur.endLine = ln;
      cur.segs = cur.segs.filter((s) => s.at <= i);
      push(rest);
    }
  };
  phys.forEach((raw, idx) => {
    const n = idx + 1;
    const line = raw.replace(/\s+$/, "");
    const t = line.trim();
    if (fence) {
      if (t.startsWith(fence)) fence = null;
      finish(); out.push({ text: line, line: n, endLine: n, kind: "fence" }); return;
    }
    if (inComment) {
      if (line.includes("-->")) inComment = false;
      finish(); out.push({ text: line, line: n, endLine: n, kind: "comment" }); return;
    }
    const fm = FENCE.exec(line);
    if (fm) { fence = fm[1].slice(0, 3); finish(); out.push({ text: line, line: n, endLine: n, kind: "fence" }); return; }
    if (/^<!--/.test(t)) {
      if (!t.slice(4).includes("-->")) inComment = true;
      finish(); out.push({ text: line, line: n, endLine: n, kind: "comment" }); return;
    }
    if (!t) { finish(); out.push({ text: line, line: n, endLine: n, kind: "blank" }); return; }
    // a continuation of the current record?
    if (cur) {
      if (cur.kind === "quote") {
        const body = QUOTE.test(line) ? line.replace(QUOTE_PREFIX, "").trim() : null;
        const curBody = cur.text.replace(QUOTE_PREFIX, "").trim();
        // a header meta (`quote` given as a test) never holds a table: `> | key: …` is a field a formatter wrapped to the
        // line start; with `quote: true` (hashing) a quoted table row stays its own record, so block hashes do not move
        if (cur.quoteOpen && body && curBody && !blockStart(body) && (!TABLE.test(body) || typeof quote === "function")) {
          cur.segs.push({ at: cur.text.length + 1, line: n });
          cur.text = `${cur.text} ${body}`; cur.endLine = n; splitCur(); return;
        }
      } else if (!QUOTE.test(line) && !TABLE.test(line) && !blockStart(t)
        && (cur.kind === "list" ? list : cur.kind === "key" ? true : cur.kind === "para" ? paragraphs : false)) {
        cur.segs.push({ at: cur.text.length + 1, line: n });
        cur.text = `${cur.text} ${t}`; cur.endLine = n; splitCur(); return;
      }
    }
    // a new record
    let kind;
    if (HEADING.test(line)) kind = "heading";
    else if (TABLE.test(line)) kind = "table";
    else if (QUOTE.test(line)) kind = "quote";
    else if (LIST.test(line)) kind = "list";
    else if (isKey(t)) kind = "key";
    else kind = "para";
    const rec = { text: line, line: n, endLine: n, kind, segs: [] };
    if (kind === "quote") rec.quoteOpen = quoteOk(line);
    if (kind === "heading" || kind === "table") { finish(); out.push(rec); return; }
    push(rec);
    splitCur();
  });
  for (const r of out) { delete r.segs; delete r.quoteOpen; }
  return out;
}

/**
 * Rewrites records of `text` (a writer's view of the same logical lines): fn(rec, i) returns the new text of a
 * record, or undefined to keep it. A changed record replaces its physical lines `line..endLine` with one line; records
 * that share a physical line with it (split from the same line) are written back each on its own line.
 */
export function rewriteLogical(text, opts, fn) {
  const src = String(text ?? "");
  const eol = /\r\n/.test(src) ? "\r\n" : "\n";
  const phys = src.replace(/\r\n?/g, "\n").split("\n");
  const recs = logicalLines(src, opts);
  const repl = new Map();
  recs.forEach((r, i) => { const v = fn(r, i); if (v !== undefined && v !== r.text) repl.set(i, v); });
  if (!repl.size) return src;
  // clusters of records that share physical lines
  const clusters = [];
  for (let i = 0; i < recs.length; i++) {
    const c = clusters.at(-1);
    if (c && recs[i].line <= c.end) { c.recs.push(i); c.end = Math.max(c.end, recs[i].endLine); }
    else clusters.push({ start: recs[i].line, end: recs[i].endLine, recs: [i] });
  }
  const outLines = [];
  let next = 1;
  for (const c of clusters) {
    if (!c.recs.some((i) => repl.has(i))) continue;
    while (next < c.start) outLines.push(phys[next++ - 1]);
    for (const i of c.recs) outLines.push(repl.has(i) ? repl.get(i) : recs[i].text);
    next = c.end + 1;
  }
  while (next <= phys.length) outLines.push(phys[next++ - 1]);
  return outLines.join(eol);
}
