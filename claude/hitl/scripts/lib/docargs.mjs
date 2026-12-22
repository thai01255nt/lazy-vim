// INTENT_ARGS (0.31): the Google-style `Args:` block of a Python docstring against the parameters of its signature
// (rule: shared/tag-grammar.md §2 "Arguments"). Pure: signature text + docstring source lines in, findings out. A
// warning of `hitl-index intents` only, never a block and never drift. Also the argument block of a doc in the languages
// where it can be read safely: /hitl:tidy --non-args removes it, --concise must leave it as it is.
import { tagLine } from "./tags.mjs";

export const ARGS_FIX = "list every parameter except self/cls in a Google-style `Args:` block, one `name: meaning` entry each (tag-grammar.md §2 \"Arguments\"); for a done change: /hitl:tidy <change-id> --args";
/** From this many parameters on (self/cls not counted) the block is required. */
export const ARGS_MIN = 3;

const NAME = "[\\p{L}_][\\p{L}\\p{N}_]*";
const OPEN = "([{", CLOSE = ")]}";

/** The text with every string literal overwritten by `_`, same length: brackets and commas in them do not count. */
function maskStrings(text) {
  return text.replace(/("""|''')(?:\\[^]|(?!\1)[^\\])*\1|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => "_".repeat(m.length));
}

/** Index after the bracket group that starts at `i`. */
function skipGroup(t, i) {
  let depth = 0;
  for (; i < t.length; i++) {
    if (OPEN.includes(t[i])) depth++;
    else if (CLOSE.includes(t[i]) && --depth === 0) return i + 1;
  }
  return i;
}

/**
 * Parameters of a Python `def` signature in order, self/cls left out: ["order", "*args", "**kwargs"]; null when the text
 * holds no `def <name>(`. Decorators, type parameters, defaults (also a lambda with commas), `/` and `*` are handled.
 */
export function pyParams(signature, name) {
  const t = maskStrings(String(signature ?? ""));
  const def = new RegExp(`(?<![\\p{L}\\p{N}_])def\\s+${String(name).split(".").at(-1).replace(/~\d+$/, "")}(?![\\p{L}\\p{N}_])\\s*`, "u").exec(t);
  if (!def) return null;
  let i = def.index + def[0].length;
  if (t[i] === "[") i = skipGroup(t, i);
  while (t[i] === " ") i++;
  if (t[i] !== "(") return null;
  const inner = t.slice(i + 1, skipGroup(t, i) - 1);
  const parts = [];
  let depth = 0, lambda = false, from = 0;
  for (let k = 0; k < inner.length; k++) {
    if (OPEN.includes(inner[k])) depth++;
    else if (CLOSE.includes(inner[k])) depth--;
    else if (depth) continue;
    else if (/^lambda\b/.test(inner.slice(k, k + 7)) && !/[\p{L}\p{N}_]/u.test(inner[k - 1] ?? "")) lambda = true;
    else if (inner[k] === ":") lambda = false;
    else if (inner[k] === "," && !lambda) { parts.push(inner.slice(from, k)); from = k + 1; }
  }
  parts.push(inner.slice(from));
  const out = parts.map((p) => new RegExp(`^[\\s\\\\]*(\\*{0,2})\\s*(${NAME})`, "u").exec(p)).filter(Boolean).map((m) => m[1] + m[2]);
  return /^(?:self|cls)$/.test(out[0] ?? "") ? out.slice(1) : out;
}

const indentOf = (l) => l.length - l.trimStart().length;

/** One `name: meaning` / `name (type): meaning` entry → {name (no stars), text}; null for any other line. */
function argEntry(line) {
  const m = new RegExp(`^(?:\\\\{0,2}\\*){0,2}(${NAME})\\s*`, "u").exec(line);
  if (!m) return null;
  let i = m[0].length;
  if (line[i] === "(") { i = skipGroup(line, i); while (line[i] === " ") i++; }
  return line[i] === ":" ? { name: m[1], text: line.slice(i + 1).trim() } : null;
}

/**
 * Entries of the `Args:` block in docstring source lines; null without a block. The block ends at the first line
 * indented no deeper than `Args:`, or at a hitl tag line. A line indented deeper than the entries continues the entry.
 */
export function argsBlock(lines) {
  const at = lines.findIndex((l) => l.trim() === "Args:");
  if (at < 0) return null;
  const base = indentOf(lines[at]);
  const out = [];
  let level = null;
  for (const l of lines.slice(at + 1)) {
    if (!l.trim()) continue;
    if (indentOf(l) <= base || (l.trim().startsWith("@") && tagLine(l.trim()))) break;
    if (level != null && indentOf(l) > level) { if (out.length) out.at(-1).text ||= l.trim(); continue; }
    level = indentOf(l);
    const e = argEntry(l.trim());
    if (e) out.push(e);
  }
  return out;
}

/** Docstring source lines without the quotes (`docSpan`: 1-based lines in the file). */
function docLines(fileLines, docSpan) {
  const out = fileLines.slice(docSpan.start - 1, docSpan.end);
  if (!out.length) return out;
  out[0] = out[0].replace(/^(\s*)[rRuU]?(?:"""|'''|"|')/, "$1");
  out[out.length - 1] = out.at(-1).replace(/(?:"""|'''|"|')[\s;]*(?:#.*)?$/, "");
  return out;
}

/**
 * INTENT_ARGS findings of one indexed symbol: [{kind: "no-block"|"missing"|"unknown", params, why}]. Only Python functions
 * and methods; an entry without a meaning counts as missing.
 */
export function argsFindings(sym, fileLines) {
  if (!sym || !fileLines || !/\.pyi?$/.test(sym.file) || !["function", "method"].includes(sym.kind)) return [];
  const params = pyParams(sym.signature, sym.name);
  if (!params) return [];
  const block = sym.docSpan ? argsBlock(docLines(fileLines, sym.docSpan)) : null;
  if (!block) return params.length >= ARGS_MIN ? [{ kind: "no-block", params, why: `${params.length} parameters, no Args: block` }] : [];
  const bare = (p) => p.replace(/^\*+/, "");
  const missing = params.filter((p) => !block.some((e) => e.name === bare(p) && e.text));
  const unknown = [...new Set(block.map((e) => e.name))].filter((n) => !params.some((p) => bare(p) === n));
  return [
    ...(missing.length ? [{ kind: "missing", params: missing, why: `not described in Args: ${missing.join(", ")}` }] : []),
    ...(unknown.length ? [{ kind: "unknown", params: unknown, why: `in Args: but not a parameter: ${unknown.join(", ")}` }] : []),
  ];
}

/** Languages whose doc comments name arguments with `@param` lines that hold no types the compiler needs. */
const PARAM_LINES = new Set(["ts", "java", "kotlin", "scala", "groovy"]);
const COMMENT_OPEN = /^\s*(?:\/\*\*?(?!\/)|\/\/[/!]*|#+|-{2,}|\*(?!\/))?\s*/;
const inner = (l) => l.replace(COMMENT_OPEN, "").replace(/\s*\*\/\s*$/, "").trim();

/**
 * Lines of a doc that describe arguments, as indexes into its source lines: Python the `Args:` block, else the `@param`
 * lines with their continuation lines.
 */
export function argLines(doc, lang) {
  const out = [];
  if (lang === "py") {
    const L = docLines(doc, { start: 1, end: doc.length }), at = L.findIndex((l) => l.trim() === "Args:");
    if (at < 0) return out;
    let end = at;
    for (let i = at + 1; i < L.length; i++) {
      if (!L[i].trim()) continue;
      if (indentOf(L[i]) <= indentOf(L[at]) || (L[i].trim().startsWith("@") && tagLine(L[i].trim()))) break;
      end = i;
    }
    for (let i = at; i <= end; i++) out.push(i);
    return out;
  }
  let open = false;
  doc.forEach((l, i) => {
    const t = inner(l);
    open = /^[@\\]param\b/.test(t) || (open && !!t && !/^[@\\]\w/.test(t));
    if (open) out.push(i);
  });
  return out;
}

/**
 * The file text without the argument descriptions of one symbol: {text}, or {idle: why} (there are none), or {skip: why,
 * has} (they cannot be removed safely). The other doc lines stay as they are, but for a doubled blank line.
 */
export function withoutArgs(text, sym, lang) {
  if (!sym.docSpan) return { idle: "it has no docstring" };
  const lines = text.split(/(?<=\n)/), from = sym.docSpan.start - 1;
  const doc = lines.slice(from, sym.docSpan.end).map((l) => l.replace(/\r?\n$/, ""));
  const at = argLines(doc, lang), has = at.length > 0, skip = (why) => ({ skip: why, has });
  if (lang === "lua" && has) return skip("its `---@param` lines carry the types");
  if (lang !== "py" && lang !== "lua" && !PARAM_LINES.has(lang)) return skip(`argument descriptions in ${lang} docs cannot be removed safely`);
  if (!has) return { idle: "it has no argument block" };
  if (lang !== "py" && at.some((i) => /@param\s*\{/.test(doc[i]))) return skip("its `@param` lines carry types");
  if (at.some((i) => (lang === "py" ? i === 0 || i === doc.length - 1 : /\/\*|\*\//.test(doc[i])))) return skip("its argument block shares a line with the docstring delimiters");
  const gone = new Set(at), bare = (i) => (lang === "py" ? docLines(doc, { start: 1, end: doc.length })[i].trim() : inner(doc[i]));
  if (!doc.some((_, i) => !gone.has(i) && bare(i) && !tagLine(bare(i)))) return skip("the argument block is its whole description");
  let up = at[0] - 1;
  const next = at.at(-1) + 1;
  while (up > 0 && !bare(up) && !bare(next)) gone.add(up--);
  return { text: lines.filter((_, i) => !gone.has(i - from)).join("") };
}
