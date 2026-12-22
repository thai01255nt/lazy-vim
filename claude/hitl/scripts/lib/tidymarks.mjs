// 0.31: `hitl: tidy` markers (grammar: shared/tag-grammar.md §2 "Tidy marker") and the comment reader behind them.
// A marker is a line comment on its own line directly before a function or class. The adapters leave marker lines out of
// a doc made of line comments, so adding or deleting one never moves an intent hash.
import { lex } from "./adapters/ts-lite.mjs";
import { scan } from "./adapters/generic.mjs";
import { LANGS } from "./adapters/langs.mjs";
import { markerOf } from "./tidymark.mjs";

/** Cheap test before a file is scanned. */
const MAY_HOLD_MARKER = /hitl:\s*tidy/i;

/** {starts: offset of each line, lineOf(offset): its 1-based line}. */
export function lineMap(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  const lineOf = (pos) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= pos) lo = m; else hi = m - 1; }
    return lo + 1;
  };
  return { starts, lineOf };
}

/**
 * Comments and string literals of a source text: {comments: [{s, e, line, endLine, own, lineComment, text}], strings:
 * [{s, e}]}; null for a language without a comment table (a custom adapter's). `own`: only blanks stand before it on its
 * line. `text`: a line comment without its opener, a block comment as written.
 */
export function readComments(text, lang) {
  const { starts, lineOf } = lineMap(text);
  let cs, strings;
  if (lang === "ts") {
    const r = lex(text);
    cs = r.comments.map((c) => ({ s: c.s, e: c.e, lineComment: text.startsWith("//", c.s) }));
    strings = r.tokens.filter((t) => t.t === "str" || t.t === "tmpl");
  } else if (LANGS[lang]) {
    const r = scan(text, LANGS[lang]);
    cs = r.comments.map((c) => ({ s: c.s, e: c.e, lineComment: !!c.line }));
    strings = r.strings;
  } else return null;
  return {
    strings: strings.map(({ s, e }) => ({ s, e })),
    comments: cs.map((c) => {
      const line = lineOf(c.s), raw = text.slice(c.s, c.e).replace(/\r$/, "");
      return { ...c, line, endLine: lineOf(Math.max(c.s, c.e - 1)), own: !text.slice(starts[line - 1], c.s).trim(),
        text: c.lineComment ? raw.replace(/^(?:\/\/[/!]*|#+|-{2,})/, "").trim() : raw };
    }),
  };
}

/** Markers of a source text: [{line, modes, instruction} | {line, bad}]. Text in a string or docstring is none. */
export function findMarkers(text, lang, comments = null) {
  if (!MAY_HOLD_MARKER.test(text)) return [];
  const out = [];
  for (const c of comments || readComments(text, lang)?.comments || []) {
    const m = c.lineComment && c.own ? markerOf(c.text) : null;
    if (m) out.push({ line: c.line, ...m });
  }
  return out;
}

/** The text without the given 1-based lines. */
export function dropLines(text, lines) {
  const gone = new Set(lines);
  return gone.size ? text.split(/(?<=\n)/).filter((_, i) => !gone.has(i + 1)).join("") : text;
}
export const withoutMarkers = (text, lang) => dropLines(text, findMarkers(text, lang).map((m) => m.line));

/**
 * Each marker with the indexed symbol it stands before: {…marker, id} or {…marker, id: null, why}. Between the marker and
 * the symbol's first line (its first decorator, if any) only comments and the symbol's own doc may stand, no blank line.
 */
export function attachMarkers(text, lang, symbols) {
  if (!MAY_HOLD_MARKER.test(text)) return [];
  const read = readComments(text, lang);
  const markers = findMarkers(text, lang, read?.comments);
  if (!markers.length) return [];
  const lines = text.split("\n");
  const pass = new Set(); // lines a marker may look past
  const add = (a, b) => { for (let n = a; n <= b; n++) pass.add(n); };
  for (const c of read.comments) if (c.own) add(c.line, c.endLine);
  for (const s of symbols) if (s.docSpan && s.span && s.docSpan.end < s.span.start) add(s.docSpan.start, s.docSpan.end);
  return markers.map((m) => {
    if (m.bad) return { ...m, id: null, why: `${m.bad}: write \`hitl: tidy [modes] [: instruction]\`` };
    let n = m.line + 1;
    while (pass.has(n)) n++;
    if (!(lines[n - 1] || "").trim()) return { ...m, id: null, why: "nothing stands directly below it: put it on the line above the function or class" };
    const at = symbols.filter((s) => s.span?.start === n).sort((a, b) => b.span.end - a.span.end)[0];
    if (at) return { ...m, id: at.id };
    const deco = symbols.find((s) => s.span && s.bodySpan && s.span.start < m.line && m.line < s.bodySpan.start);
    return { ...m, id: null, why: deco ? `put it above the decorators of ${deco.name}` : "the line below starts no indexed function or class" };
  });
}
