// 0.31: "only docstrings of the targets changed", the one comparison behind the PreToolUse hook of the hitl:tidier
// agent (each proposed edit) and `hitl-index tidy verify` (the whole run). Pure: two versions of a file with their
// indexed symbols in, problems out. Also the run file that names the targets (written by the CLI, read by the hook).
import { join } from "node:path";
import { paths } from "./project.mjs";
import { readComments, attachMarkers, lineMap } from "./tidymarks.mjs";
import { tagLine } from "./tags.mjs";
import { argLines } from "./docargs.mjs";
import { needsAgent } from "./tidymark.mjs";

export const RUN_SCHEMA = "hitl.tidyRun/1";
export const tidyDir = (root) => join(paths(root).index, ".tidy");
export const runFile = (root) => join(tidyDir(root), "run.json");

/** Comments a tool reads, also inside a doc made of line comments: never tidied. */
const DIRECTIVE = /^(?:go:|noqa|type:|nolint|pragma|pylint:|mypy:|ruff:|fmt:|pyright:|eslint|prettier-ignore|biome-ignore|@ts-|istanbul|c8 ignore|v8 ignore|rubocop:|shellcheck|luacheck:|stylua:|swiftlint:|region\b|endregion\b)/i;
const lf = (t) => String(t).replace(/\r\n/g, "\n");
/** Text before a string docstring on its line: nothing or a prefix (Python), or the doc attribute (Elixir). */
const DOC_PREFIX = { py: /^\s*[rRuU]?$/, elixir: /^\s*@(?:doc|typedoc)\s+(?:~[sS])?$/ };

/** Innermost symbol whose span holds a line, or null. */
function ownerOf(symbols, line) {
  let best = null;
  for (const s of symbols) if (s.span && line >= s.span.start && line <= s.span.end && (!best || s.span.end - s.span.start < best.span.end - best.span.start)) best = s;
  return best?.id ?? null;
}

/**
 * A source text taken apart: {code: [{line, text}] without comments, docstrings and blank lines (a line break inside a
 * string literal stays part of its line), docs: {id: raw doc text}, comments: [{text, line, owner}]}. Marker lines are in
 * none of them.
 */
export function splitSource(text, lang, symbols) {
  const read = readComments(text, lang);
  if (!read) return null;
  const { starts, lineOf } = lineMap(text);
  const marks = new Set(attachMarkers(text, lang, symbols).map((m) => m.line));
  const cuts = [], docs = {}, comments = [];
  const docComment = new Map(); // line -> symbol id, docs made of comments
  for (const s of symbols) {
    if (!s.docSpan) continue;
    const st = DOC_PREFIX[lang] && read.strings.find((x) => lineOf(x.s) === s.docSpan.start && lineOf(Math.max(x.s, x.e - 1)) === s.docSpan.end
      && DOC_PREFIX[lang].test(text.slice(starts[s.docSpan.start - 1], x.s)));
    if (st) { cuts.push([starts[s.docSpan.start - 1], st.e]); docs[s.id] = text.slice(starts[s.docSpan.start - 1], st.e); }
    else for (let n = s.docSpan.start; n <= s.docSpan.end; n++) docComment.set(n, s.id);
  }
  for (const c of read.comments) {
    cuts.push([c.s, c.e]);
    if (c.own && marks.has(c.line)) continue;
    const doc = c.own ? docComment.get(c.line) : null;
    if (doc) { docs[doc] = `${docs[doc] ?? ""}${text.slice(c.s, c.e)}\n`; continue; }
    comments.push({ text: c.text.trim(), line: c.line, owner: ownerOf(symbols, c.line) });
  }
  const inString = (p) => read.strings.some((x) => p > x.s && p < x.e);
  let flat = "", at = 0;
  const keep = (a, b) => { for (let p = a; p < b; p++) flat += text[p] === "\n" && inString(p) ? "\u0001" : text[p]; };
  // a cut keeps its line breaks, so line numbers hold
  for (const [a, b] of cuts.sort((x, y) => x[0] - y[0])) { if (b <= at) continue; keep(at, Math.max(at, a)); flat += " " + text.slice(Math.max(at, a), b).replace(/[^\n]/g, ""); at = b; }
  keep(at, text.length);
  const code = [];
  let line = 1;
  for (const l of flat.split("\n")) { if (l.trim()) code.push({ line, text: l.trimEnd() }); line += 1 + (l.match(/\u0001/g) || []).length; }
  return { code, docs, comments };
}

const bareDocLines = (doc) => String(doc ?? "").split("\n").map((l) => l.replace(/^\s*(?:\/\*\*?|\/\/[/!]*|#+|-{2,}|\*(?!\/))?\s*/, "").trim());
/** Lines of a doc that tidy may not touch: tool directives, and LuaLS annotations (they are the types). */
const fixedDocLines = (doc, lang) => bareDocLines(doc).filter((l) => DIRECTIVE.test(l) || (lang === "lua" && l.startsWith("@") && !tagLine(l)));
/** With --args a LuaLS `@param` / `@field` line may gain its description at the end. */
const fixedKept = (x, y, args) => x.length === y.length && x.every((l, i) => l === y[i] || (args && /^@(?:param|field)\s/.test(l) && y[i].startsWith(`${l} `)));
const tagLines = (doc) => bareDocLines(doc).filter((l) => l.startsWith("@") && tagLine(l)).join("\n");
const argText = (doc, lang) => { const l = String(doc ?? "").split("\n"); return argLines(l, lang).map((i) => l[i].trimEnd()).join("\n"); };
const count = (list) => { const m = new Map(); for (const x of list) m.set(x, (m.get(x) || 0) + 1); return m; };
/** Items of `a` (with repeats) that `b` does not hold. */
const missing = (a, b) => { const m = count(b); return a.filter((x) => { const n = m.get(x) || 0; if (n) m.set(x, n - 1); return !n; }); };

/**
 * What an edit of a file changed besides the docstring prose and the argument block of the target symbols: [{what, line?,
 * symbol?}], empty = nothing else. before/after: {text, symbols, parseError?}; targets: {id: {modes}}, of which only those
 * with args or concise may change, and the argument block only with args. Deleting a target's marker line is allowed.
 */
export function docOnlyProblems({ before, after, lang, targets }) {
  if (after.parseError) return [{ what: `the file no longer parses (${after.parseError})` }];
  if (before.parseError) return [{ what: `the file did not parse before the run (${before.parseError})` }];
  const a = lf(before.text), b = lf(after.text);
  if (a === b) return [];
  const A = splitSource(a, lang, before.symbols), B = splitSource(b, lang, after.symbols);
  if (!A || !B) return [{ what: `no comment rules for this language (${lang}), so the edit cannot be checked` }];
  const out = [];
  const S = new Map(before.symbols.map((s) => [s.id, s])), T = new Map(after.symbols.map((s) => [s.id, s]));
  const name = (id) => S.get(id)?.name ?? T.get(id)?.name ?? "the file's top level";
  const short = (t) => (t.length > 80 ? `${t.slice(0, 77)}...` : t).replace(/\u0001/g, "\\n");

  // code: signatures, bodies, decorators, string literals (also those under a class member)
  for (let i = 0; i < Math.max(A.code.length, B.code.length); i++) {
    const x = A.code[i], y = B.code[i];
    if (x?.text === y?.text) continue;
    out.push({ what: `code changed: ${x ? `\`${short(x.text.trim())}\`` : "(end of file)"} → ${y ? `\`${short(y.text.trim())}\`` : "(removed)"}`, line: y?.line ?? x?.line, symbol: ownerOf(before.symbols, x?.line ?? Infinity) });
    break; // the first difference: the rest are shifted lines
  }
  for (const id of S.keys()) if (!T.has(id)) out.push({ what: `${name(id)} is gone or renamed`, symbol: id });
  for (const id of T.keys()) if (!S.has(id)) out.push({ what: `${name(id)} is new`, symbol: id });

  for (const [id, s] of S) {
    const n = T.get(id);
    if (!n) continue;
    const da = A.docs[id] ?? null, db = B.docs[id] ?? null;
    const modes = targets[id]?.modes ?? [];
    if (!needsAgent(modes)) { if (da !== db) out.push({ what: `the docstring of ${s.name} changed, which is not to be rewritten in this run`, line: n.docSpan?.start, symbol: id }); continue; }
    const args = modes.includes("args"), at = { line: n.docSpan?.start, symbol: id };
    if (da && !db) out.push({ what: `the docstring of ${s.name} was removed`, symbol: id });
    if (JSON.stringify(s.tags) !== JSON.stringify(n.tags) || tagLines(da) !== tagLines(db)) out.push({ what: `a hitl tag line of ${s.name} changed`, ...at });
    if (!fixedKept(fixedDocLines(da, lang), fixedDocLines(db, lang), args)) out.push({ what: `a tool directive or type annotation in the doc of ${s.name} changed`, ...at });
    if (!args && argText(da, lang) !== argText(db, lang)) out.push({ what: `the argument block of ${s.name} changed (this run has no args mode)`, ...at });
  }

  // comments outside docs, step comments included, per innermost symbol
  for (const owner of new Set([...A.comments, ...B.comments].map((c) => c.owner))) {
    const x = A.comments.filter((c) => c.owner === owner).map((c) => c.text), y = B.comments.filter((c) => c.owner === owner);
    const yt = y.map((c) => c.text);
    if (x.join("\n") === yt.join("\n")) continue;
    const got = missing(yt, x)[0];
    out.push({ what: `a comment in ${name(owner)} changed: \`${short(got ?? missing(x, yt)[0] ?? yt[0])}\``, line: y.find((c) => c.text === got)?.line, symbol: owner });
  }

  // markers: none new or edited; only a target's own may go
  const ma = attachMarkers(a, lang, before.symbols), mb = attachMarkers(b, lang, after.symbols);
  const key = (text) => (m) => `${m.id}\0${text.split("\n")[m.line - 1].trim()}`;
  if (missing(mb.map(key(b)), ma.map(key(a))).length) out.push({ what: "a `hitl: tidy` marker was added, moved or edited" });
  for (const k of missing(ma.map(key(a)), mb.map(key(b)))) { const id = k.split("\0")[0]; if (!targets[id]) out.push({ what: `the \`hitl: tidy\` marker of ${name(id)} was removed, which is not a target of this run` }); }
  return out;
}

export const problemText = (p) => `${p.what}${p.line ? ` (line ${p.line})` : ""}`;

/**
 * The tidier's edit guard. file: project-relative path; next: its text after the edit; run: the run file's content.
 * Returns a reason to refuse, or null. Anything that cannot be judged is refused.
 */
export async function guardEdit({ root, file, next, run, api, config }) {
  if (run?.schema !== RUN_SCHEMA || run.state === "reverted" || !run.targets || !run.files) return "no tidy run is open here (`hitl-index tidy start` writes its target list)";
  const base = file && Object.hasOwn(run.files, file) ? run.files[file].base : null;
  if (typeof base !== "string") return `${file ?? "this file"} holds no target of this tidy run (targets: ${Object.keys(run.targets).join(", ")})`;
  if (typeof next !== "string") return "the edit cannot be computed: old_string must match the file exactly";
  const problems = await fileProblems({ root, file, before: base, after: next, targets: run.targets, api, config });
  return problems.length ? `${problems.slice(0, 3).map(problemText).join("; ")}. Tidy edits only the docstring prose and argument block of its targets` : null;
}

/** docOnlyProblems of one project file from its two texts. */
export async function fileProblems({ root, file, before, after, targets, api, config }) {
  if (before === after) return [];
  const [x] = await api.parseSources(root, [{ path: file, content: before }], config);
  const [y] = await api.parseSources(root, [{ path: file, content: after }], config);
  if (!x || !y) return [{ what: `${file} is not an indexed source file` }];
  return docOnlyProblems({ lang: api.langOf(file, config), targets, before: { text: before, symbols: x.symbols, parseError: x.parseError }, after: { text: after, symbols: y.symbols, parseError: y.parseError } });
}
