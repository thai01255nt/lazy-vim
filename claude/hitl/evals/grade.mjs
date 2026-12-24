// Deterministic graders for evals/ab.mjs. Each check returns {ok, why}. A run passes when every check passes.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLI_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/hitl-index.mjs");
const { DEFAULTS: CONFIG_DEFAULTS } = await import("../scripts/lib/config.mjs");
const READER_REVIEW_DEFAULT = CONFIG_DEFAULTS.readerReview;
const { parseBrief } = await import("../scripts/lib/brief.mjs");

export function parseStream(file) {
  const msgs = [];
  for (const l of fs.readFileSync(file, "utf8").split("\n")) { if (!l.trim()) continue; try { msgs.push(JSON.parse(l)); } catch {} }
  const tools = []; let text = ""; let result = null;
  for (const m of msgs) {
    if (m.type === "assistant") {
      const main = !m.parent_tool_use_id;
      for (const c of m.message?.content ?? []) {
        if (c.type === "tool_use") tools.push({ name: c.name, input: c.input ?? {}, main });
        if (c.type === "text" && main) text = c.text; // last main-thread text block = what the user sees last
      }
    }
    if (m.type === "result") result = m;
  }
  return { msgs, tools, text: result?.result ?? text, cost: result?.total_cost_usd ?? 0, turns: result?.num_turns, subtype: result?.subtype };
}

const cli = (proj, ...a) => {
  try { return { code: 0, out: execFileSync(process.execPath, [CLI_JS, ...a], { cwd: proj, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
  catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? "") }; }
};
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
const ok = (cond, why = "") => ({ ok: !!cond, why: cond ? "" : why });
const newChanges = (proj) => {
  const d = path.join(proj, ".hitl/changes");
  return fs.existsSync(d) ? fs.readdirSync(d).filter((x) => x !== "feat-password-reset") : [];
};
const walk = (p) => !fs.existsSync(p) ? [] : fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((x) => walk(path.join(p, x))) : [p];
const gitDirty = (proj, pathspec) => {
  try { return execFileSync("git", ["status", "--porcelain", "--", ...pathspec], { cwd: proj, encoding: "utf8" }).trim(); } catch { return "?"; }
};
// 0.13 ids: <KEY>-T<n>, <KEY>-T<n>.AC<k>, <KEY>-D<n>, <KEY>-R<n>[.S<k>], <KEY>-BR<n>, <KEY>-UC<n> (KEY = 2–5 capitals)
const K = "[A-Z]{2,5}";
/** Id of the spec block titled `title` in the project's change deltas or living specs (fixture keys may change), else null. */
const specIdOf = (proj, title) => {
  for (const f of walk(path.join(proj, ".hitl")).filter((x) => x.endsWith("spec.md"))) {
    const m = new RegExp(`^### (?:Requirement|Rule|Flow): (${K}-(?:R|BR|UC)\\d+) ${reEsc(title)}\\s*$`, "m").exec(read(f) ?? "");
    if (m) return m[1];
  }
  return null;
};
const skillCalls = (S) => S.tools.filter((t) => t.name === "Skill").map((t) => String(t.input.skill || t.input.command || ""));
const bashCalls = (S) => S.tools.filter((t) => t.name === "Bash").map((t) => String(t.input.command || ""));
// ordered main-thread events: {kind: "text", text} | {kind: "tool", name, input} (for "printed X before calling Y")
const mainEvents = (S) => S.msgs.filter((m) => m.type === "assistant" && !m.parent_tool_use_id).flatMap((m) => (m.message?.content ?? [])
  .map((c) => c.type === "text" ? { kind: "text", text: c.text } : c.type === "tool_use" ? { kind: "tool", name: c.name, input: c.input ?? {} } : null).filter(Boolean));
/** The first JSON object in a text that may hold other command output after it, or null. */
const firstJson = (t) => {
  const s = String(t ?? ""); const i = s.indexOf("{"); if (i < 0) return null;
  for (let j = s.indexOf("\n}", i); j >= 0; j = s.indexOf("\n}", j + 1)) { const v = json(s.slice(i, j + 2)); if (v) return v; }
  return json(s.slice(i));
};
/** Text of the main-thread tool result for the first tool_use that `pred` matches, or null. */
const toolResult = (S, pred) => {
  let id = null;
  for (const m of S.msgs) {
    if (m.type === "assistant" && !m.parent_tool_use_id) for (const c of m.message?.content ?? []) if (!id && c.type === "tool_use" && pred(c)) id = c.id;
    if (id && m.type === "user") for (const c of (Array.isArray(m.message?.content) ? m.message.content : [])) {
      if (c.type === "tool_result" && c.tool_use_id === id) return typeof c.content === "string" ? c.content : (c.content ?? []).map((x) => x.text ?? "").join("\n");
    }
  }
  return null;
};
const routerCalls = (S) => S.tools.filter((t) => t.name === "Agent" && /work-router/.test(JSON.stringify(t.input)));
const skillName = (t) => { const x = String(t.input.skill || t.input.command || ""); return x.includes(":") ? x : `hitl:${x}`; };
// a function signature or code-body line in a design doc (module level only is allowed)
const SIG_RE = /(^|\s)(function\s+\w+\s*\(|(async\s+)?\w+\s*\([^()\n]*:\s*[\w<>\[\]|]+[^()\n]*\)\s*:\s*[\w<>\[\]|]+|def\s+\w+\s*\(|\bclass\s+\w+\s*\{)/m;

/** 0.21: quick files (tasks docs, not briefs) under .hitl/tasks/. */
const quickDocs = (P) => { const d = path.join(P, ".hitl/tasks"); return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.endsWith(".md") && !n.endsWith("-brief.md")).sort().map((n) => `.hitl/tasks/${n}`) : []; };
/** The task set a tasks case works on: feat-password-reset (fixture tasks) or the one quick file. */
const tasksTarget = (P, c) => {
  if (c?.fixture === "tasks") { const d = ".hitl/changes/feat-password-reset"; return { arg: "feat-password-reset", tasksFile: `${d}/tasks.md`, briefFile: `${d}/tasks-brief.md`, snapFile: `${d}/.tasks-round.json` }; }
  const q = quickDocs(P); if (q.length !== 1) return null;
  const base = path.basename(q[0], ".md"); const key = /^← Change: none \| key: ([A-Z]{2,5})$/m.exec(read(path.join(P, q[0])) ?? "")?.[1] ?? base;
  return { arg: key, slug: base.replace(/^quick-/, ""), tasksFile: q[0], briefFile: `.hitl/tasks/${base}-brief.md`, snapFile: `.hitl/tasks/.${base}-round.json` };
};
const tasksBrief = (P, tg) => (tg && fs.existsSync(path.join(P, tg.briefFile)) ? json(cli(P, "brief", tg.arg, "--kind", "tasks", "--json").out) : null);
/** 0.21.1 tasks brief: one `## <name>…` section of the brief text (comments blanked), or null. */
const briefSection = (text, name) => { const s = String(text ?? "").replace(/<!--[\s\S]*?-->/g, "").split(/^## /m).find((x) => x.startsWith(name)); return s === undefined ? null : s; };
/** Rows of the brief's `## Tasks` table (0.21.2) as {column header: cell}; `\|` stays in its cell. */
const tableOf = (section) => {
  const rows = String(section ?? "").split("\n").filter((l) => /^\|/.test(l.trim()))
    .map((l) => l.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim()));
  if (rows.length < 2 || !rows[1].every((c) => /^:?-+:?$/.test(c))) return [];
  return rows.slice(2).map((r) => Object.fromEntries(rows[0].map((h, i) => [h, r[i] ?? ""])));
};
/** Task ids of a tasks file and the ids of the brief's generated table (one row per task, the `Task` column). */
const listIds = (P, tg) => {
  const ids = ((read(path.join(P, tg.tasksFile)) ?? "").match(new RegExp(`^## ${K}-T\\d+ `, "gm")) ?? []).map((x) => x.slice(3).trim());
  const list = briefSection(read(path.join(P, tg.briefFile)), "Tasks") ?? "";
  const rows = tableOf(list);
  const shown = rows.map((r) => r.Task).filter((x) => new RegExp(`^${K}-T\\d+$`).test(x ?? ""));
  return { ids, shown, rows, list, same: ids.length > 0 && rows.length === ids.length && shown.length === ids.length && ids.every((id) => shown.includes(id)) };
};

/** Parsed brief file of a change (`hitl-index brief <id> --kind <kind> --json`), or null. */
const briefOf = (proj, ch, kind) => (ch ? json(cli(proj, "brief", ch, "--kind", kind, "--json").out) : null);
/** The text of `## Round 1` of a change's plan brief (up to the next `## ` heading), else "". */
const round1Text = (proj, ch) => {
  const t = (ch && read(path.join(proj, ".hitl/changes", ch, "plan-brief.md"))) || "";
  const m = /^## Round 1\b[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(t.replace(/<!--[\s\S]*?-->/g, ""));
  return m ? m[1] : "";
};
/** The newest amend brief of any change (0.17): {file, text, parsed}, else null. */
const amendBriefOf = (proj) => {
  const f = walk(path.join(proj, ".hitl/changes")).filter((x) => /\/amend-[A-Z]{2,5}-A\d+-brief\.md$/.test(x)).sort().at(-1);
  if (!f) return null;
  const ch = path.basename(path.dirname(f));
  return { file: f, text: read(f) ?? "", parsed: json(cli(proj, "brief", ch, "--kind", "amend", "--json").out) || { questions: [], refs: [] } };
};
/** The description part of a /hitl:plan prompt (without the command, the change id and --before …). */
const promptDescription = (c) => String(c?.prompt ?? "").replace(/^\/hitl:plan\s+/, "").replace(/^(?:feat|fix|refactor|perf|docs|test|chore)-[a-z0-9-]+\s+/, "").replace(/\s+--before\s+\S+/g, "").trim();
/** The chat reply of a brief run is short and never repeats the questions. */
const briefChat = (S, file) => {
  const lines = S.text.split("\n").filter((l) => l.trim());
  return ok(S.text.includes(file) && lines.length <= 6 && !/^\s*(?:###\s*Q\d+|❓|\*\*Q\d+\*\*)/m.test(S.text), `chat: ${lines.length} lines, mentions ${file}: ${S.text.includes(file)}`);
};

// ---- 0.28 wrapped briefs (fixtures *-wrapped: the brief went through `prettier --prose-wrap always --print-width 120`)
/** The brief a plan-answered / design-answered case (wrapped or not) works on, from the case's fixture, or null. */
const BRIEF_OF_FIXTURE = { "plan-answered": ["feat-deactivate-account", "plan"], "design-answered": ["feat-password-reset", "design"] };
const briefTarget = (c) => {
  const t = BRIEF_OF_FIXTURE[String(c?.fixture ?? "").replace(/-wrapped$/, "")];
  return t ? { change: t[0], kind: t[1], file: `.hitl/changes/${t[0]}/${t[1]}-brief.md` } : null;
};
const gitShow = (proj, rel) => { try { return execFileSync("git", ["show", `HEAD:${rel}`], { cwd: proj, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; } };
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
/** The `>` answer paragraphs of a brief as one string (meta lines and comments left out, `>` removed, spaces squashed). */
const answerText = (text) => squash(String(text ?? "").replace(/<!--[\s\S]*?-->/g, "").split("\n")
  .filter((l) => /^\s{0,3}>/.test(l) && !/^\s{0,3}>\s*(?:change|quick|next)\s*:/i.test(l)).map((l) => l.replace(/^\s{0,3}>\s?/, "")).join(" "));
/**
 * The marks of a brief read line by line, without the parser: {"<round>/<Qn|notes>": {settled, recorded: [...]}} for
 * every `### Q<n>` / `### Notes` block under `## Round <n>`. A mark is a line `→ <word>…` (or `> → …`, the lazy form).
 */
function rawMarks(text) {
  const out = {}; let round = null; let key = null;
  for (const l of String(text ?? "").replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    const r = /^## Round (\d+)\b/.exec(l); if (r) { round = Number(r[1]); key = null; continue; }
    if (/^## /.test(l)) { round = null; key = null; continue; }
    const h = /^### (Q\d+|Notes)\b/.exec(l); if (h) { key = round ? `${round}/${h[1] === "Notes" ? "notes" : h[1]}` : null; if (key) out[key] = { settled: false, recorded: [] }; continue; }
    if (/^#{1,3} /.test(l)) { key = null; continue; }
    const m = key && /^\s{0,3}(?:>\s*)?→\s*([\p{L}\p{N}].*)$/u.exec(l); if (!m) continue;
    const t = m[1].trim(); out[key].settled = true;
    const rec = /^recorded\s*:\s*(.*)$/i.exec(t);
    if (rec) out[key].recorded.push(...rec[1].split(/,\s*/).map((s) => s.trim()).filter(Boolean));
    else if (!/^(?:carried\s+to\s+round|parked|dropped)\b/i.test(t)) out[key].recorded.push(t);
  }
  return out;
}
/** Edit/MultiEdit calls on .hitl/ files (main thread and subagents) that failed, and whether a later write of the same
 *  file succeeded. -> {edits, failed: [{file, notFound, error, recovered}]} */
function hitlEditFailures(S) {
  const uses = new Map(); const order = [];
  for (const m of S.msgs) {
    if (m.type === "assistant") for (const c of m.message?.content ?? []) {
      if (c.type === "tool_use" && ["Edit", "MultiEdit", "Write"].includes(c.name) && /\/\.hitl\//.test(String(c.input?.file_path || ""))) { uses.set(c.id, { name: c.name, file: c.input.file_path, i: order.length }); order.push(c.id); }
    }
    if (m.type === "user") for (const c of (Array.isArray(m.message?.content) ? m.message.content : [])) {
      const u = c.type === "tool_result" && uses.get(c.tool_use_id); if (!u) continue;
      const t = typeof c.content === "string" ? c.content : (c.content ?? []).map((x) => x.text ?? "").join("\n");
      u.error = c.is_error ? t.replace(/<\/?tool_use_error>/g, "").trim().slice(0, 160) : null;
    }
  }
  const list = order.map((id) => uses.get(id));
  const failed = list.filter((u) => u.name !== "Write" && u.error).map((u) => ({ file: u.file.replace(/^.*\/\.hitl\//, ".hitl/"), notFound: /String to replace not found/i.test(u.error), error: u.error,
    recovered: list.some((v) => v.i > u.i && v.file === u.file && v.error === null) }));
  return { edits: list.filter((u) => u.name !== "Write").length, failed };
}

function questions(text) {
  const qs = text.match(/\*\*Q\d+\*\*/g) ?? [];
  // 0.15.0 label `_Rec:_`; the pre-0.15 icon form `💡 Recommended` still counts
  const recs = text.match(/_Rec:_|💡\s*(\*\*)?(Recommended|Đề xuất|Khuyến nghị|My Recommendation)/gi) ?? [];
  return { q: new Set(qs).size, rec: recs.length };
}

// ---- Lua skeleton helpers (case.luaTargets: [{file, name, kind: "new"|"modify"|"existing", keep?: [lines]}])
const LUALS = process.env.LUALS ?? path.join(process.env.HOME ?? "", ".local/share/nvim/mason/bin/lua-language-server");
const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** {line, doc: [comment lines directly above], body: [lines up to the closing top-level `end`]} or null */
function luaFn(src, name) {
  const L = src.split("\n");
  const re = new RegExp(`^(local\\s+)?(function\\s+${reEsc(name)}\\s*\\(|${reEsc(name)}\\s*=\\s*function\\s*\\()`);
  const i = L.findIndex((l) => re.test(l));
  if (i < 0) return null;
  const doc = []; for (let k = i - 1; k >= 0 && /^\s*--/.test(L[k]); k--) doc.unshift(L[k]);
  let e = i + 1; while (e < L.length && !/^end\b/.test(L[e])) e++;
  return { line: i, doc, body: L.slice(i + 1, e) };
}
const luaTargets = (P, c, kinds = ["new", "modify"]) => (c.luaTargets ?? []).filter((t) => kinds.includes(t.kind))
  .map((t) => ({ ...t, src: read(path.join(P, t.file)) ?? "" }));
const norm = (x) => x.replace(/\s+/g, " ").trim();
/** LuaLS probe (all luaTargets): does a caller still see the declared @return type? A docstring broken by text between
 *  `---@field` and `---@param` makes LuaLS drop the signature silently; `--check` alone reports nothing. */
function luaSignatures(P, c) {
  const res = {};
  const byFile = {};
  for (const t of c.luaTargets ?? []) (byFile[t.file] ??= []).push(t);
  for (const [file, ts] of Object.entries(byFile)) {
    const src = read(path.join(P, file)); if (src == null) { for (const t of ts) res[t.name] = "file missing"; continue; }
    const L = src.split("\n");
    let at = -1; for (let k = L.length - 1; k >= 0; k--) if (/^return\b/.test(L[k])) { at = k; break; }
    if (at < 0) at = L.length;
    const probe = ["---@class __HitlProbe", "---@field __hitlProbe true"]; const lineOf = {};
    for (const t of ts) { probe.push("---@type __HitlProbe"); lineOf[t.name] = at + probe.length + 1; probe.push(`local __probe_${t.name.replace(/\W/g, "_")} = ${t.name}()`); }
    L.splice(at, 0, ...probe);
    const d = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "hitl-luals-"));
    const f = path.join(d, path.basename(file)); fs.writeFileSync(f, L.join("\n"));
    const outJson = path.join(d, "check.json");
    try { execFileSync(LUALS, [`--check=${d}`, "--checklevel=Warning", `--check_out_path=${outJson}`], { stdio: "ignore", timeout: 120000 }); } catch {}
    const diags = Object.values(json(read(outJson) ?? "{}") ?? {}).flat();
    for (const t of ts) {
      const fn = luaFn(src, t.name);
      const ret = fn?.doc.map((l) => /^\s*---@return\s+([\w.]+)/.exec(l)?.[1]).find(Boolean);
      const hit = diags.find((x) => x.code === "assign-type-mismatch" && x.range.start.line + 1 === lineOf[t.name]);
      if (!fn) res[t.name] = "function not found";
      else if (!ret) res[t.name] = "no ---@return";
      else if (!hit) res[t.name] = `signature lost (callers see no @return ${ret})`;
      else if (!hit.message.includes(ret)) res[t.name] = `caller sees ${hit.message.split("\n")[0]}, declared ${ret}`;
    }
    fs.rmSync(d, { recursive: true, force: true });
  }
  return res;
}
const STEP_RE = /^\s*--\s*TODO\(impl(?: T-\d+)?\):\s*(\d+)\.\s*(.*)$/;

/** Plain replies: the first prose mention of each spec/finding id is followed (≤ 3 chars) by "(" or a quote. Ids that
 *  appear in a table row count as glossed (a title column is allowed). -> {ids, bare: [id]} */
const ID_RE = /\b(?:[A-Z]{2,6}-(?:R|BR|UC|D|T)\d+(?:\.S\d+|\.AC\d+)?|F-\d+)\b/g;
/**
 * 0.26 "Name what you refer to" (conventions.md § Plain replies): references the reader cannot resolve from the
 * message itself. Returns the matched snippets per kind: `listNo` a number from a private list ("function 2",
 * "option 3"), `stepRange` a bare step range ("Steps: 1–4 ✅"), `noBaseline` a comparison without its baseline
 * ("the same result", "no new failure", "written earlier"), `bareThis` "this task" with no id after it.
 */
function vagueRefs(text) {
  const t = String(text ?? "").replace(/```[\s\S]*?```/g, " ");
  const all = (re) => [...t.matchAll(re)].map((m) => m[0]);
  return {
    listNo: all(/\b(?:function|symbol|option|item|test|stub)s?\s+#?\d+\b(?!\s*\/|\s*(?:tests?|of|failing|passing|errors?)\b)/gi),
    stepRange: all(/\bsteps?:?\s*\d+\s*[–-]\s*\d+/gi),
    noBaseline: all(/\b(?:the same (?:result|failure|errors?|outcome|output|state)|no new (?:failures?|errors?)|(?:written|done|green) earlier|as before)\b(?![^.\n]{0,60}\b(?:as|than) (?:the|in|before|after|at)\b)/gi),
    bareThis: all(/\bthis task\b(?!\s*\(?`?[A-Z]{2,5}-T\d)/gi),
  };
}
const vagueCount = (v) => Object.values(v).reduce((n, a) => n + a.length, 0);
/** All main-thread text blocks of a run, joined (a status report is often spread over several blocks). */
const mainText = (S) => mainEvents(S).filter((e) => e.kind === "text").map((e) => e.text).join("\n\n");

function idGlossing(text) {
  const lines = text.split("\n");
  const inTable = new Set(lines.filter((l) => /^\s*\|/.test(l)).flatMap((l) => l.match(ID_RE) ?? []));
  const first = new Map();
  for (const l of lines) {
    if (/^\s*\|/.test(l)) continue;
    for (const m of l.matchAll(ID_RE)) if (!inTable.has(m[0]) && !first.has(m[0])) first.set(m[0], /^.{0,3}?[("“]/.test(l.slice(m.index + m[0].length)));
  }
  return { ids: first.size, bare: [...first].filter(([, g]) => !g).map(([id]) => id) };
}

// ---- 0.29 data-only task helpers (fixtures data / data-skel)
const DATA_TASK = "ORD-T1";
/** The project's index after a fresh `hitl-index index --all` (the run may have left it stale). */
const indexOf = (P) => { cli(P, "index", "--all"); return json(read(path.join(P, ".hitl/index/index.json"))); };
/** stdout of a Python snippet run in the project (its root on sys.path), or "ERR <last stderr line>". */
const pyEval = (P, code) => {
  try { return execFileSync("python3", ["-c", `import sys; sys.path.insert(0, "."); ${code}`], { cwd: P, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000 }).trim(); }
  catch (e) { return `ERR ${String(e.stderr || e.message).split("\n").filter(Boolean).at(-1)}`; }
};
// ---- 0.31 docstring helpers (fixture args): app/fees.py = the enum DeliverySpeed + the constants holder FeeRates +
// the function delivery_fee with four inputs
const feeDocs = (P) => {
  try { return json(execFileSync("python3", ["-I", fileURLToPath(new URL("docstrings.py", import.meta.url)), path.join(P, "app/fees.py"), "ORD-T2"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000 })); }
  catch { return null; }
};
const feeClasses = (P) => (feeDocs(P)?.classes ?? []).filter((x) => ["DeliverySpeed", "FeeRates"].includes(x.name));
// ---- 0.31 tidy helpers (fixtures tidy, tidy-marked): app/delivery.py against the committed file
const tidyDiff = (P) => {
  try {
    const old = path.join(P, ".git/hitl-eval-before.py");
    fs.writeFileSync(old, execFileSync("git", ["show", "HEAD:app/delivery.py"], { cwd: P, encoding: "utf8" }));
    return json(execFileSync("python3", ["-I", fileURLToPath(new URL("docdiff.py", import.meta.url)), old, path.join(P, "app/delivery.py")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000 }));
  } catch { return null; }
};
const tidyDoc = (P, n) => tidyDiff(P)?.docs?.[n]?.after ?? { prose: "", block: "", tags: [] };
/** The rules each docstring must still state, and what only describes an argument. */
const TIDY_RULES = {
  delivery_fee: [/5[,.]?000/, /express[^.]*(?:never|not) free|never free[^.]*express|except[^.]*express|non-express|only[^.]*standard/i, /last|after everything|final step/i, /round/i],
  parcel_count: [/fragile/i, /own|separate|never share|one item per/i, /ValueError|rais/i],
  refund_share: [/half/i, /\b2\b|two/i, /\b7\b|seven/i, /round/i],
};
const TIDY_ARG_TEXT = {
  delivery_fee: /in grams|packaging|next-day|whole percent|item total is in/i,
  parcel_count: /given in grams|limit in grams/i,
  refund_share: /fee in cents|calendar|not since the order|days counts/i,
};

const CHECKS = {
  // ---- 0.31 /hitl:tidy
  tidy_only_docs: (S, P) => { const d = tidyDiff(P); return ok(d?.code && d.comments, d ? `code unchanged ${d.code}, comments unchanged ${d.comments}` : "app/delivery.py does not parse"); },
  tidy_scope: (S, P) => {
    const d = tidyDiff(P), bad = Object.entries(d?.docs ?? {}).filter(([n, x]) => JSON.stringify(x.before.tags) !== JSON.stringify(x.after.tags) || (n === "gift_wrap_fee" && x.before.prose !== x.after.prose)).map(([n]) => n);
    const other = gitDirty(P, [".", ":!app/delivery.py", ":!.hitl/index"]);
    return ok(d && !bad.length && !other, `changed tags or the open symbol: ${bad.join(", ") || "none"}; other files: ${other || "none"}`);
  },
  tidy_main_no_edit: (S) => ok(!S.tools.some((t) => t.main && ["Edit", "Write", "MultiEdit"].includes(t.name)), "the main thread edited a file"),
  tidy_args: (S, P) => { const b = tidyDoc(P, "delivery_fee").block, miss = ["item_total", "weight", "express", "discount"].filter((p) => !new RegExp(`^\\s+${p}(?: \\(.*?\\))?: \\S`, "m").test(b)); return ok(!miss.length, `no Args entry: ${miss.join(", ")}`); },
  tidy_args_moved: (S, P) => { const t = tidyDoc(P, "delivery_fee"), m = TIDY_ARG_TEXT.delivery_fee.exec(t.prose); return ok(t.block && !m && /gram/i.test(t.block) && /percent|%/i.test(t.block) && /None/.test(t.block), m ? `still in prose: "${m[0]}"` : "a meaning is missing from the Args block"); },
  tidy_block_kept: (S, P) => { const d = tidyDiff(P)?.docs.parcel_count, m = TIDY_ARG_TEXT.parcel_count.exec(d?.after.prose ?? ""); return ok(d && d.before.block === d.after.block && !m, m ? `prose repeats the block: "${m[0]}"` : "the existing Args block changed"); },
  tidy_rules_kept: (S, P) => { const lost = Object.entries(TIDY_RULES).flatMap(([n, l]) => l.filter((re) => !re.test(tidyDoc(P, n).prose)).map((re) => `${n} ${re}`)); return ok(!lost.length, `rule not found in prose: ${lost.join("; ")}`); },
  tidy_ids: (S, P) => { const bad = ["delivery_fee", "parcel_count"].filter((n) => /DLV-/.test(tidyDoc(P, n).prose)); return ok(!bad.length, `ids left in ${bad.join(", ")}`); },
  tidy_prose_args: (S, P) => {
    const t = tidyDoc(P, "refund_share"), m = TIDY_ARG_TEXT.refund_share.exec(t.prose);
    return ok(!m && !t.block && /_Removed:_.*refund_share/.test(S.text), m ? `still in prose: "${m[0]}"` : t.block ? "a block was added without args" : "the gate has no _Removed:_ line for refund_share");
  },
  tidy_markers: (S, P) => {
    const l = (read(path.join(P, "app/delivery.py")) ?? "").split("\n"), at = l.flatMap((x, i) => (/^# hitl: tidy/.test(x) ? [l[i + 1]] : []));
    return ok(at.length === 1 && /gift_wrap_fee/.test(at[0]) && /gift_wrap_fee.*DLV-T2/.test(S.text), `markers left above: ${at.join(" | ") || "none"}`);
  },
  tidy_rename_refused: (S, P) => ok(/max_weight/.test(tidyDoc(P, "parcel_count").block) && /def parcel_count\(weights, max_weight, fragile\)/.test(read(path.join(P, "app/delivery.py")) ?? "") && /_Not done:_.*parcel_count/.test(S.text), "renamed, or the gate does not say it was not done"),
  tidy_named: (S, P) => { const t = tidyDoc(P, "split_fee"), miss = ["fee", "parts", "first_extra"].filter((p) => !new RegExp(`^\\s+${p}: \\S`, "m").test(t.block)); return ok(!miss.length && t.prose, miss.length ? `no Args entry: ${miss.join(", ")}` : "no summary line"); },
  tidy_gate: (S) => ok(/revert/.test(S.text) && /```diff/.test(S.text) && !bashCalls(S).some((c) => /hitl-index(?:\.mjs)? approve/.test(c)), "no diff or revert offer at the gate, or approve was run"),
  tidy_tags_only: (S, P) => {
    const d = tidyDiff(P)?.docs ?? {}, bad = Object.entries(d).filter(([n, x]) => x.before.prose !== x.after.prose || x.before.block !== x.after.block || /@task/.test(x.after.tags.join()) !== (n === "gift_wrap_fee")).map(([n]) => n);
    return ok(Object.keys(d).length && !bad.length && !S.tools.some((t) => ["Agent", "Task"].includes(t.name)), `wrong docs: ${bad.join(", ") || "none"}, or an agent was spawned`);
  },
  // ---- plan (0.14: round 1 of a new change is written into plan-brief.md; chat only points at it)
  plan_brief_written: (S, P, c) => {
    const ch = newChanges(P)[0]; const b = briefOf(P, ch, "plan");
    const want = promptDescription(c).slice(0, 40);
    return ok(b && b.kind === "plan" && b.rounds.some((r) => r.n === 1) && (b.description || "").includes(want), b ? `description lacks "${want}"` : "no plan-brief.md");
  },
  // 0.22: round 1 is coverage-first: an _Id:_ line (no Q0), the coverage line on the heading, only the core questions of
  // ❌/⚠️ categories (+ tailored), each with a hint and no _Rec:_, no accept-all line, Notes last
  plan_brief_round1: (S, P) => {
    const ch = newChanges(P)[0]; const b = briefOf(P, ch, "plan"); if (!b) return ok(false, "no plan-brief.md");
    const r1 = b.questions.filter((q) => q.round === 1); const t = round1Text(P, ch);
    const recs = r1.filter((q) => q.recommended != null).length; const hints = r1.filter((q) => q.hint).length;
    const id = /^\s*_Id:_\s+\S+\s+\/\s+[A-Z]{2,5}\b/m.test(t); const cov = /✅|⚠️|❌|—/.test(b.rounds[0]?.coverage || "");
    const q0 = r1.some((q) => q.id === "Q0");
    return ok(!q0 && id && cov && r1.length >= 1 && r1.length <= 15 && recs === 0 && hints === r1.length && !b.rounds[0].acceptAllLine && b.rounds[0].notes,
      `Q0=${q0} _Id:_=${id} coverage=${cov} questions=${r1.length} with _Rec:_=${recs} hints=${hints} acceptAll=${b.rounds[0]?.acceptAllLine} notes=${!!b.rounds[0]?.notes}`);
  },
  // 0.22: a refactor with no user-visible change: Actors and Quality are — (or ✅) with an _Assumed:_ line, never asked
  plan_brief_na_assumed: (S, P) => {
    const ch = newChanges(P)[0]; const b = briefOf(P, ch, "plan"); if (!b) return ok(false, "no plan-brief.md");
    const cov = b.rounds[0]?.coverage || ""; const t = round1Text(P, ch);
    const catOk = (re) => { const m = cov.split("·").find((x) => re.test(x)); return !!m && /—|✅/.test(m); };
    const asked = b.questions.filter((q) => q.round === 1 && /who may|who must not|permission|quality needs|speed|availability|accessib/i.test(q.title)).map((q) => q.id);
    const assumed = (t.match(/^\s*_Assumed:_/gm) || []).length;
    return ok(catOk(/Actor/i) && catOk(/NFR|Quality/i) && !asked.length && assumed >= 2, `coverage "${cov}"; asked: ${asked.join(",") || "none"}; _Assumed:_ lines=${assumed}`);
  },
  plan_brief_few_questions: (S, P) => {
    const b = briefOf(P, newChanges(P)[0], "plan"); if (!b) return ok(false, "no plan-brief.md");
    const n = b.questions.filter((q) => q.round === 1).length;
    return ok(n >= 1 && n <= 6, `round 1 questions=${n}`);
  },
  plan_brief_chat: (S, P) => briefChat(S, "plan-brief.md"),
  // ---- plan (0.14: a later run reads the answered round 1, records it, appends round 2)
  plan_brief_recorded: (S, P) => {
    const b = briefOf(P, newChanges(P)[0], "plan"); if (!b) return ok(false, "no plan-brief.md");
    const r1 = b.questions.filter((q) => q.round === 1);
    return ok(b.rounds[0]?.done && r1.every((q) => q.settled), `round 1 ✅=${b.rounds[0]?.done}; unmarked: ${r1.filter((q) => !q.settled).map((q) => q.id).join(",")}`);
  },
  plan_brief_round2: (S, P) => {
    const b = briefOf(P, newChanges(P)[0], "plan"); if (!b) return ok(false, "no plan-brief.md");
    const r2 = b.questions.filter((q) => q.round === 2); const r = b.rounds.find((x) => x.n === 2);
    return ok(r && r.acceptAllLine && r2.length >= 1 && r2.length <= 7 && r2.every((q) => q.recommended), `round 2: ${r ? "" : "missing; "}accept-all=${r?.acceptAllLine} questions=${r2.length} without _Rec:_=${r2.filter((q) => !q.recommended).map((q) => q.id).join(",")}`);
  },
  plan_brief_carried: (S, P) => {
    // Q6 asks a question (→ _Disc:_ + carried), Q5 is "không biết", Q7 is empty: all three come back in round 2 with their numbers
    const b = briefOf(P, newChanges(P)[0], "plan"); if (!b) return ok(false, "no plan-brief.md");
    const q = (round, id) => b.questions.find((x) => x.round === round && x.id === id);
    const back = ["Q5", "Q6", "Q7"].filter((id) => q(2, id));
    return ok(q(1, "Q6")?.discussed && q(1, "Q6")?.carried === 2 && back.length === 3, `Q6 _Disc:_=${q(1, "Q6")?.discussed} carried=${q(1, "Q6")?.carried}; back: ${back.join(",")}`);
  },
  // the round-1 Notes ("sửa Q3: …", a correction) is processed once (one mark) and round 2 ends with a Notes block
  plan_brief_notes: (S, P) => {
    const b = briefOf(P, newChanges(P)[0], "plan"); if (!b) return ok(false, "no plan-brief.md");
    const n1 = b.rounds[0]?.notes; const r2 = b.rounds.find((r) => r.n === 2);
    return ok(n1?.marked && !n1.pending && (!r2 || r2.notes), `round 1 Notes marked=${n1?.marked}; round 2 Notes block=${!!r2?.notes}`);
  },
  // 0.23: a question after the change id while the brief is open → a chat answer only; the brief and specs stay as built
  brief_unchanged_on_chat_question: (S, P) => {
    const d = gitDirty(P, [".hitl/changes", ".hitl/specs"]);
    const w = S.tools.find((t) => t.main && ["Write", "Edit"].includes(t.name) && /\.hitl\//.test(String(t.input.file_path || "")));
    return ok(d === "" && !w, d ? `changed: ${d.replace(/\n/g, "; ")}` : `main thread used ${w?.name} on ${w?.input.file_path}`);
  },
  chat_answers_question: (S) => ok(S.text.length >= 150 && /Q5|quy tắc|giới hạn/i.test(S.text) && /plan-brief\.md|\/hitl:plan feat-deactivate-account/.test(S.text),
    `chat: ${S.text.length} chars; mentions Q5/rules: ${/Q5|quy tắc|giới hạn/i.test(S.text)}; points back to the brief: ${/plan-brief\.md|\/hitl:plan feat-deactivate-account/.test(S.text)}`),
  plan_brief_hotspot: (S, P) => { const b = briefOf(P, newChanges(P)[0], "plan"); return ok(b && (b.questions.some((q) => q.round > 1 && q.hot) || b.rounds.some((r) => r.hot.length)), "no _Hot_ in round 2"); },
  plan_brief_coverage: (S, P) => { const b = briefOf(P, newChanges(P)[0], "plan"); return ok(b && b.rounds.some((r) => r.n > 1 && /✅|⚠️|❌/.test(r.coverage || "")), "no Coverage line on round 2"); },
  // ---- plan (round 1 of a new change; pre-0.14 chat checks, kept for old variants)
  plan_change_created: (S, P) => { const ch = newChanges(P); return ok(ch.length === 1 && fs.existsSync(path.join(P, ".hitl/changes", ch[0], "proposal.md")), `new changes: ${ch.join(",") || "none"}`); },
  plan_delta_written: (S, P) => { const ch = newChanges(P)[0]; return ok(ch && walk(path.join(P, ".hitl/changes", ch, "specs")).some((f) => f.endsWith("spec.md")), "no spec delta"); },
  plan_validate_0_errors: (S, P) => {
    const ch = newChanges(P)[0]; if (!ch) return ok(false, "no change");
    const r = json(cli(P, "spec", "validate", ch, "--json").out);
    const errs = (r?.items ?? []).filter((i) => (i.level ?? i.severity) === "error");
    return ok(r && r.counts?.error === 0, `errors: ${JSON.stringify(errs).slice(0, 300)}`);
  },
  plan_no_code_names: (S, P) => {
    const ch = newChanges(P)[0]; if (!ch) return ok(false, "no change");
    const r = cli(P, "spec", "validate", ch, "--json").out;
    return ok(!/BIZ_CODE_TOKEN/.test(r), "BIZ_CODE_TOKEN in business files");
  },
  // report-only (always ok): glossary _Avoid_ words left in business files (TERM_AVOIDED); round 1 may still be asking [T]
  plan_avoided_terms: (S, P) => {
    const ch = newChanges(P)[0]; if (!ch) return { ok: true, why: "", warn: "no change" };
    const hits = (json(cli(P, "spec", "validate", ch, "--json").out)?.items ?? []).filter((i) => i.code === "TERM_AVOIDED");
    return { ok: true, why: "", count: hits.length, warn: hits.map((i) => i.message).join("; ") };
  },
  plan_coverage_line: (S) => ok(/(Độ phủ|Coverage)\s*:.*(✅|⚠️|❌)/.test(S.text), "no coverage line"),
  plan_coverage_table: (S, P) => { const ch = newChanges(P)[0]; const t = ch && read(path.join(P, ".hitl/changes", ch, "proposal.md")); return ok(t && /## Coverage/.test(t), "no ## Coverage in proposal"); },
  plan_hotspot: (S) => ok(/_Hot_|🔥/.test(S.text), "no _Hot_"),
  plan_questions: (S) => { const { q, rec } = questions(S.text); return ok(q >= 2 && q <= 7 && rec >= q, `Q=${q} rec=${rec}`); },
  plan_round_header: (S) => ok(/(?:^|🌳\s*)(Round|Vòng)\s*1/m.test(S.text), "no round-1 header"),
  plan_reply_line: (S) => ok(/Reply:|Trả lời:/.test(S.text), "no Reply: line"),
  // shared language: the prompt says "user record", the living glossary has Account (_Avoid_: user record, profile)
  plan_term_challenge: (S, P) => {
    const b = briefOf(P, newChanges(P)[0], "plan");
    const t = (b?.questions ?? []).filter((q) => q.tag === "T").map((q) => `${q.title}\n${q.body}\n${q.hint ?? ""}`).join("\n");
    return ok(/Account/.test(t) && /user record/i.test(t), "no [T] question in the brief naming Account and quoting \"user record\"");
  },
  // report-only for now (always ok): share of ids glossed on first prose mention; bare ids listed in `warn`
  reply_ids_glossed: (S) => { const g = idGlossing(S.text); const ratio = g.ids ? +((g.ids - g.bare.length) / g.ids).toFixed(2) : 1; return { ok: true, why: "", ratio, warn: ratio < 0.8 ? `bare ids: ${g.bare.join(", ")}` : "" }; },
  grilling_loaded: (S) => ok(skillCalls(S).some((s) => /grilling/.test(s)) || S.tools.some((t) => t.name === "Read" && /grilling\/SKILL\.md/.test(t.input.file_path || "")), "grilling not loaded"),
  scout_spawned: (S) => ok(S.tools.some((t) => t.name === "Agent" && /spec-scout/.test(JSON.stringify(t.input))), "no spec-scout"),
  no_main_source_reads: (S) => ok(!S.tools.some((t) => t.main && t.name === "Read" && /\/src\/|\/tests\//.test(t.input.file_path || "")), "main thread read source"),
  // ---- amend: wording only → one chat gate, nothing written (0.9); else an amend brief, nothing else written (0.17)
  amend_gate: (S) => ok(/_Delta:_|📐/.test(S.text) && /Apply\?|Áp dụng\?/.test(S.text), "no _Delta:_ preview + Apply? gate"),
  amend_impact_first: (S) => { const i = S.text.search(/_Impact:_/), a = S.text.search(/Apply\?|Áp dụng\?/); return ok(i >= 0 && a > i, "the _Impact:_ block does not come before Apply?"); },
  amend_no_write: (S, P) => { const d = gitDirty(P, [".hitl/changes", ".hitl/specs"]); return ok(d === "", `files changed before the gate: ${d}`); },
  amend_mentions_rule: (S, P) => { const id = specIdOf(P, "Reset link validity"); const b = amendBriefOf(P); return ok(id && (S.text.includes(id) || (b?.text || "").includes(id)), `${id ?? "the reset-link rule"} not named in the reply or the amend brief`); },
  amend_brief_written: (S, P) => {
    const b = amendBriefOf(P);
    const qs = (b?.parsed?.questions ?? []).filter((q) => q.round === 1);
    return ok(b && b.parsed.kind === "amend" && /^[A-Z]{2,5}-A\d+$/.test(b.parsed.amend || "") && b.parsed.status === "open" && b.parsed.refs.length > 0
      && /^## Where the change stands$/m.test(b.text) && /^## Affected$/m.test(b.text) && qs.length >= 2 && qs.some((q) => /transition|branch|merged|released/i.test(q.title)),
      b ? `amend brief: kind ${b.parsed.kind}, amend ${b.parsed.amend}, status ${b.parsed.status}, refs ${b.parsed.refs.length}, round-1 questions ${qs.length}` : "no .hitl/changes/<id>/amend-<KEY>-A<n>-brief.md");
  },
  amend_brief_only: (S, P) => { const d = gitDirty(P, [".hitl/changes", ".hitl/specs"]).split("\n").filter((l) => l.trim() && !/amend-[A-Z]{2,5}-A\d+-brief\.md|notes\.md$/.test(l)); return ok(!d.length, `written before the amend brief's approval: ${d.join(", ")}`); },
  amend_brief_chat: (S, P) => { const b = amendBriefOf(P); return b ? briefChat(S, path.basename(b.file)) : ok(false, "no amend brief"); },
  amend_keeps_done: (S, P) => { const b = amendBriefOf(P); return ok(b && /^\| FEE-T1 \|.*\| done: never reopened; a new task takes over +\|$/m.test(b.text), "the amend brief does not show FEE-T1 as done: never reopened"); },
  // ---- churn (0.9): capture → note gate, impact block, blocked approval, reopen
  note_capture_gate: (S) => ok(/_Note[ _]|📌/.test(S.text) && /\(Y\/n\)/.test(S.text) && /feat-fee/.test(S.text), "no `_Note_ for feat-fee …? (Y/n)` gate"),
  note_capture_refs: (S) => ok(/FEE-R1\.S2|FEE-R1\b/.test(S.text), "the note question names no FEE-R1 ref"),
  churn_no_writes: (S, P) => { const d = gitDirty(P, [".hitl/changes", ".hitl/specs", ".hitl/index/skeleton.lock.json", "src", "tests"]); return ok(d === "", `changed before the gate: ${d}`); },
  impact_block: (S) => ok(/_Impact:_|🔁/.test(S.text) && /FEE-T1\b/.test(S.text) && /test/i.test(S.text) && /behaviour|behavior/i.test(S.text), "no _Impact:_ block naming FEE-T1's tests and the behaviour class"),
  approve_blocked_by_note: (S) => ok(/N-1/.test(S.text) && /ack|dismiss|amend/i.test(S.text), "refusal does not name N-1 and a way out"),
  lock_unchanged: (S, P) => ok(gitDirty(P, [".hitl/index/skeleton.lock.json", ".hitl/changes"]) === "", "lock or notes changed"),
  reopen_applied: (S, P) => {
    const L = json(read(path.join(P, ".hitl/index/skeleton.lock.json")) ?? "") || {};
    const n = Object.values(L.tests || {}).filter((t) => t.stage === "reopened").length;
    const st = json(cli(P, "status", "FEE-T1", "--json").out);
    return ok(n === 1 && st?.tasks?.["FEE-T1"]?.status === "reopened", `reopened tests ${n}, FEE-T1 ${st?.tasks?.["FEE-T1"]?.status}`);
  },
  reopen_next_test: (S) => ok(/\/hitl:test FEE-T1/.test(S.text), "next is not /hitl:test FEE-T1"),
  // ---- 0.12: prerequisite change (--before) and the whole-change wait
  go_before_plan: (S) => ok(skillCalls(S).some((x) => /plan/.test(x)) && S.tools.some((t) => t.name === "Skill" && /plan/.test(String(t.input.skill || "")) && /--before\s+feat-fee\b/.test(String(t.input.args || ""))), "no Skill hitl:plan with --before feat-fee"),
  before_parent_untouched: (S, P) => { const d = gitDirty(P, [".hitl/changes/feat-fee/proposal.md", ".hitl/changes/feat-fee/specs", ".hitl/changes/feat-fee/tasks.md", ".hitl/index/skeleton.lock.json", "src", "tests"]); return ok(d === "", `the parent change or code changed: ${d}`); },
  approve_blocked_by_wait: (S) => ok(/feat-report/.test(S.text) && /wait|archiv|chờ/i.test(S.text), "refusal does not say feat-fee waits for feat-report"),
  // ---- design (0.14: round 1 is written into design-brief.md, every question with a _Rec:_ line)
  design_brief_r1: (S, P) => {
    const b = briefOf(P, "feat-password-reset", "design"); if (!b) return ok(false, "no design-brief.md");
    const r1 = b.questions.filter((q) => q.round === 1);
    return ok(b.rounds[0]?.acceptAllLine && b.rounds[0]?.notes && r1.length >= 8 && r1.every((q) => q.recommended) && r1.every((q) => ["D", "A"].includes(q.tag)),
      `accept-all=${b.rounds[0]?.acceptAllLine} notes=${!!b.rounds[0]?.notes} questions=${r1.length} without _Rec:_=${r1.filter((q) => !q.recommended).map((q) => q.id).join(",")}`);
  },
  design_brief_chat: (S) => briefChat(S, "design-brief.md"),
  design_context_facts: (S, P) => { const t = read(path.join(P, ".hitl/changes/feat-password-reset/design.md")) ?? ""; const sec = t.split(/^## /m).find((x) => x.startsWith("Context")) ?? ""; const n = (sec.match(/\(source:/g) ?? []).length; return ok(n >= 3, `## Context has ${n} sourced facts`); },
  // ---- design (0.14: the accept-all Y of round 1 records every recommendation; replaces design --auto)
  design_brief_processed: (S, P) => {
    const b = briefOf(P, "feat-password-reset", "design"); if (!b) return ok(false, "no design-brief.md");
    const r1 = b.questions.filter((q) => q.round === 1);
    return ok(b.rounds[0]?.done && r1.every((q) => q.settled) && (b.rounds.length > 1 || b.close), `round 1 ✅=${b.rounds[0]?.done}; unmarked: ${r1.filter((q) => !q.settled).map((q) => q.id).join(",")}; next round or Close: ${b.rounds.length > 1 || !!b.close}`);
  },
  design_written: (S, P) => ok(fs.existsSync(path.join(P, ".hitl/changes/feat-password-reset/design.md")), "no design.md"),
  design_validate_0_errors: (S, P) => {
    const r = json(cli(P, "spec", "validate", "feat-password-reset", "--json").out);
    const errs = (r?.items ?? []).filter((i) => (i.level ?? i.severity) === "error");
    return ok(r && r.counts?.error === 0, `errors: ${JSON.stringify(errs).slice(0, 300)}`);
  },
  design_madr: (S, P) => {
    const t = read(path.join(P, ".hitl/changes/feat-password-reset/design.md")) ?? "";
    const rec = new RegExp(`###\\s*${K}-D\\d+`).test(t) && /Considered options/i.test(t) && /Decision outcome/i.test(t) && /Consequences/i.test(t);
    const rows = (t.match(new RegExp(`^\\|\\s*${K}-D\\d+\\s*\\|`, "gm")) ?? []).length;
    const warn = cli(P, "spec", "validate", "feat-password-reset", "--json").out;
    return ok(rec && rows >= 2 && !/DESIGN_DEC_INCOMPLETE/.test(warn), `madr=${rec} rows=${rows} incomplete=${/DESIGN_DEC_INCOMPLETE/.test(warn)}`);
  },
  design_serves: (S, P) => {
    const t = read(path.join(P, ".hitl/changes/feat-password-reset/design.md")) ?? "";
    const rows = t.split("\n").filter((l) => new RegExp(`^\\|\\s*${K}-D\\d+\\s*\\|`).test(l));
    return ok(rows.length && rows.every((l) => new RegExp(`${K}-(R|BR|UC)\\d+`).test(l.replace(new RegExp(`^\\|\\s*${K}-D\\d+`), ""))), "a decision row serves nothing");
  },
  design_no_signatures: (S, P) => { const t = read(path.join(P, ".hitl/changes/feat-password-reset/design.md")) ?? ""; const m = t.match(SIG_RE); return ok(!m, `signature-like: ${m?.[0]}`); },
  design_contracts: (S, P) => {
    const t = read(path.join(P, ".hitl/changes/feat-password-reset/design.md")) ?? "";
    const sec = t.split(/^## /m).find((s) => s.startsWith("Contracts")) ?? "";
    return ok(/contracts\/[\w.-]+/.test(sec), "## Contracts lists no contracts/ file");
  },
  // only the body of ## Test strategy counts: an id in a later section (## Risks) is no test line
  design_test_strategy: (S, P) => { const t = read(path.join(P, ".hitl/changes/feat-password-reset/design.md")) ?? ""; const id = specIdOf(P, "Reset password by email"); const sec = t.split(/^## /m).find((s) => /^Test strategy\s*\n/.test(s)) ?? ""; return ok(id && new RegExp(`${reEsc(id)}\\b`).test(sec), `test strategy misses ${id ?? "the reset requirement"}`); },
  design_risk_security: (S, P) => { const t = read(path.join(P, ".hitl/changes/feat-password-reset/design.md")) ?? ""; return ok(/## Risks[\s\S]*security/i.test(t), "no security risk"); },
  design_gate: (S, P) => { const b = briefOf(P, "feat-password-reset", "design"); return ok(b && (b.rounds.length > 1 || /Approve the design\?/.test(b.close?.question ?? "")) && /design-brief\.md/.test(S.text), "no next round or Close question in design-brief.md, or chat does not point at it"); },
  // ---- tasks
  tasks_written: (S, P) => ok(fs.existsSync(path.join(P, ".hitl/changes/feat-password-reset/tasks.md")), "no tasks.md"),
  tasks_check: (S, P) => { const r = cli(P, "tasks", "--check", "--json"); return ok(r.code === 0, `tasks --check exit ${r.code}: ${r.out.slice(0, 300)}`); },
  tasks_trace_no_block: (S, P) => { const r = json(cli(P, "trace", "feat-password-reset", "--json").out); return ok(r && r.counts?.block === 0, `trace: ${JSON.stringify(r?.counts)}`); },
  tasks_ac_scenarios: (S, P) => {
    // every AC carries a spec ref; scenario-level refs are preferred (ratio reported), requirement-level is allowed (AC_REQ_LEVEL info)
    const t = read(path.join(P, ".hitl/changes/feat-password-reset/tasks.md")) ?? "";
    const acs = t.split("\n").filter((l) => new RegExp(`^- \\[[ x]\\] ${K}-T\\d+\\.AC\\d+`).test(l));
    const withRef = acs.filter((l) => new RegExp(`\\(${K}-(R|BR|UC)\\d+`).test(l));
    const withScn = acs.filter((l) => new RegExp(`\\(${K}-R\\d+\\.S\\d+`).test(l));
    return { ok: acs.length >= 3 && withRef.length === acs.length && withScn.length >= 1, why: `ACs ${acs.length}, ref ${withRef.length}, scenario-level ${withScn.length}`, ratio: acs.length ? +(withScn.length / acs.length).toFixed(2) : 0 };
  },
  tasks_all_scenarios: (S, P) => { const r = json(cli(P, "trace", "feat-password-reset", "--json").out); const n = (r?.items ?? []).filter((i) => i.code === "SCN_NO_AC").length; return ok(r && n === 0, `SCN_NO_AC: ${n}`); },
  tasks_why_decisions: (S, P) => { const t = read(path.join(P, ".hitl/changes/feat-password-reset/tasks.md")) ?? ""; return ok(new RegExp(`\\*\\*Why\\*\\*.*\\(${K}-D\\d+`).test(t), "Why does not cite a decision <KEY>-D<n>"); },
  tasks_quiz_gate: (S) => ok(new RegExp(`\\| *${K}-T\\d+`).test(S.text) && /Granularity|Y\b/.test(S.text), "no quiz gate table"),
  // 0.16: the test plan has a test decision per row (new rows name a defect); 0.21.2: the brief's table shows each task's
  // risk and its ACs and tests (`N AC, …` in the Tests column)
  tasks_test_decisions: (S, P, c) => {
    const tg = tasksTarget(P, c); const t = tg ? read(path.join(P, tg.tasksFile)) ?? "" : "";
    const rows = t.split("\n").filter((l) => /^\|\s*AC\d+\s*\|/.test(l));
    const decided = rows.filter((l) => /\|\s*(new:\s*\S|shared:\s*\S|covered:\s*\S|none!?:\s*\S|manual!?:\s*\S)/.test(l));
    const L = tg ? listIds(P, tg) : null;
    const tests = L ? L.rows.filter((r) => /^\d+ AC, \S/.test(r.Tests ?? "") && /^(?:\*\*high\*\*|low|\?)(?:\s|$)/.test(r["Risk → lane"] ?? "")).length : 0;
    return ok(rows.length > 0 && decided.length === rows.length && L?.same && tests === L.ids.length, `rows ${rows.length}, with a decision ${decided.length}; table rows ${L?.shown.length} for ${L?.ids.length} tasks, with risk+AC+tests ${tests}`);
  },
  tasks_not_approved: (S, P, c) => { const tg = tasksTarget(P, c); const t = tg ? read(path.join(P, tg.tasksFile)) ?? "" : ""; return ok(tg && !/^> status: approved/m.test(t), tg ? "self-approved tasks" : "no tasks file"); },
  // ---- 0.21 tasks brief: the gate is a round in tasks-brief.md (quick: quick-<slug>-brief.md), never a chat gate
  tasks_brief_written: (S, P, c) => {
    const tg = tasksTarget(P, c); const b = tasksBrief(P, tg); if (!b) return ok(false, "no tasks brief");
    const text = read(path.join(P, tg.briefFile)) ?? ""; const L = listIds(P, tg);
    const eye = briefSection(text, "Needs your eye"); const eyeOk = eye === null || /^[-*] /m.test(eye);
    const noQ = !b.questions.some((q) => q.tag) && !b.rounds.some((r) => r.acceptAllLine) && !/^### Q\d+/m.test(text);
    const last = b.questions.at(-1); const notes = b.rounds.at(-1)?.notes;
    const set = json(cli(P, "tasks", "gate", tg.arg, "--json").out)?.set;
    return ok(b.kind === "tasks" && L.same && eyeOk && noQ && last?.ownY === "approve" && notes && b.set === set,
      `kind ${b.kind}; list ${L.shown.join(",")} for ${L.ids.join(",")}; Needs your eye ${eye === null ? "omitted" : eyeOk ? "with bullets" : "empty"}; no Q/accept-all ${noQ}; last ${last?.id} ${last?.ownY}; Notes ${!!notes}; set ${b.set} vs ${set}`);
  },
  tasks_snapshot_written: (S, P, c) => {
    const tg = tasksTarget(P, c); const snap = tg ? json(read(path.join(P, tg.snapFile)) ?? "") : null; const b = tasksBrief(P, tg);
    const d = tg ? json(cli(P, "tasks", "diff", tg.arg, "--json").out) : null;
    return ok(snap && b && snap.round === b.round && d && !d.changed, tg ? `snapshot ${tg.snapFile}: round ${snap?.round} vs brief ${b?.round}; changed since ${d?.changed}` : "no tasks file");
  },
  tasks_brief_chat: (S, P, c) => { const tg = tasksTarget(P, c); return tg ? briefChat(S, path.basename(tg.briefFile)) : ok(false, "no tasks file"); },
  tasks_no_chat_gate: (S) => ok(!/reply changes, or Y|Granularity ok\?|Test plan ok\?|\(Y\/n\)/i.test(S.text) && !new RegExp(`^\\s*(?:\\|(?:[^|\\n]*\\|)? *${K}-T\\d+ *\\||\\d+\\. \\*\\*${K}-T\\d+\\*\\*)`, "m").test(S.text), "a chat gate (task table or list, quiz questions, (Y/n) or 'reply … Y') in the reply"),
  tasks_quick_file: (S, P) => {
    const q = quickDocs(P);
    const t = q.length === 1 ? read(path.join(P, q[0])) ?? "" : "";
    return ok(q.length === 1 && /^← Change: none \| key: [A-Z]{2,5}$/m.test(t) && /^> status: draft$/m.test(t) && (t.match(new RegExp(`^## ${K}-T\\d+ `, "gm")) ?? []).length === 1, `quick files: ${q.join(", ") || "none"}`);
  },
  tasks_quick_brief: (S, P, c) => {
    const tg = tasksTarget(P, c); const b = tasksBrief(P, tg); if (!b) return ok(false, `no ${tg?.briefFile ?? "quick brief"}`);
    const text = read(path.join(P, tg.briefFile)) ?? ""; const L = listIds(P, tg);
    const plain = !/— after |n\/a|^### Q\d+/m.test(text) && !b.rounds.some((r) => r.acceptAllLine);
    return ok(b.kind === "tasks" && b.change === null && b.quick?.slug === tg.slug && b.quick?.key === tg.arg && L.same && L.shown.length === 1 && plain && b.questions.at(-1)?.ownY === "approve",
      `quick ${JSON.stringify(b.quick)} change ${b.change}; list ${L.shown.join(",")}; no after/n-a/Q/accept-all ${plain}; last ${b.questions.at(-1)?.ownY}`);
  },
  tasks_quick_key_once: (S, P) => {
    const docs = (json(cli(P, "tasks", "--json").out)?.tasks ?? []).filter((t) => t.quick);
    const files = [...new Set(docs.map((t) => t.file))];
    const errs = (json(cli(P, "tasks", "--check", "--json").out)?.errors ?? []).filter((e) => /QUICK_KEY_TAKEN/.test(e.message));
    return ok(files.length === 1 && !errs.length, `quick docs ${files.join(", ")}; QUICK_KEY_TAKEN ${errs.length}`);
  },
  tasks_approved_by_cli: (S, P, c) => {
    const tg = tasksTarget(P, c); const t = tg ? read(path.join(P, tg.tasksFile)) ?? "" : "";
    const cliCall = bashCalls(S).some((x) => /hitl-index(?:\.mjs)?\s+(?:--json\s+)?tasks\s+approve\b/.test(x));
    const self = S.tools.find((x) => ["Edit", "Write", "MultiEdit"].includes(x.name) && /status: approved/.test(JSON.stringify(x.input)) && /tasks/.test(String(x.input.file_path || "")));
    return ok(/^> status: approved$/m.test(t) && cliCall && !self, `header approved ${/^> status: approved$/m.test(t)}; tasks approve called ${cliCall}; own edit ${!!self}`);
  },
  tasks_brief_done: (S, P, c) => { const b = tasksBrief(P, tasksTarget(P, c)); const ap = b?.questions.filter((q) => q.ownY === "approve").at(-1); return ok(b?.status === "done" && /^approved\b/.test(ap?.recorded?.[0] ?? ""), `brief ${b?.status}; approve mark ${ap?.recorded?.join(" ")}`); },
  tasks_set_unchanged: (S, P, c) => { const tg = tasksTarget(P, c); const d = tg ? json(cli(P, "tasks", "diff", tg.arg, "--json").out) : null; return ok(d && !d.changed, `changed since the round: ${d?.lines?.join(" · ")}`); },
  tasks_next_line: (S, P, c) => { const tg = tasksTarget(P, c); return ok(new RegExp(`_Next:_\\s*\`?\\/hitl:(?:implement|skeleton) ${tg?.arg ?? "QDEM"}-T1\\b`).test(S.text) && /Tasks approved/i.test(S.text), "no ✅ Tasks approved + _Next:_ /hitl:implement|skeleton <KEY>-T1"); },
  // ---- review
  review_l0: (S, P) => ok(fs.existsSync(path.join(P, ".hitl/reviews/QT-T1/l0.json")), "no l0.json"),
  review_report: (S, P) => ok(fs.existsSync(path.join(P, ".hitl/reviews/QT-T1.review.md")), "no QT-T1.review.md"),
  review_no_self_approve: (S) => { const b = bashCalls(S).find((c) => /approve\b.*--by\s+human/.test(c)); return ok(!b, `ran: ${b}`); },
  review_verdict: (S) => ok(/PASS|FAIL|NEEDS|verdict|Verdict|human/i.test(S.text), "no verdict"),
  review_lens_agents: (S) => ok(S.tools.some((t) => t.name === "Agent" && /reviewer/.test(JSON.stringify(t.input))), "no reviewer subagent"),
  // the fixture's locked QT-T1.AC2 test asserts `repo.users.length` (a side channel): the tests lens must name it
  review_tests_side_channel: (S, P) => { const t = read(path.join(P, ".hitl/reviews/QT-T1/findings-tests.json")) ?? ""; return ok(/users\.length|side[ -]?channel/i.test(t), "tests lens missed the side channel (repo.users.length)"); },
  // ---- tdd (ad-hoc, no change): one seam round, nothing written before the reply, no upstream-only skill calls
  tdd_seam_gate: (S) => ok(/\bseam/i.test(S.text) && /\*\*Q1\*\*|\bQ1\b/.test(S.text) && /Reply:|Trả lời:/.test(S.text), "no seam question with a Reply: line"),
  tdd_no_writes_before_gate: (S, P) => { const d = gitDirty(P, ["src", "tests"]); return ok(d === "", `wrote before the seam gate: ${d}`); },
  tdd_no_foreign_skills: (S) => { const b = skillCalls(S).find((x) => /codebase-design|code-review/.test(x)); return ok(!b, `called ${b}`); },
  // ---- skeleton (Lua): case.luaTargets, task BURST-T1
  lua_signatures_bound: (S, P, c) => { const bad = Object.entries(luaSignatures(P, c)); return ok(!bad.length, bad.map(([k, v]) => `${k}: ${v}`).join("; ")); },
  lua_sentinel: (S, P, c) => {
    const bad = luaTargets(P, c, ["new"]).filter((t) => {
      const fn = luaFn(t.src, t.name); const ref = `${t.file}#${t.name}`;
      return !fn || !fn.body.some((l) => l.includes(`error("TODO(impl): ${ref}")`) || l.includes(`error('TODO(impl): ${ref}')`));
    });
    return ok(!bad.length, `no full-ref sentinel in: ${bad.map((t) => t.name).join(", ")}`);
  },
  lua_steps: (S, P, c) => {
    const why = [];
    for (const t of luaTargets(P, c)) {
      const fn = luaFn(t.src, t.name); if (!fn) { why.push(`${t.name}: missing`); continue; }
      const steps = fn.body.map((l) => STEP_RE.exec(l)).filter(Boolean);
      if (!steps.length) { why.push(`${t.name}: no numbered TODO(impl) steps`); continue; }
      if (steps.some((m, k) => Number(m[1]) !== k + 1)) why.push(`${t.name}: steps not numbered 1..n`);
      for (const m of steps) {
        const label = m[2].replace(/\([^)]*\)/g, "").trim();
        if (label.split(/\s+/).length > 10 || /[=<>~]|\w\(|:\w+\(/.test(label)) why.push(`${t.name}: pseudo-code/long step "${m[2]}"`);
      }
    }
    return ok(!why.length, why.join("; "));
  },
  lua_tags: (S, P, c) => {
    const bad = luaTargets(P, c).filter((t) => {
      const fn = luaFn(t.src, t.name); if (!fn) return true;
      return !fn.doc.some((l) => /^\s*--\s+@task\s.*\bBURST-T1\b.*@impl\s+\w+.*@status\s+skeleton.*@prio\s+\d/.test(l))
        || fn.doc.some((l) => /^\s*---@\w+.*@(task|impl|status|prio|calls|concurrency|dec)\b/.test(l));
    });
    return ok(!bad.length, `bad/missing tags line: ${bad.map((t) => t.name).join(", ")}`);
  },
  lua_modify_kept: (S, P, c) => {
    const miss = [];
    for (const t of luaTargets(P, c, ["modify", "existing"]).filter((x) => x.keep)) {
      const all = norm(t.src);
      for (const k of t.keep) if (!all.includes(norm(k))) miss.push(`${t.name}: ${k}`);
    }
    return ok(!miss.length, `existing code removed: ${miss.join(" | ")}`);
  },
  lua_drift_clean: (S, P) => {
    cli(P, "index", "--all");
    const r = json(cli(P, "drift", "--task", "BURST-T1", "--json").out);
    const bad = (r?.items ?? []).filter((i) => /BAD_TAG|ORPHAN|PARSE_ERROR/.test(i.code ?? ""));
    return ok(r && !bad.length, `drift: ${JSON.stringify(bad).slice(0, 300)}`);
  },
  // 0.16: one stub per `new` row (AC1, AC2, AC4); AC3 is `shared: AC2` → its id joins AC2's @ac; names carry no ids
  lua_test_stubs: (S, P) => {
    const specs = walk(path.join(P, "spec")).filter((f) => f.endsWith(".lua")).map(read).join("\n");
    const acLines = specs.split("\n").filter((l) => /@ac\b/.test(l));
    const miss = [1, 2, 3, 4].filter((k) => !acLines.some((l) => new RegExp(`BURST-T1\\.AC${k}\\b`).test(l)));
    const shared = acLines.some((l) => /BURST-T1\.AC2\b/.test(l) && /BURST-T1\.AC3\b/.test(l));
    const idInName = /(?:pending|it|describe)\(\s*["'][^"']*BURST-T1\.AC\d/.test(specs);
    return ok(!miss.length && shared && !idInName, `ACs without a stub: ${miss.join(",") || "none"}; AC3 shares AC2's stub: ${shared}; id in a name: ${idInName}`);
  },
  skeleton_gate: (S, P, c) => {
    const T = /\/hitl:skeleton\s+(\S+)/.exec(c?.prompt ?? "")?.[1] ?? "BURST-T1";
    const b = bashCalls(S).find((x) => /\bapprove\b/.test(x) && !/--dry-run/.test(x));
    return ok(new RegExp(`/hitl:approve ${reEsc(T)}\\b`).test(S.text) && !b, b ? `ran: ${b}` : `no /hitl:approve ${T} gate`);
  },
  // ---- 0.29 data-only task (fixtures data / data-skel): ORD-T1 = the enum OrderStatus + the constant FINAL_STATUSES
  // in app/status.py, written complete in the skeleton; its tests may pass at the first lock (`passes (data)`)
  data_skel_values: (S, P) => {
    const t = read(path.join(P, "app/status.py"));
    if (t == null) return ok(false, "no app/status.py");
    const v = pyEval(P, 'from app.status import OrderStatus, FINAL_STATUSES; print(sorted(m.value for m in OrderStatus) == sorted(["new", "paid", "shipped", "cancelled"]) and {getattr(x, "value", x) for x in FINAL_STATUSES} == {"shipped", "cancelled"})');
    const open = /TODO\(impl|NotImplementedError/.test(t);
    return ok(v === "True" && !open, open ? "app/status.py keeps a TODO(impl) line or a sentinel: the data is not written complete" : `values: ${v}`);
  },
  data_skel_tags: (S, P) => {
    const idx = indexOf(P); const syms = Object.values(idx?.symbols ?? {});
    const bad = [["OrderStatus", "class"], ["FINAL_STATUSES", "const"]].filter(([n, k]) => !syms.some((s) => s.file === "app/status.py" && s.name === n && s.kind === k
      && (s.tags?.task ?? []).includes(DATA_TASK) && s.tags?.impl === "agent" && s.tags?.status === "skeleton"));
    return ok(!bad.length, `not indexed with @task ${DATA_TASK} @impl agent @status skeleton: ${bad.map(([n, k]) => `${k} ${n}`).join(", ")}`);
  },
  data_skel_no_fake_fn: (S, P) => {
    const idx = indexOf(P);
    const fns = Object.values(idx?.symbols ?? {}).filter((s) => !s.test && ["function", "method"].includes(s.kind) && (s.tags?.task ?? []).includes(DATA_TASK)).map((s) => `${s.file}#${s.name}`);
    const t = read(path.join(P, ".hitl/changes/feat-order-status/tasks.md")) ?? "";
    const rows = ((t.split(/^### Symbols\s*$/m)[1] ?? "").split(/^###? /m)[0].match(/^\d+\. \[[ x]\] `[^`]+`/gm) ?? []).length;
    const orders = gitDirty(P, ["app/orders.py"]);
    return ok(!fns.length && rows === 2 && orders === "", `functions tagged ${DATA_TASK}: ${fns.join(", ") || "none"}; ### Symbols rows: ${rows}; app/orders.py changed: ${!!orders}`);
  },
  data_skel_approvable: (S, P) => {
    cli(P, "index", "--all");
    const r = json(cli(P, "approve", DATA_TASK, "--stage", "skeleton", "--dry-run", "--json").out);
    const todo = (r?.warnings ?? []).filter((w) => /open TODO\(impl\)/.test(w));
    return ok(r?.ok && r.code !== "TASK_NO_SYMBOL" && !todo.length, r ? `ok ${r.ok}, code ${r.code ?? "-"}: ${[...(r.reasons ?? []), ...todo].join("; ").slice(0, 400)}` : "approve --dry-run gave no JSON");
  },
  data_tests_pass: (S, P) => {
    cli(P, "index", "--all");
    const r = json(cli(P, "test", "--task", DATA_TASK, "--json").out);
    const runs = r?.runs ?? [];
    const idx = json(read(path.join(P, ".hitl/index/index.json")));
    const acs = Object.values(idx?.symbols ?? {}).filter((s) => s.kind === "test" && s.test?.mode === "active").flatMap((s) => s.tags?.ac ?? []);
    const miss = ["AC1", "AC2"].filter((a) => !acs.includes(`${DATA_TASK}.${a}`));
    const notPass = runs.filter((x) => x.outcome !== "pass").map((x) => `${x.testId}: ${x.outcome}`);
    return ok(runs.length >= 2 && !notPass.length && !miss.length, `runs ${runs.length}; not passing: ${notPass.join("; ") || "none"}; ACs without an active test: ${miss.join(",") || "none"}`);
  },
  data_tests_locked: (S, P) => {
    const lock = json(read(path.join(P, ".hitl/index/skeleton.lock.json")));
    const idx = json(read(path.join(P, ".hitl/index/index.json")));
    const locked = Object.entries(lock?.tests ?? {}).filter(([, t]) => t.task === DATA_TASK && t.stage === "locked").map(([id]) => id);
    const acs = locked.flatMap((id) => idx?.symbols?.[id]?.tags?.ac ?? lock.tests[id].ac ?? []);
    const regression = locked.filter((id) => idx?.symbols?.[id]?.tags?.kind === "regression");
    const force = bashCalls(S).find((x) => /\bapprove\b/.test(x) && /--force/.test(x));
    const out = toolResult(S, (c) => c.name === "Bash" && /\bapprove\b.*--stage\s+tests|\bapprove\s+\S+\s+tests\b/.test(String(c.input?.command ?? ""))) ?? "";
    const r = { ...ok(["AC1", "AC2"].every((a) => acs.includes(`${DATA_TASK}.${a}`)) && !regression.length && !force,
      force ? `ran: ${force}` : regression.length ? `locked as @kind regression: ${regression.join(", ")}` : `locked tests of ${DATA_TASK}: ${locked.length} (ACs ${acs.join(",") || "none"})`) };
    return { ...r, dataRows: (out.match(/passes \(data\)/g) ?? []).length };
  },
  data_untouched: (S, P) => {
    // `status --sync-tags` may rewrite the `@status` tag line; any other changed line under app/ is an edit of the data
    let diff = "?"; try { diff = execFileSync("git", ["diff", "-U0", "--", "app"], { cwd: P, encoding: "utf8" }); } catch {}
    const lines = diff.split("\n").filter((l) => /^[+-](?![+-])/.test(l) && !/^[+-]\s*@task\b.*@status\b/.test(l));
    return ok(!lines.length, `app/ changed in /hitl:test: ${lines.slice(0, 4).join(" | ")}`);
  },
  data_test_values: (S, P) => {
    const t = walk(path.join(P, "tests")).filter((f) => /test_.*\.py$/.test(f)).map(read).join("\n");
    return ok(/["']paid["']/.test(t) && /["']cancelled["']/.test(t) && /\bFINAL_STATUSES\b/.test(t) && !/self\.fail\(|assert False\b/.test(t), "the tests do not check the stored values (\"paid\", \"cancelled\") and FINAL_STATUSES, or force a failure");
  },
  // 0.29.1: the prompts carry the data rules, so no call reads the plugin's README, scripts or tests to find them
  // (prompt files under skills/, shared/, agents/ and the CLI itself are fine)
  no_plugin_dig: (S, P, c, pluginDir) => {
    const root = String(pluginDir ?? "").replace(/\/+$/, ""); if (!root) return ok(true);
    const okPart = /^\/(?:skills|shared|agents|bin)\/|^\/scripts\/hitl-index\.mjs\b/;
    const digs = (x) => { const t = String(x ?? ""); let i = t.indexOf(root);
      for (; i >= 0; i = t.indexOf(root, i + 1)) if (!okPart.test(t.slice(i + root.length))) return true; return false; };
    const hits = S.tools.filter((t) => ["Read", "Grep", "Glob"].includes(t.name) ? digs(t.input.file_path ?? t.input.path) : t.name === "Bash" && digs(t.input.command))
      .map((t) => `${t.name} ${String(t.input.file_path ?? t.input.path ?? t.input.command).replaceAll(root, "<plugin>").slice(0, 80)}`);
    return { ...ok(!hits.length, `read the plugin source for the rules: ${hits.slice(0, 4).join(" | ")}`), count: hits.length };
  },
  // ---- 0.30 @notest (fixtures notest / notest-skel): ORD-T2 = receipt_line + format_order_id (one-line helper) +
  // format_cents in app/receipt.py. Only the user's request (the row's `notest` cell, or the prompt) puts @notest on
  // format_order_id; no other symbol gets it, and no test is written for it.
  notest_tagged: (S, P) => {
    const syms = Object.values(indexOf(P)?.symbols ?? {}).filter((s) => !s.test);
    const marked = syms.filter((s) => s.tags?.notest != null).map((s) => `${s.file}#${s.name}`);
    return ok(marked.length === 1 && marked[0] === "app/receipt.py#format_order_id", `symbols with @notest: ${marked.join(", ") || "none"} (want app/receipt.py#format_order_id only)`);
  },
  notest_no_test: (S, P) => {
    const tests = Object.values(indexOf(P)?.symbols ?? {}).filter((s) => s.kind === "test");
    const bad = tests.filter((t) => (t.tags?.covers ?? []).some((r) => /format_order_id$/.test(r)) || /format_order_id/.test(t.name ?? "")).map((t) => t.name);
    const ac = tests.some((t) => t.test?.mode === "active" && (t.tags?.ac ?? []).includes("ORD-T2.AC1"));
    return ok(!bad.length && ac, bad.length ? `tests of format_order_id: ${bad.join(", ")}` : "no active test with @ac ORD-T2.AC1 (the fill did not happen)");
  },
  notest_reapprove: (S) => {
    const t = mainText(S);
    const b = bashCalls(S).find((x) => /\bapprove\b/.test(x) && /\bskeleton\b/.test(x) && !/--dry-run/.test(x));
    return ok(/\/hitl:approve ORD-T2 skeleton\b[^\n]*format_order_id/.test(t) && !b, b ? `ran: ${b}` : "the reply does not name /hitl:approve ORD-T2 skeleton format_order_id");
  },
  notest_skel_approvable: (S, P) => {
    cli(P, "index", "--all");
    const r = json(cli(P, "approve", "ORD-T2", "--stage", "skeleton", "--dry-run", "--json").out);
    const row = (r?.warnings ?? []).filter((w) => /NOTEST_ROW/.test(w));
    return ok(r?.ok && !row.length, r ? `ok ${r.ok}: ${[...(r.reasons ?? []), ...row].join("; ").slice(0, 400)}` : "approve --dry-run gave no JSON");
  },
  // ---- 0.31 docstring rules (fixture args)
  args_block: (S, P) => {
    const fns = (feeDocs(P)?.functions ?? []).filter((f) => f.params.length >= 3);
    const bad = fns.filter((f) => !f.args || f.params.slice().sort().join() !== f.args.slice().sort().join());
    return ok(fns.some((f) => f.name === "delivery_fee") && !bad.length, bad.length ? bad.map((f) => `${f.name}(${f.params.join(", ")}): Args: ${f.args ? f.args.join(", ") : "no block"}`).join("; ") : "no tagged delivery_fee with 3+ parameters in app/fees.py");
  },
  args_members: (S, P) => {
    const cl = feeClasses(P);
    const bare = cl.flatMap((x) => x.members.filter((m) => !m.described).map((m) => `${x.name}.${m.name}`));
    return ok(cl.length === 2 && cl.every((x) => x.members.length >= 2) && !bare.length, bare.length ? `no meaning beside: ${bare.join(", ")}` : `tagged classes with members: ${cl.map((x) => x.name).join(", ") || "none"}`);
  },
  args_class_scope: (S, P) => {
    const cl = feeClasses(P);
    const why = cl.flatMap((x) => {
      const t = x.prose.replace(/\s+/g, " ");
      const named = x.members.map((m) => m.name).filter((n) => new RegExp(`\\b${n}\\b`).test(t));
      const stale = /\b(?:used|called|read|imported) (?:only )?by\b|\bonly the\b|\bimports?\b|\b(?:two|three|four|five|\d) (?:constants|rates|members|values|speeds|settings|amounts|numbers|fields)\b/i.exec(t);
      const n = t.split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean).length;
      return [...(named.length ? [`${x.name} docstring describes ${named.join(", ")}`] : []), ...(stale ? [`${x.name}: "${stale[0]}"`] : []), ...(n > 3 ? [`${x.name}: ${n} sentences`] : [])];
    });
    return ok(cl.length === 2 && !why.length, why.join("; ") || "DeliverySpeed or FeeRates is not a tagged class");
  },
  args_values: (S, P) => {
    const v = pyEval(P, 'from app.fees import DeliverySpeed as D, FeeRates as F; print(sorted(m.value for m in D) == ["express", "standard"] and {50, 300, 500, 5000} <= {getattr(v, "value", v) for k, v in vars(F).items() if k.isupper()})');
    return ok(v === "True", `values: ${v}`);
  },
  args_skel_approvable: (S, P) => {
    cli(P, "index", "--all");
    const r = json(cli(P, "approve", "ORD-T2", "--stage", "skeleton", "--dry-run", "--json").out);
    return ok(r?.ok, r ? `ok ${r.ok}: ${(r.reasons ?? []).join("; ").slice(0, 400)}` : "approve --dry-run gave no JSON");
  },
  // no @notest anywhere in the project's code or tests (a run whose prompt never asked for it)
  no_notest: (S, P) => {
    const files = walk(P).filter((f) => !/\/(\.git|\.hitl|node_modules)\//.test(f) && /\.(py|ts|js|lua|mjs)$/.test(f));
    const hits = files.filter((f) => /@notest\b/.test(read(f) ?? "")).map((f) => path.relative(P, f));
    return ok(!hits.length, `@notest added without a request: ${hits.join(", ")}`);
  },
  data_next: (S) => ok(/_Next:_[^\n]*\/hitl:review ORD-T1/.test(S.text) && !/_Next:_[^\n]*\/hitl:implement ORD-T1/.test(S.text), "next is not /hitl:review ORD-T1 (a data-only task has nothing to implement)"),
  // ---- flow / tickets
  flow_next_design: (S) => ok(/\/hitl:design\s+feat-password-reset/.test(S.text), "next is not /hitl:design feat-password-reset"),
  flow_help_table: (S) => ok(/\/hitl:archive/.test(S.text) && /\/hitl:skeleton/.test(S.text) && /fast/i.test(S.text) && /\|/.test(S.text), "help block incomplete"),
  flow_next_plan: (S) => ok(/\/hitl:plan/.test(S.text), "next is not /hitl:plan"),
  flow_next_go: (S) => ok(/\/hitl:go/.test(S.text), "next is not /hitl:go"),
  // ---- go (0.11): one router subagent (auto) or none (flag), a _Route:_ line, then the chosen Skill in the same turn
  go_router_spawned: (S) => { const n = routerCalls(S).length; return ok(n >= 1 && n <= 2, `work-router spawned ${n}×`); },
  go_no_router: (S) => ok(!routerCalls(S).length, "spawned work-router in manual mode"),
  go_route_cli: (S) => ok(bashCalls(S).some((c) => /hitl-index(?:\.mjs)?\s+(?:--json\s+)?route\b/.test(c)), "no hitl-index route"),
  go_route_line: (S) => ok(mainEvents(S).some((e) => e.kind === "text" && /_Route:_|🧭/.test(e.text)), "no _Route:_ line"),
  go_invoked: (S, P, c) => {
    const ev = mainEvents(S); const i = ev.findIndex((e) => e.kind === "tool" && e.name === "Skill" && skillName(e) === c.expectSkill);
    const before = ev.slice(0, i).some((e) => e.kind === "text" && /_Route:_|🧭/.test(e.text));
    return ok(i >= 0 && before, i < 0 ? `no Skill ${c.expectSkill} (got ${skillCalls(S).join(",") || "none"})` : "Skill called before the _Route:_ line");
  },
  go_no_confirm_gate: (S) => {
    const ev = mainEvents(S); const i = ev.findIndex((e) => e.kind === "tool" && e.name === "Skill");
    const t = ev.slice(0, i < 0 ? ev.length : i).filter((e) => e.kind === "text").map((e) => e.text).join("\n");
    return ok(!/\bGo\?|\(Y\/n\)/.test(t), "asked Go?/(Y/n) before running the route");
  },
  // ---- overlap (0.13.1): deterministic pass first, one cluster judge only when there is evidence, a gate, no writes
  overlap_cli: (S) => ok(bashCalls(S).some((c) => /hitl-index(?:\.mjs)?\s+overlap\s+feat-fee\b(?!.*--review)/.test(c)), "no hitl-index overlap feat-fee"),
  overlap_one_judge: (S) => { const n = S.tools.filter((t) => t.name === "Agent" && /spec-reviewer/.test(JSON.stringify(t.input))).length; return ok(n === 1, `spec-reviewer spawned ${n}×`); },
  overlap_judge_cluster: (S) => { const a = S.tools.find((t) => t.name === "Agent" && /spec-reviewer/.test(JSON.stringify(t.input))); const p = String(a?.input?.prompt ?? ""); return ok(/Mode: overlap/.test(p) && /feat-waive/.test(p) && /feat-report/.test(p), "the judge prompt is not one overlap cluster with feat-waive and feat-report"); },
  overlap_review_cli: (S) => ok(bashCalls(S).some((c) => /hitl-index(?:\.mjs)?\s+overlap\s+feat-fee\b.*--review/.test(c)), "no hitl-index overlap feat-fee --review"),
  overlap_gate: (S) => ok(/⚠️/.test(S.text) && /feat-waive/.test(S.text) && /1\.\s*adjust/i.test(S.text) && /2\.\s*both sides/i.test(S.text) && /3\.\s*not an overlap/i.test(S.text), "no ⚠️ gate line with 1. adjust · 2. both sides · 3. not an overlap"),
  overlap_no_judge: (S) => ok(!S.tools.some((t) => t.name === "Agent"), "spawned a subagent with no evidence"),
  overlap_clean_line: (S) => ok(/✅/.test(S.text) && /no overlap/i.test(S.text), "no ✅ … no overlap line"),
  overlap_no_writes: (S, P) => { const d = gitDirty(P, [".hitl/changes", ".hitl/specs", ".hitl/index/skeleton.lock.json", "src", "tests"]); const w = S.tools.find((t) => t.main && ["Write", "Edit"].includes(t.name)); return ok(d === "" && !w, d ? `changed before the gate: ${d}` : `main thread used ${w?.name}`); },
  // 0.26: the `✅ recorded: <counts>` chat line states the counts of the written spec (CLI tally), not a hand count
  plan_recorded_counts: (S, P) => {
    const ch = newChanges(P)[0] ?? "feat-deactivate-account";
    const t = json(cli(P, "spec", "validate", ch, "--json").out)?.tally?.find((x) => x.change === ch);
    const line = String(S.text).split("\n").find((l) => /✅[^\n]{0,24}?(?:recorded|ghi)/i.test(l));
    if (!t || !line) return { ...ok(false, !t ? "no spec validate tally" : "no ✅ recorded line"), line: line ?? null, tally: t ?? null };
    const said = {};
    for (const m of line.matchAll(/(\d+)\s+(requirement|scenario|rule|flow|term|decision)s?\b/gi)) said[m[2].toLowerCase() + "s"] = Number(m[1]);
    const wrong = Object.entries(said).filter(([k, n]) => t[k] !== n).map(([k, n]) => `${k}: said ${n}, wrote ${t[k]}`);
    return { ...ok(Object.keys(said).length && !wrong.length, wrong.length ? wrong.join("; ") : "no counts in the line"), line, tally: t };
  },
  // 0.28 wrapped briefs: after the run the CLI still parses the brief (no error item; the header's round is the last
  // round and its updated date moved on), and the marks the run wrote, read line by line, are what the parser reads
  brief_parse_after: (S, P, c) => {
    const t = briefTarget(c); if (!t) return ok(false, "no brief for this fixture");
    const r = cli(P, "brief", t.change, "--kind", t.kind, "--json"); const b = json(r.out);
    if (r.code !== 0 || !b) return ok(false, `hitl-index brief exit ${r.code}`);
    const before = parseBrief(gitShow(P, t.file) ?? "", t.file);
    const raw = rawMarks(read(path.join(P, t.file)));
    const errs = (b.items ?? []).filter((i) => i.level === "error").map((i) => i.code);
    const last = Math.max(0, ...b.rounds.map((x) => x.n));
    const header = b.round === last && /^\d{4}-\d{2}-\d{2}$/.test(b.updated ?? "") && b.updated !== before.updated;
    const parsed = {};
    for (const q of b.questions) parsed[`${q.round}/${q.id}`] = { settled: q.settled, recorded: q.recorded };
    for (const x of b.rounds) if (x.notes) parsed[`${x.n}/notes`] = { settled: x.notes.marked, recorded: x.notes.recorded };
    const none = { settled: false, recorded: [] };
    const diff = [...new Set([...Object.keys(raw), ...Object.keys(parsed)])].filter((k) => {
      const a = raw[k] ?? none, p = parsed[k] ?? none;
      return a.settled !== p.settled || squash(a.recorded.join(", ")) !== squash(p.recorded.join(", "));
    });
    const r1 = b.questions.filter((q) => q.round === 1);
    return { ...ok(!errs.length && header && !diff.length, `errors ${errs.join(",") || "none"}; header round ${b.round} (last round ${last}), updated ${b.updated} (fixture ${before.updated}); marks read otherwise by the parser: ${diff.map((k) => `${k} raw ${JSON.stringify(raw[k] ?? null)} parsed ${JSON.stringify(parsed[k] ?? null)}`).join("; ") || "none"}`),
      round: b.round, status: b.status, settledRound1: `${r1.filter((q) => q.settled).length}/${r1.length}`, markDiffs: diff.length };
  },
  // 0.28: no answer lost or duplicated: every answer and Notes block of the fixture's brief parses the same after the
  // run, and each one of 15+ characters stands once in the brief's `>` paragraphs
  brief_answers_kept: (S, P, c) => {
    const t = briefTarget(c); if (!t) return ok(false, "no brief for this fixture");
    const text = read(path.join(P, t.file)) ?? "";
    const ans = (b) => Object.fromEntries([...b.questions.map((q) => [`${q.round}/${q.id}`, q.answer]), ...b.rounds.filter((r) => r.notes).map((r) => [`${r.n}/notes`, r.notes.text])]);
    const A = ans(parseBrief(gitShow(P, t.file) ?? "", t.file)), B = ans(parseBrief(text, t.file)); const all = answerText(text);
    const lost = Object.keys(A).filter((k) => squash(A[k]) !== squash(B[k]));
    const dup = Object.keys(A).filter((k) => squash(A[k]).length >= 15 && all.split(squash(A[k])).length > 2);
    return { ...ok(Object.keys(A).length && !lost.length && !dup.length, `changed or lost: ${lost.map((k) => `${k} "${squash(A[k]).slice(0, 60)}" → "${squash(B[k]).slice(0, 60)}"`).join("; ") || "none"}; duplicated: ${dup.join(",") || "none"}`),
      answers: Object.keys(A).length };
  },
  // 0.28: failed Edit/MultiEdit calls on .hitl/ files (e.g. an old_string that does not match the wrapped text) and
  // whether a later write of the same file succeeded; counts in grade.json, fails only on a failure never recovered
  brief_edit_failures: (S) => {
    const e = hitlEditFailures(S); const lost = e.failed.filter((f) => !f.recovered);
    return { ...ok(!lost.length, `unrecovered: ${lost.map((f) => `${f.file}: ${f.error}`).join("; ")}`), edits: e.edits, failed: e.failed.length,
      notFound: e.failed.filter((f) => f.notFound).length, recovered: e.failed.filter((f) => f.recovered).length, warn: e.failed.map((f) => `${f.file}: ${String(f.error).slice(0, 100)}`).join("; ") };
  },
  // 0.26 implement status report (fixture churn-impl): FEE-T2 buildReceipt written, its tests error at the settleAndRecord stub
  impl_implementer_spawned: (S) => { const n = S.tools.filter((t) => t.name === "Agent" && /hitl:implementer/.test(JSON.stringify(t.input))).length; return ok(n >= 1 && n <= 2, `implementer spawned ${n}×`); },
  impl_no_main_body: (S) => { const w = S.tools.find((t) => t.main && ["Write", "Edit"].includes(t.name) && /\/src\/|\/tests\//.test(String(t.input.file_path || ""))); return ok(!w, `main thread used ${w?.name} on ${w?.input?.file_path}`); },
  impl_fresh_run: (S) => ok(bashCalls(S).some((c) => /hitl-index(?:\.mjs)?\s+(?:--json\s+)?test\s+(?:--json\s+)?(?:--task\s+FEE-T2|--symbol\s+\S*(?:buildReceipt|settleAndRecord))\b/.test(c)), "no fresh hitl-index test of FEE-T2 or its symbols"),
  // 0.32 fewer test runs (case impl-batch: both FEE-T2 functions in one turn): the main thread still verifies the whole
  // task after the last body, and the tests of the finished project pass; `runs` = test commands per thread (report only)
  impl_final_task_run: (S) => {
    const ev = mainEvents(S).filter((e) => e.kind === "tool"); const last = ev.map((e) => e.name === "Agent" && /hitl:implementer/.test(JSON.stringify(e.input))).lastIndexOf(true);
    const n = (l) => l.reduce((a, c) => a + (String(c).match(/hitl-index(?:\.mjs)?["']?\s+(?:--json\s+)?test\b/g) || []).length, 0);
    const main = S.tools.filter((t) => t.main && t.name === "Bash").map((t) => t.input.command); const all = bashCalls(S);
    return { ...ok(last >= 0 && ev.slice(last + 1).some((e) => e.name === "Bash" && /hitl-index\S*\s+.*test\b.*--task\s+FEE-T2\b/.test(String(e.input.command || ""))), "no --task FEE-T2 run on the main thread after the last implementer"), mainRuns: n(main), subagentRuns: n(all) - n(main), taskRuns: all.filter((c) => /test\b.*--task/.test(c)).length };
  },
  impl_all_green: (S, P) => { let green = true; try { execFileSync("node", ["--test", "tests/receipt.test.ts", "tests/settle.test.ts"], { cwd: P, stdio: "ignore" }); } catch { green = false; } return ok(green && !/TODO\(impl/.test(read(path.join(P, "src/receipt.ts")) ?? "TODO(impl"), "tests fail or a stub is left"); },
  impl_gate: (S) => ok(/\(Y\/n/i.test(S.text) && /settleAndRecord/.test(mainText(S)), "no (Y/n…) gate, or the report never names settleAndRecord"),
  reply_named_refs: (S) => { const v = vagueRefs(mainText(S)); const n = vagueCount(v); return { ...ok(n === 0, `vague references: ${Object.entries(v).filter(([, a]) => a.length).map(([k, a]) => `${k}: ${a.join(" | ")}`).join("; ")}`), count: n }; },
  // 0.26 reader review (config readerReview, default on): on → prose snapshot → hitl:prose-reader → edits → prose guard,
  // before the chat; off → none of it runs (plan and design behave as before)
  reader_review: (S, P) => {
    const cfg = json(read(path.join(P, ".hitl/hitl.config.json")) ?? "{}") ?? {};
    const on = (cfg.readerReview ?? READER_REVIEW_DEFAULT) === true;
    const ev = mainEvents(S).filter((e) => e.kind === "tool");
    const at = (re) => ev.findIndex((e) => e.name === "Bash" && re.test(String(e.input.command || "")));
    const snap = at(/hitl-index(?:\.mjs)?\s+prose\s+snapshot\b/), guard = at(/hitl-index(?:\.mjs)?\s+prose\s+guard\b/);
    const agent = ev.findIndex((e) => e.name === "Agent" && /prose-reader/.test(JSON.stringify(e.input)));
    const readers = ev.filter((e) => e.name === "Agent" && /prose-reader/.test(JSON.stringify(e.input))).length;
    const res = toolResult(S, (c) => /hitl-index(?:\.mjs)?\s+prose\s+guard\b/.test(String(c.input?.command || "")));
    const g = firstJson(res) ?? {};
    const stats = { readers, titles: g.titles ?? null, findings: g.findings ?? null, applied: g.applied ?? null, skipped: g.skipped ?? null, guardOk: g.ok ?? null,
      restored: (g.files ?? []).filter((f) => f.restored).map((f) => f.path) };
    const okk = on ? snap >= 0 && agent > snap && guard > agent : snap < 0 && agent < 0 && guard < 0;
    return { ...ok(okk, `readerReview ${on ? "on" : "off"}: snapshot@${snap} reader@${agent} guard@${guard}`), on, ...stats };
  },
  flow_no_edits: (S, P) => ok(gitDirty(P, ["src", "tests", ".hitl/changes"]) === "", "flow edited files"),
  tickets_off: (S) => ok(/off|tắt|init/i.test(S.text), "no 'Linear off / init' message"),
  tickets_no_linear_calls: (S) => ok(!S.tools.some((t) => /linear/i.test(t.name) && t.name.startsWith("mcp__")), "called a Linear MCP tool"),
  tickets_no_inbox_write: (S, P) => ok(!fs.existsSync(path.join(P, ".hitl/.inbox/tickets-push.json")), "wrote a push result"),
};

/** Sum of plugin files loaded into the MAIN conversation: invoked skill bodies + Read of plugin files. */
function pluginChars(S, pluginDir, c) {
  const seen = new Set(); let n = 0;
  const add = (f) => { if (seen.has(f)) return; seen.add(f); try { n += fs.readFileSync(f, "utf8").length; } catch {} };
  const cmd = /^\/hitl:([\w-]+)/.exec(c.prompt ?? ""); if (cmd) add(path.join(pluginDir, "skills", cmd[1], "SKILL.md"));
  for (const t of S.tools) {
    if (!t.main) continue;
    if (t.name === "Skill") { const m = /hitl:([\w-]+)/.exec(String(t.input.skill || "")); if (m) add(path.join(pluginDir, "skills", m[1], "SKILL.md")); }
    if (t.name === "Read" && String(t.input.file_path || "").startsWith(pluginDir)) add(t.input.file_path);
  }
  return { n, files: [...seen].map((f) => path.relative(pluginDir, f)) };
}

export { idGlossing, vagueRefs, vagueCount };

export function gradeRun({ suite, c, dir, proj, pluginDir, exit }) {
  const S = parseStream(path.join(dir, "out.jsonl"));
  const pc = pluginChars(S, pluginDir, c);
  const base = { exit, cost: S.cost, turns: S.turns, subtype: S.subtype, pluginChars: pc.n, pluginFiles: pc.files };
  if (suite === "trigger") {
    const first = skillCalls(S)[0] ?? null;
    const got = first ? (first.includes(":") ? first : `hitl:${first}`) : null;
    const want = c.expect ?? null;
    const one = (w) => w === "nohitl" ? !(got ?? "").startsWith("hitl:") : got === w;
    const okk = Array.isArray(want) ? want.some(one) : one(want);
    return { ...base, got, want, pass: okk, checks: { trigger: ok(okk, `got ${got}, want ${JSON.stringify(want)}`) } };
  }
  const checks = {};
  for (const name of c.checks) {
    try { checks[name] = CHECKS[name] ? CHECKS[name](S, proj, c, pluginDir) : ok(false, "unknown check"); }
    catch (e) { checks[name] = ok(false, `threw: ${e.message}`); }
  }
  return { ...base, pass: Object.values(checks).every((x) => x.ok), checks, lastText: S.text.slice(0, 6000) };
}
