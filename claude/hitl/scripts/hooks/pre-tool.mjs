// PreToolUse hook (design §D.3). Rules in order; first deny wins; otherwise exit 0 silently.
import fs from "node:fs";
import path from "node:path";
import {
  run, role, toolPath, findRootSync, relPath, silent, deny, allow, api, readSession, updateSession, shortName, tagsKey, CONFIG_REL, OVERRIDE_TTL_MS,
  approveBinding, optionalLib,
} from "./common.mjs";
import { HITL_PREFIX, HITL_RE } from "../lib/paths.mjs";
import { logicalLines } from "../lib/mdlines.mjs";

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const READ_TOOLS = new Set(["Read", "Grep", "Glob"]);
// Matches `hitl-index [global flags…] approve` after shell-quote removal (see unquote), e.g. `hitl-index --json approve`.
const APPROVE_RE = /hitl-index(?:\.mjs)?(?:\s+-\S+(?:\s+(?!approve\b)[^\s;&|-]\S*)?)*\s+approve\b/;
// Indirect invocation (`$h approve`, `${X} approve`, `eval …approve`) cannot be judged; refuse it when hitl is involved.
const INDIRECT_APPROVE_RE = /(?:\$\{?\w+\}?|\beval\b|\bxargs\b|\bsh\s+-c\b|\bbash\s+-c\b)[^;&|]*\bapprove\b/;
const unquote = (c) => c.replace(/\\(.)/g, "$1").replace(/["']/g, "");
const CHAIN_RE = /[;&|`<>\n\r]|\$\(/;
const TOKEN_TTL_MS = 10 * 60 * 1000;

function safeBash(cmd, re) { return typeof cmd === "string" && re.test(cmd) && !CHAIN_RE.test(cmd); }
const TEST_AUTHOR_BASH = /^\s*(?:hitl-index|node\s+["']?\S*hitl-index\.mjs["']?)\s+(?:test|context|status)\b/;
const REVIEWER_BASH = /^\s*(?:(?:hitl-index|node\s+["']?\S*hitl-index\.mjs["']?)\s+(?:context|status|drift|test|tests\s+audit)\b|git\s+(?:-C\s+\S+\s+)?(?:--no-pager\s+)?(?:diff|log|show|blame)\b)/;

// spec agents (design v3 §4.5): read-only CLI subcommands, one scratch output file each
const HI = String.raw`^\s*(?:hitl-index|node\s+["']?\S*hitl-index\.mjs["']?)\s+`;
// 0.20: the scout also reads git history (an archive branch as the source of facts): read-only git subcommands only;
// no `-c`/`--exec-path`/`--git-dir` globals, `branch` only with --list
const GIT_READ = String.raw`git\s+(?:-C\s+\S+\s+)?(?:--no-pager\s+)?(?:show|log|diff|ls-tree|rev-parse|cat-file\s+-p|branch\s+(?:--list|-l))(?:\s|$)`;
const SPEC_SCOUT_BASH = new RegExp(String.raw`(?:` + HI + String.raw`(?:spec\s+(?:list|show)|change|context)\b|^\s*` + GIT_READ + ")");
// options that make those write (diff/log/show --output, branch edits) or run an external diff program
const GIT_WRITE_OPTS = /(?:^|\s)--(?:output|ext-diff)\b/;
const GIT_BRANCH_EDIT = /^\s*git\s+(?:-C\s+\S+\s+)?(?:--no-pager\s+)?branch\s.*(?:\s-[a-zA-Z]*[dDmMcCfu]|\s--(?:delete|move|copy|force|set-upstream|unset-upstream|edit-description|track|create-reflog))/;
const gitWrites = (cmd) => /^\s*git\s/.test(cmd) && (GIT_WRITE_OPTS.test(cmd) || GIT_BRANCH_EDIT.test(cmd));
const SPEC_REVIEWER_BASH = new RegExp(HI + String.raw`(?:spec\s+(?:validate|show|list)|change|overlap)\b`);
const SPEC_AGENT = {
  "spec-scout": { file: ".scout.json", bash: SPEC_SCOUT_BASH, allowed: "hitl-index spec list|show, change, context, git show|log|diff|ls-tree|rev-parse|cat-file -p|branch --list" },
  "spec-reviewer": { file: ".spec-review.json", bash: SPEC_REVIEWER_BASH, allowed: "hitl-index spec validate|show|list, change, overlap (no --review)" },
};
// 0.13.1 /hitl:overlap: the spec-reviewer's overlap mode writes its verdict to the inbox; only the skill's CLI call
// `overlap --review` reads (and removes) it
const OVERLAP_REVIEW_REL = ".inbox/overlap-review.json";
const OVERLAP_REVIEW_READS = /(?:^|\s)--review\b/;

// work-router (0.11, /hitl:go): read-only CLI (no `status --sync-tags`, no `context --out`), one scratch file
const WORK_ROUTER_BASH = new RegExp(HI + String.raw`(?:change|status|context|spec\s+(?:list|show))\b`);
const WORK_ROUTER_WRITES = /(?:^|\s)--(?:sync-tags|out)\b/;

const CUSTOM = HITL_PREFIX; // ".hitl/"
// 0.26 prose-reader: its output, and the only files it may read
const PROSE_REVIEW_REL = ".inbox/prose-review.json";
const PROSE_REVIEW_RE = new RegExp(`^${HITL_RE}\\.inbox/prose-review(?:-\\d+)?\\.json$`); // one file per reader chunk
const PROSE_READ_RE = new RegExp(`^${HITL_RE}(?:specs/GLOSSARY\\.md|changes/[^/]+/(?:plan-brief|design-brief|proposal|design|glossary)\\.md)$`);
// 0.21: a tasks file (a change's tasks.md or a quick file); its header `> status: approved` is set only by the CLI
const TASKS_DOC_RE = new RegExp(`^${HITL_RE}(?:changes/[^/]+/tasks\\.md|tasks/[^/]+\\.md)$`);
const headerApproved = (text) => /^> status: approved\b/m.test(String(text ?? "").split(/^## /m)[0]);
/** 0.21.1: task id → {level, reasons} of each `## <id> …` meta line (`- prio: … | risk: high (security, data) | …`). */
function risksOf(text) {
  const out = new Map(); let cur = null;
  // 0.27: logical lines (a meta line a formatter wrapped is read whole); same options as tasksmd TASKS_LINES
  for (const { text: l } of logicalLines(String(text ?? "").replace(/<!--[\s\S]*?-->/g, ""), { list: true, split: [/\*\*(?:Why|Temp|Removes|Dropped)\*\*:/] })) {
    const hm = /^## ([A-Z]{2,5}-T\d+|T-\d+) /.exec(l);
    if (hm) { cur = hm[1]; continue; }
    if (/^## /.test(l)) { cur = null; continue; }
    const m = cur && !out.has(cur) ? /^- prio: [^|]*\|\s*risk:\s*(high|low)\b\s*(?:\(([^)]*)\))?/.exec(l) : null;
    if (m) out.set(cur, { level: m[1], reasons: (m[2] || "").split(",").map((x) => x.trim()).filter(Boolean) });
  }
  return out;
}
/** First risk the edit lowers (high → low, or a reason removed), as text, or null. Raising is fine. */
function riskLowered(old, next) {
  const a = risksOf(old), b = risksOf(next);
  for (const [T, x] of a) {
    const y = b.get(T);
    if (!y || x.level !== "high") continue;
    const gone = x.reasons.filter((r) => !y.reasons.includes(r));
    if (y.level === "low" || gone.length) return `${T} risk high${x.reasons.length ? ` (${x.reasons.join(", ")})` : ""} → ${y.level}${y.reasons.length ? ` (${y.reasons.join(", ")})` : ""}`;
  }
  return null;
}
const TASKS_RISK_REASON = "only the human lowers a task's risk or removes a risk reason (in the editor); Claude may raise it. Keep the risk, or ask the human in the tasks brief (Needs your eye)";
const TASKS_APPROVE_REASON = "TASKS_NOT_APPROVED: only `hitl-index tasks approve <change-id|QKEY>` sets `> status: approved`, after the human's own Y under \"Approve?\" in the tasks brief; keep the header draft and run /hitl:tasks <change-id|QKEY>";
const REVIEW_MD_RE = new RegExp(`^${HITL_RE}reviews/[^/]+\\.review\\.md$`);
const FEATURE_SUMMARY_RE = new RegExp(`^${HITL_RE}reviews/feature-[^/]+\\.(?:md|security\\.json)$`);
const MAPPER_DOC_RE = new RegExp(`^${HITL_RE}docs/[^/]+\\.md$`);
// design v3 §5.3: living specs are written only by `hitl-index spec merge|archive`; an archived change is frozen except its
// tasks.md (checkbox sync by `status --sync-tags`); `.base.json` hashes are written only by `spec validate|archive`.
const ARCHIVE_TASKS_RE = new RegExp(`^${HITL_RE}archive/[^/]+/tasks\\.md$`);
const BASE_JSON_RE = new RegExp(`^${HITL_RE}(?:.+/)?\\.base\\.json$`);
// 0.9: a change's notes inbox is written only by hitl-index (note add|apply, /hitl:approve --ack|reopen|dismiss|defer)
const NOTES_RE = new RegExp(`^${HITL_RE}changes/[^/]+/notes\\.md$`);
function isGenerated(rel) {
  return rel.startsWith(CUSTOM + "index/") ||
    rel === CUSTOM + "docs/CODEBASE-MAP.md" ||
    (rel.startsWith(CUSTOM) && /^(?:linear|jira|github)\.map\.json$/.test(rel.slice(CUSTOM.length))) ||
    rel.startsWith(CUSTOM + "specs/") ||
    (rel.startsWith(CUSTOM + "archive/") && !ARCHIVE_TASKS_RE.test(rel)) ||
    BASE_JSON_RE.test(rel) || NOTES_RE.test(rel) ||
    REVIEW_MD_RE.test(rel) || FEATURE_SUMMARY_RE.test(rel);
}
const generatedReason = (rel) => (rel.startsWith(CUSTOM + "specs/") ? "Living specs are written only by hitl-index spec merge|archive; edit the change's delta (.hitl/changes/<id>/specs/…) instead"
  : rel.startsWith(CUSTOM + "archive/") ? "Archived changes are frozen; amend the spec through a new change (see /hitl:plan … amend)"
  : BASE_JSON_RE.test(rel) ? ".base.json is written only by hitl-index spec validate|archive --accept-base"
  : NOTES_RE.test(rel) ? "Notes are written only by hitl-index note add|apply and /hitl:approve <change> dismiss|defer|reopen (or <T> --ack N-k)"
  : "Generated by hitl-index; use the CLI (see /hitl:sync)");
// ---------------------------------------------------------------- Bash writes to protected files (backstop)
// Best effort, deny only when sure: in a hitl project, a shell segment that names a protected hitl path (isGenerated:
// index/ incl. the lock and sessions, living specs, archive, .base.json, notes.md, generated reviews, map files) AND
// writes it. Read-only use (cat, grep, jq, head, git diff|log|show) and hitl-index / node …hitl-index.mjs runs pass; a
// redirect into a protected path is a shell write even after hitl-index. Heredoc bodies are data unless fed to a shell
// or an interpreter. Indirect forms (variables, cd + relative names, xargs, find -delete, scripts on disk) are not judged.
const HITL_PATH_RE = /[^\s'"`<>|;&()=]*\.hitl(?:\/[^\s'"`<>|;&()]*)?/g;
/** Project-relative `.hitl/…` part of a path token, or null. */
const hitlRel = (tok) => { const i = tok.indexOf(".hitl"); if (i < 0) return null; const r = tok.slice(i).replace(/\/+$/, ""); return r === ".hitl" || r.startsWith(".hitl/") ? r : null; };
/** A protected file, or a directory whose contents are protected (`.hitl/index`, `.hitl/specs`, an archived change). */
const protectedRel = (rel) => !!rel && (isGenerated(rel) || (rel !== ".hitl" && isGenerated(rel + "/_")));
const protTok = (tok) => { const r = hitlRel(String(tok || "").replace(/^\w+=/, "")); return protectedRel(r) ? r : null; };
const HEREDOC_RE = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/;
/** Lines of a command split into shell text and heredoc bodies: {shell, docs:[{line, body}]} (line = the opening line). */
function splitHeredocs(cmd) {
  const lines = cmd.split(/\r?\n/), shell = [], docs = [];
  for (let i = 0; i < lines.length; i++) {
    shell.push(lines[i]);
    const m = HEREDOC_RE.exec(lines[i]);
    if (!m) continue;
    const body = [];
    for (i++; i < lines.length && lines[i].replace(/^\t+/, "") !== m[2]; i++) body.push(lines[i]);
    docs.push({ line: lines[shell.length - 1], body: body.join("\n") });
  }
  return { shell: shell.join("\n"), docs };
}
/** Split shell text on unquoted ; && || | & and newlines (keeps `2>&1`, `&>`, `>|` inside a segment). */
function shellSegments(cmd) {
  const out = []; let cur = "", q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { cur += c; if (c === q) q = null; else if (c === "\\" && q === '"') cur += cmd[++i] ?? ""; continue; }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === "\\") { cur += c + (cmd[++i] ?? ""); continue; }
    const amp = c === "&" && cmd[i - 1] !== ">" && cmd[i + 1] !== ">";
    if (c === ";" || c === "\n" || c === "\r" || (c === "|" && cmd[i - 1] !== ">") || amp) { out.push(cur); cur = ""; if ((c === "|" || c === "&") && cmd[i + 1] === c) i++; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}
/** Whitespace tokens of a segment, quotes removed. */
const words = (seg) => (seg.match(/(?:[^\s'"]+|'[^']*'|"(?:\\.|[^"\\])*")+/g) || []).map((w) => w.replace(/['"]/g, ""));
/**
 * 0.20: redirects of a segment read outside quotes, up to an unquoted `# comment`: {outs: output targets, rest: the
 * segment without redirects (input ones too) and without the comment}. A `>` inside a quoted string (a grep pattern, a
 * commit message) is text; `>&2`, `2>&1` name no file.
 */
function scanRedirects(seg) {
  const outs = []; let rest = "", q = null;
  const word = (j) => { // a word from j, quotes removed: [text, end]
    let w = "", qq = null;
    for (; j < seg.length; j++) { const c = seg[j]; if (qq) { if (c === qq) qq = null; else w += c; continue; } if (c === "'" || c === '"') { qq = c; continue; } if (/[\s;&|<>()]/.test(c)) break; w += c; }
    return [w, j];
  };
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (q) { rest += c; if (c === q) q = null; else if (c === "\\" && q === '"') rest += seg[++i] ?? ""; continue; }
    if (c === "'" || c === '"') { q = c; rest += c; continue; }
    if (c === "\\") { rest += c + (seg[++i] ?? ""); continue; }
    if (c === "#" && (i === 0 || /\s/.test(seg[i - 1]))) break;
    if (c !== ">" && c !== "<") { rest += c; continue; }
    rest = rest.replace(/(^|\s)(?:\d+|&)$/, "$1") + " ";
    let j = i + 1;
    while (seg[j] === c || seg[j] === "|") j++;
    if (seg[j] === "&" && /[\d-]/.test(seg[j + 1] ?? "")) { j += 2; while (/\d/.test(seg[j] ?? "")) j++; i = j - 1; continue; }
    if (seg[j] === "&") j++;
    while (seg[j] === " " || seg[j] === "\t") j++;
    const [w, end] = word(j);
    if (c === ">" && w) outs.push(w);
    i = end - 1;
  }
  return { outs, rest };
}
/** Bodies of `$(…)` and backquotes (also inside double quotes, never inside single quotes): shell that runs. */
const SUBST_RE = /\$\(([^()]*)\)|`([^`]*)`/g;
const noSingleQuoted = (cmd) => { let o = "", q = null; for (const c of cmd) { if (q === "'") { if (c === "'") { q = null; o += c; } continue; } if (c === q) q = null; else if (!q && (c === "'" || c === '"')) q = c; o += c; } return o; };
const HITL_CLI_RE = /^(?:\S*\/)?hitl-index(?:\.mjs)?$/;
const INTERP_RE = /^(?:\S*\/)?(?:python[\d.]*|node|nodejs|ruby|perl|deno|bun)$/;
const SHELL_RE = /^(?:\S*\/)?(?:ba|z|da|k)?sh$/;
const PREFIX_WORDS = new Set(["sudo", "command", "env", "nice", "nohup", "time", "exec", "builtin"]);
const WRITE_API_RE = new RegExp([
  String.raw`\bopen\s*\([^)]*?,\s*(?:mode\s*=\s*)?[rbt]*["'][^"']*[wax+]`, String.raw`\.write_(?:text|bytes)\s*\(`,
  String.raw`\b(?:writeFileSync|appendFileSync|writeFile|appendFile|createWriteStream|unlinkSync|rmSync|renameSync|copyFileSync|truncateSync|cpSync)\s*\(`,
  String.raw`\bos\.(?:remove|unlink|rename|replace|truncate)\s*\(`, String.raw`\bshutil\.(?:copy\w*|move|rmtree)\s*\(`, String.raw`\.unlink\s*\(`,
  String.raw`\bFile\.(?:write|delete|rename)\b`,
].join("|"));
/** Inline code that names a protected path and calls a write API: the path, or null. */
const codeWrite = (code, tok = protTok) => (WRITE_API_RE.test(code) ? (code.match(HITL_PATH_RE) || []).map(tok).find(Boolean) || null : null);
/** A tasks file path token (`.hitl/changes/<id>/tasks.md`, `.hitl/tasks/<name>.md`), or null. */
const tasksDocTok = (tok) => { const r = hitlRel(String(tok || "").replace(/^\w+=/, "")); return r && TASKS_DOC_RE.test(r) && !r.endsWith("-brief.md") ? r : null; };
/** The command word of a segment (after env assignments and sudo/env/…) and its arguments. */
function commandOf(seg) {
  const w = words(scanRedirects(seg).rest);
  let i = 0;
  while (i < w.length && (/^\w+=/.test(w[i]) || PREFIX_WORDS.has(w[i]))) i++;
  return { word: w[i] || "", name: (w[i] || "").replace(/^\S*\//, ""), args: w.slice(i + 1) };
}

/**
 * The first protected path a Bash command writes, as {rel, op}, or null. Per segment: redirects (> >> &> 2> >|), tee,
 * sed/perl/awk in place, cp/install/rsync/ln/dd targets, mv (either side), rm/unlink/truncate/shred/rmdir,
 * git checkout|restore|rm|mv; inline python/node/ruby/perl code (-c/-e/-p or a heredoc) that names a protected path and
 * calls a write API; a heredoc fed to sh/bash is judged as shell.
 */
function bashProtectedWrite(cmd, depth = 0, tok = protTok) {
  if (typeof cmd !== "string" || !cmd.includes(".hitl") || depth > 2) return null;
  const { shell, docs } = splitHeredocs(cmd);
  for (const d of docs) {
    const c = commandOf(shellSegments(d.line).find((s) => HEREDOC_RE.test(s)) || d.line);
    if (SHELL_RE.test(c.word)) { const r = bashProtectedWrite(d.body, depth + 1, tok); if (r) return r; }
    else if (INTERP_RE.test(c.word) && !c.args.some((a) => /hitl-index\.mjs$/.test(a))) { const r = codeWrite(d.body, tok); if (r) return { rel: r, op: "inline script" }; }
  }
  // command substitutions run even inside a quoted string
  for (const m of noSingleQuoted(shell).matchAll(SUBST_RE)) { const r = bashProtectedWrite(m[1] ?? m[2], depth + 1, tok); if (r) return r; }
  for (const seg of shellSegments(shell)) {
    // redirects first: a write whatever the command (hitl-index included)
    for (const t of scanRedirects(seg.replace(HEREDOC_RE, " ")).outs) { const r = tok(t); if (r) return { rel: r, op: "redirect" }; }
    const { word, name, args } = commandOf(seg.replace(HEREDOC_RE, " "));
    if (!name || HITL_CLI_RE.test(word)) continue;
    if (INTERP_RE.test(word) && args.some((a) => /hitl-index\.mjs$/.test(a))) continue;
    const opts = args.filter((a) => a.startsWith("-")), files = args.filter((a) => !a.startsWith("-"));
    const any = (list) => list.map(tok).find(Boolean) || null;
    let r = null, op = name;
    if (name === "tee") r = any(files);
    else if (name === "sed" || name === "gsed") { if (opts.some((o) => /^-[a-zA-Z]*i|^--in-place/.test(o))) { r = any(files); op = "sed -i"; } }
    else if (name === "perl" && opts.some((o) => /^-[a-zA-Z]*i/.test(o))) { r = any(files); op = "perl -i"; }
    else if (name === "awk" || name === "gawk") { if (args.join(" ").includes("-i inplace")) { r = any(files); op = "awk -i inplace"; } }
    else if (["cp", "install", "rsync", "ln"].includes(name)) r = opts.some((o) => o === "-t" || o.startsWith("--target-directory")) ? any(files) : tok(files.at(-1));
    else if (["mv", "rm", "unlink", "truncate", "shred", "rmdir"].includes(name)) r = any(files);
    else if (name === "dd") r = any(args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
    else if (name === "git" && ["checkout", "restore", "rm", "mv"].includes(files[0])) { r = any(files.slice(1)); op = `git ${files[0]}`; }
    else if (INTERP_RE.test(word) && opts.some((o) => /^-[a-zA-Z]*[ceEp]$/.test(o) || o === "--eval" || o === "--print")) { r = codeWrite(seg, tok); op = "inline script"; }
    if (r) return { rel: r, op };
  }
  return null;
}
function bashGuard(cmd, cwd) {
  // 0.21: a shell write into a tasks file that names `status: approved` (sed -i, a redirect, inline code): refused
  if (/status:\s*approved/.test(cmd)) {
    const t = bashProtectedWrite(cmd, 0, tasksDocTok);
    const abs = t && (cmd.match(HITL_PATH_RE) || []).find((x) => x.startsWith("/") && tasksDocTok(x));
    if (t && (findRootSync(cwd) || (abs && findRootSync(abs.slice(0, abs.indexOf(".hitl")) || "/")))) deny(`Bash would write ${t.rel} (${t.op}). ${TASKS_APPROVE_REASON}`);
  }
  const hit = bashProtectedWrite(cmd);
  if (!hit) return;
  // only in a hitl project: the cwd's, or the one an absolute protected path lives in
  const abs = (cmd.match(HITL_PATH_RE) || []).find((t) => t.startsWith("/") && protTok(t));
  if (!findRootSync(cwd) && !(abs && findRootSync(abs.slice(0, abs.indexOf(".hitl")) || "/"))) return;
  deny(`Bash would write ${hit.rel} (${hit.op}). ${generatedReason(hit.rel)}. Reading it (cat, grep, jq, head, git diff) is fine; use the hitl-index command instead of writing it from the shell`);
}

/** Spec/plan folders the test-author may read (`planning/` stays during the v0.5 compat period). */
const TEST_AUTHOR_DIRS = ["index/contracts", "tasks", "specs", "changes", "archive", "planning"];

/** Paths the test-author may read: tests, contract pack, tasks/specs/changes (and legacy planning), conventions, non-code files. */
function testAuthorMayRead(rel, a, config) {
  if (rel === null) return true; // outside the project
  if (rel === "") return false;
  if (a.isTestFile(rel, config)) return true;
  if (TEST_AUTHOR_DIRS.some((d) => rel.startsWith(CUSTOM + d + "/"))) return true;
  if (rel === CUSTOM + "docs/PATTERNS-CONVENTIONS.md") return true;
  return !a.langOf(rel, config);
}
function testAuthorMayGrepDir(rel, a, config) {
  if (rel === null) return true;
  if (rel === "") return false;
  for (const d of TEST_AUTHOR_DIRS) {
    const p = CUSTOM + d;
    if (rel === p || rel.startsWith(p + "/")) return true;
  }
  // a directory counts as a test location when a file inside it is a test file
  // (a plain name, so suffix globs like **/*.test.* do not turn src/ into a test dir)
  return a.isTestFile(rel + "/__hitl_probe__", config);
}

function applyEdit(old, ti, toolName) {
  if (toolName === "Write") return typeof ti.content === "string" ? ti.content : null;
  const edits = toolName === "MultiEdit" ? (Array.isArray(ti.edits) ? ti.edits : []) : [ti];
  let cur = old;
  for (const e of edits) {
    const from = e.old_string, to = e.new_string;
    if (typeof from !== "string" || typeof to !== "string") return null;
    if (from === "") { if (cur !== "") return null; cur = to; continue; }
    const at = cur.indexOf(from);
    if (at < 0) return null; // let the tool fail by itself
    cur = e.replace_all ? cur.split(from).join(to) : cur.slice(0, at) + to + cur.slice(at + from.length);
  }
  return cur;
}

const byOf = (seg) => { const m = /--by(?:=|\s+)["']?(human-override|human|auto)(?![\w-])/.exec(seg); return m ? m[1] : /--by\b/.test(seg) ? "?" : "human"; };
const stageOf = (seg) => {
  const m = /--stage(?:=|\s+)["']?(skeleton|tests|done|intent|accept|reopen|dismiss|defer)\b/.exec(seg) || /\bapprove\s+["']?[A-Z]{2,5}-T\d+["']?\s+(skeleton|tests|done)\b/.exec(seg);
  return m ? m[1] : null;
};
/** Part of an approve segment after the `approve` word (the CLI's own arguments). */
const argsOf = (seg) => seg.replace(/^[\s\S]*?\bapprove\b/, "");
/** A change-form approve: `approve --change <id> --stage intent|accept|reopen|dismiss|defer` (either flag marks it). */
const isChangeSeg = (seg) => /--change\b/.test(argsOf(seg)) || /--stage(?:=|\s+)["']?(?:intent|accept|reopen|dismiss|defer)\b/.test(argsOf(seg));
const changeIdsOf = (seg) => [...argsOf(seg).matchAll(/--change(?:=|\s+)([^\s;&|]+)/g)].map((m) => m[1]);
const flagOf = (seg, f) => [...argsOf(seg).matchAll(new RegExp(`--${f}(?:=|\\s+)([^\\s;&|]+)`, "g"))].map((m) => m[1]);
const CHANGE_HUMAN = { accept: "Accept is human-only: type /hitl:approve <change-id> accept", reopen: "Reopen is human-only: type /hitl:approve <change-id> reopen [N-k]",
  dismiss: "Dismissing a note is human-only: type /hitl:approve <change-id> dismiss N-k <reason>", defer: "Deferring a note is human-only: type /hitl:approve <change-id> defer N-k <other-change>",
  intent: "Intent re-approval is human-only: type /hitl:approve <change-id> intent" };

/**
 * `--by human-override`: the user typed `/hitl:implement <T> --lane fast` (or `--feature <file> --lane fast`).
 * Multi-use within OVERRIDE_TTL_MS for the bound task(s), skeleton/tests stages only, main thread, plain single command.
 */
function overrideGate(root, input, R, cmd, seg) {
  const how = "type /hitl:implement <T> --lane fast";
  if (R !== "main") deny(`Fast-lane override is human-only: ${how}`);
  const tok = readSession(root, input.session_id).overrideToken;
  const fresh = tok && typeof tok.at === "number" && Date.now() - tok.at < OVERRIDE_TTL_MS && Date.now() >= tok.at - 1000;
  if (!fresh || !Array.isArray(tok.tasks)) deny(`Fast-lane override is human-only: ${how}`);
  if (CHAIN_RE.test(cmd)) deny("Run the approve command alone (no chaining, pipes or redirection)");
  const T = (/\b[A-Z]{2,5}-T\d+\b/.exec(seg.replace(/^[\s\S]*?\bapprove\b/, "")) || [])[0];
  if (!T || !tok.tasks.includes(T)) deny(`Override token covers ${tok.feature ? `feature ${tok.feature} (${tok.tasks.join(", ")})` : tok.tasks.join(", ")}; ${how} for another task`);
  const stage = stageOf(seg);
  if (stage !== "skeleton" && stage !== "tests") deny("--by human-override needs an explicit --stage skeleton|tests (done stays a human /hitl:approve)");
  allow(`HITL fast-lane override for ${T} (${stage}) from the user's /hitl:implement --lane fast`);
}

async function approveGate(root, input, R, rawCmd) {
  const cmd = unquote(rawCmd);
  if (!APPROVE_RE.test(cmd)) {
    if (/hitl/.test(cmd) && INDIRECT_APPROVE_RE.test(cmd)) deny("Run hitl-index approve literally (no variables, eval or sh -c)");
    return;
  }
  // Judge every approve invocation separately, so `approve --by auto; approve --by human` cannot hide the human one.
  const segs = cmd.split(/[;&|\n\r`#]|\$\(/).filter((s) => APPROVE_RE.test(s));
  // the change-form stages (intent re-approval, accept of an archived change's drift) are human-only in every form:
  // no --by auto / human-override, not even as a dry run
  for (const s of segs) if (isChangeSeg(s) && byOf(s) !== "human") deny(`${CHANGE_HUMAN[stageOf(s)] || CHANGE_HUMAN.intent} (--by human only; never --by auto or human-override)`);
  // --ack releases a note's block for one task: only in a human approval, never --by auto / human-override
  for (const s of segs) if (/--ack\b/.test(argsOf(s)) && byOf(s) !== "human") deny("--ack is human-only: type /hitl:approve <T> <stage> --ack N-k (--by human only; never --by auto or human-override)");
  const human = segs.filter((s) => {
    if (byOf(s) === "auto") return false; // the CLI enforces low risk
    return !/--dry-run\b/.test(s); // preview only; does not consume the token
  });
  if (!human.length) return;
  if (human.length > 1) deny("One human approval per command: run each /hitl:approve separately");
  if (byOf(human[0]) === "human-override") overrideGate(root, input, R, cmd, human[0]);
  if (R !== "main") deny("Approval is human-only: type /hitl:approve <T>");
  const sid = input.session_id;
  const s = readSession(root, sid);
  const tok = s.approveToken;
  const fresh = tok && typeof tok.at === "number" && Date.now() - tok.at < TOKEN_TTL_MS && Date.now() >= tok.at - 1000;
  if (!fresh) deny("Approval is human-only: type /hitl:approve <T>");
  // The token is consumed here and the call is allowed outright, so a later permission check cannot swallow it.
  // Hence only a plain single command qualifies (checked before consuming; the token is kept on this deny).
  if (CHAIN_RE.test(cmd)) deny("Run the approve command alone (no chaining, pipes or redirection); the approval token is kept");
  // A token is bound to one task (`/hitl:approve PWR-T3`), to one change and stage (`/hitl:approve <change-id> intent|accept`)
  // or, typed without a task id, to any one task approve. A task token never authorizes --change and vice versa; an intent
  // token never authorizes accept and vice versa.
  const bind = approveBinding(tok.args);
  const seg = human[0];
  const cmdTask = /\b[A-Z]{2,5}-T\d+\b/.exec(argsOf(seg));
  if (isChangeSeg(seg)) {
    const ids = changeIdsOf(seg);
    const want = stageOf(seg) || "intent";
    const exact = () => `hitl-index approve --change ${bind.change} --stage ${bind.stage}${bind.note ? ` --note ${bind.note}` : ""}${bind.to ? ` --to ${bind.to}` : ""}`
      + `${bind.stage === "dismiss" ? ' --reason "…"' : ""} --by human`;
    if (bind.kind !== "change") deny(`Approval token is ${bind.kind === "task" ? `for ${bind.task}` : "not bound to a change"}; type /hitl:approve <change-id> ${want} for a change-level ${want}`);
    if (ids.length !== 1 || ids[0] !== bind.change) deny(`Approval token is for change ${bind.change} (${bind.stage}); type /hitl:approve <change-id> ${want} for another change`);
    if (stageOf(seg) !== bind.stage) deny(`Approval token is for change ${bind.change} (${bind.stage}). Run exactly: ${exact()}`);
    if (cmdTask) deny(`A change approval names a change, not a task (${cmdTask[0]}): ${exact()}`);
    // a note decision is bound to the note (and defer to the target) the user typed; reopen to its note when one was typed
    const notes = flagOf(seg, "note");
    if (["dismiss", "defer"].includes(bind.stage) && (!bind.note || notes.length !== 1 || notes[0] !== bind.note))
      deny(`Approval token is for ${bind.change} ${bind.stage} ${bind.note || "(no note id typed)"}; the user types /hitl:approve ${bind.change} ${bind.stage} N-k …. Run exactly: ${exact()}`);
    if (bind.stage === "reopen" && (notes.length > 1 || (notes.length && notes[0] !== bind.note)))
      deny(`Approval token is for ${bind.change} reopen${bind.note ? ` ${bind.note}` : " (all pending rechecks)"}. Run exactly: ${exact()}`);
    if (bind.stage === "defer" && (flagOf(seg, "to").length !== 1 || flagOf(seg, "to")[0] !== bind.to)) deny(`Approval token defers ${bind.note} to ${bind.to || "(no target typed)"}. Run exactly: ${exact()}`);
  } else {
    if (bind.kind === "change") deny(`Approval token is for change ${bind.change} (${bind.stage}); type /hitl:approve <T> for a task approval`);
    if (bind.kind === "task" && (!cmdTask || cmdTask[0] !== bind.task)) deny(`Approval token is for ${bind.task}; type /hitl:approve <T> for another task`);
  }
  // every acked note id must be one the user typed in this /hitl:approve
  const ackIds = [...argsOf(seg).matchAll(/--ack(?:=|\s+)([^\s;&|]+)/g)].flatMap((m) => m[1].split(",")).filter(Boolean);
  if (ackIds.length) {
    const typed = new Set(String(tok.args || "").match(/\bN-\d+\b/g) || []);
    const extra = ackIds.filter((i) => !typed.has(i));
    if (extra.length) deny(`--ack ${extra.join(",")} was not typed by the user; the user types /hitl:approve <T> <stage> --ack ${extra.join(",")}. The approval token is kept`);
  }
  await updateSession(root, sid, (x) => { x.approveToken = null; return x; });
  allow(`HITL approve token for this /hitl:approve${bind.kind === "change" ? ` ${bind.change} ${bind.stage}` : ""} (one use)`);
}

/**
 * 0.31 tidier (/hitl:tidy): only Read, Grep, Glob and Edit, and an Edit may change only the docstring prose and argument
 * blocks of the targets in the run file `hitl-index tidy start` wrote (lib/tidycheck.mjs, the same comparison `tidy verify` runs).
 * Fails closed: no run, no project, an unknown file or text that cannot be parsed is a deny (also on a crash, see run()).
 */
async function tidierGate(input, tool) {
  if (READ_TOOLS.has(tool)) silent();
  if (tool !== "Edit") deny("tidier may use only Read, Grep, Glob and Edit");
  const abs = toolPath(input);
  const root = findRootSync(abs ? path.dirname(abs) : input.cwd);
  if (!root) deny("tidier edits only files of a hitl project");
  const a = await api(), T = await import("../lib/tidycheck.mjs");
  const config = await a.loadConfig(root), rel = relPath(root, abs);
  let old = null;
  try { old = fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n"); } catch { /* not a readable file */ }
  const next = old === null ? null : applyEdit(old, input.tool_input || {}, tool);
  const why = await T.guardEdit({ root, file: rel, next, run: await a.readJson(T.runFile(root), null), api: a, config });
  if (why) deny(`Not a tidy edit: ${why}`);
  silent();
}
const tidierFails = (input, why) => { if (role(input) === "tidier" && !READ_TOOLS.has(input.tool_name)) deny(`Not a tidy edit: ${why}, so it is refused`); };

async function main(input) {
  const tool = input.tool_name;
  if (!tool) silent();
  const R = role(input);
  if (R === "tidier") await tidierGate(input, tool);
  const cmd = tool === "Bash" ? String((input.tool_input || {}).command || "") : "";

  // 0. Bash writes to protected hitl files (every role; cheap: only commands naming .hitl are parsed)
  if (tool === "Bash") bashGuard(cmd, input.cwd || process.cwd());

  // Fast path (no module loading): main-thread reads, and Bash without approve.
  if (R === "main" && READ_TOOLS.has(tool)) silent();
  if (R === "main" && tool === "Bash" && !/\bapprove\b/.test(cmd)) silent();
  if (R === "other" && (READ_TOOLS.has(tool) || (tool === "Bash" && !/\bapprove\b/.test(cmd)))) silent();
  if (!EDIT_TOOLS.has(tool) && !READ_TOOLS.has(tool) && tool !== "Bash") silent();

  const abs = toolPath(input);
  const cwd = input.cwd || process.cwd();
  const root = findRootSync(abs ? path.dirname(abs) : cwd) || (abs ? findRootSync(cwd) : null);
  if (!root) silent();
  const rel = relPath(root, abs);

  // 1. Generated files
  if (EDIT_TOOLS.has(tool) && rel) {
    if (isGenerated(rel)) deny(generatedReason(rel));
    if (rel === CONFIG_REL && R !== "main") deny("Generated by hitl-index; use the CLI (see /hitl:sync)");
  }

  // 1b. 0.21: only `hitl-index tasks approve` sets a tasks file header to `> status: approved` (after the human's own Y
  // under the tasks brief's approve question); an Edit/Write by Claude (any role) that makes it approved, or (0.21.1)
  // that lowers a task's risk, is refused
  if ((tool === "Edit" || tool === "Write" || tool === "MultiEdit") && rel && TASKS_DOC_RE.test(rel) && !rel.endsWith("-brief.md")) {
    let old = "";
    try { old = fs.readFileSync(abs, "utf8"); } catch { old = ""; }
    const next = applyEdit(old, input.tool_input || {}, tool);
    if (next !== null && headerApproved(next) && !headerApproved(old)) deny(TASKS_APPROVE_REASON);
    // 0.21.1: Claude never lowers a risk once the human has seen the set (its tasks brief exists); while it drafts the
    // first round (no brief yet) it may still correct its own draft
    const briefAbs = /\/tasks\.md$/.test(abs) ? abs.replace(/tasks\.md$/, "tasks-brief.md") : abs.replace(/\.md$/, "-brief.md");
    const low = next !== null && fs.existsSync(briefAbs) ? riskLowered(old, next) : null;
    if (low) deny(`TASKS_RISK_LOWERED: ${low}: ${TASKS_RISK_REASON}`);
  }

  // 5. Approve token (checked for every role so subagents cannot self-approve)
  if (tool === "Bash") await approveGate(root, input, R, cmd);

  const a = await api();
  const config = await a.loadConfig(root);

  // 2. test-author isolation
  if (R === "test-author") {
    if (tool === "Read") { if (!testAuthorMayRead(rel, a, config)) deny("test-author sees only the contract pack"); }
    else if (tool === "Grep") {
      const p = (input.tool_input || {}).path;
      if (!p) deny(`test-author sees only the contract pack: Grep needs a path inside tests or ${CUSTOM}{${TEST_AUTHOR_DIRS.join(",")}}`);
      let isDir = false;
      try { isDir = fs.statSync(abs).isDirectory(); } catch {}
      const ok = isDir ? testAuthorMayGrepDir(rel, a, config) : testAuthorMayRead(rel, a, config);
      if (!ok) deny("test-author sees only the contract pack");
    } else if (tool === "Glob") { /* names only */ }
    else if (EDIT_TOOLS.has(tool)) { if (!(rel && a.isTestFile(rel, config))) deny("test-author writes only test files"); }
    else if (tool === "Bash") { if (!safeBash(cmd, TEST_AUTHOR_BASH)) deny("test-author may run only: hitl-index test|context|status (no chaining or redirection)"); }
  }

  // 3. reviewer / finding-verifier: read-only except reviews/
  if (R === "reviewer" || R === "finding-verifier") {
    if (EDIT_TOOLS.has(tool) && !(rel && rel.startsWith(CUSTOM + "reviews/"))) deny(`${R} may write only under ${CUSTOM}reviews/`);
    if (tool === "Bash" && !safeBash(cmd, REVIEWER_BASH)) deny(`${R} may run only: hitl-index context|status|drift|test|tests audit, git diff|log|show|blame (no chaining or redirection)`);
  }

  // 4. codebase-mapper: only docs/*.md except CODEBASE-MAP.md
  if (R === "codebase-mapper" && EDIT_TOOLS.has(tool)) {
    const ok = rel && MAPPER_DOC_RE.test(rel) && rel !== CUSTOM + "docs/CODEBASE-MAP.md";
    if (!ok) deny(`codebase-mapper may write only ${CUSTOM}docs/*.md (not CODEBASE-MAP.md)`);
  }

  // 4b. spec-scout / spec-reviewer: write only their scratch file in a change folder; read-only CLI; the reviewer reads
  // only .hitl/ (and files outside the project, e.g. plugin docs) — it judges the spec, never the code
  if (SPEC_AGENT[R]) {
    const S = SPEC_AGENT[R];
    if (EDIT_TOOLS.has(tool)) {
      const ok = rel && (new RegExp(`^${HITL_RE}changes/[^/]+/${S.file.replace(/\./g, "\\.")}$`).test(rel) || (R === "spec-reviewer" && rel === CUSTOM + OVERLAP_REVIEW_REL));
      if (!ok) deny(`${R} may write only ${CUSTOM}changes/<id>/${S.file}${R === "spec-reviewer" ? ` (overlap mode: ${CUSTOM}${OVERLAP_REVIEW_REL})` : ""}`);
    }
    if (tool === "Bash" && (!safeBash(cmd, S.bash) || (R === "spec-reviewer" && OVERLAP_REVIEW_READS.test(cmd)) || (R === "spec-scout" && gitWrites(cmd)))) deny(`${R} may run only: ${S.allowed} (no chaining or redirection)`);
    if (R === "spec-reviewer" && tool === "Grep" && !(input.tool_input || {}).path) deny(`spec-reviewer reads only ${CUSTOM}: Grep needs a path inside it`);
    if (R === "spec-reviewer" && (tool === "Read" || tool === "Grep") && rel !== null && !(rel === CUSTOM.slice(0, -1) || rel.startsWith(CUSTOM)))
      deny(`spec-reviewer reads only ${CUSTOM} (the spec, not the code)`);
  }

  // 4c. work-router: decides the route of new work for /hitl:go; writes only its verdict, runs only read-only CLI
  if (R === "work-router") {
    if (EDIT_TOOLS.has(tool) && rel !== CUSTOM + ".inbox/route.json") deny(`work-router may write only ${CUSTOM}.inbox/route.json`);
    if (tool === "Bash" && (!safeBash(cmd, WORK_ROUTER_BASH) || WORK_ROUTER_WRITES.test(cmd)))
      deny("work-router may run only: hitl-index change, status, context, spec list|show (no --sync-tags, --out, chaining or redirection)");
  }

  // 4d. prose-reader (0.26 reader review): plays a developer who sees only the text a plan/design run wrote, so it reads
  // only a change's brief, proposal, design and glossary files plus the living GLOSSARY.md, runs nothing and writes
  // only its findings
  if (R === "prose-reader") {
    if (EDIT_TOOLS.has(tool) && !PROSE_REVIEW_RE.test(rel ?? "")) deny(`prose-reader may write only ${CUSTOM}${PROSE_REVIEW_REL} (or prose-review-<n>.json)`);
    if (tool === "Bash") deny("prose-reader runs no commands");
    if (READ_TOOLS.has(tool) && !(rel && (PROSE_READ_RE.test(rel) || PROSE_REVIEW_RE.test(rel))))
      deny("prose-reader reads only the files under review and the glossary (no code, no other docs)");
  }

  // 6. Edit simulation
  if (!(tool === "Edit" || tool === "Write" || tool === "MultiEdit") || !rel) silent();
  const isTest = a.isTestFile(rel, config);
  if (R === "implementer" && isTest) deny("implementer never edits tests; report the problem instead");
  if (!a.langOf(rel, config)) silent();

  let oldText = "";
  try { oldText = fs.readFileSync(abs, "utf8"); } catch { oldText = ""; }
  const newText = applyEdit(oldText, input.tool_input || {}, tool);
  if (newText === null || newText === oldText) silent();

  const lock = await a.readJson(a.paths(root).lock, {});
  const lsyms = (lock && lock.symbols) || {};
  const ltests = (lock && lock.tests) || {};
  if (!Object.keys(lsyms).length && !Object.keys(ltests).length) silent();

  let before, after;
  try {
    [before] = await a.parseSources(root, [{ path: rel, content: oldText }], config);
    [after] = await a.parseSources(root, [{ path: rel, content: newText }], config);
  } catch { silent(); }
  if (!before || !after || after.parseError) silent(); // PostToolUse reports PARSE_ERROR
  const afterById = new Map((after.symbols || []).map((s) => [s.id, s]));

  for (const S of before.symbols || []) {
    const N = afterById.get(S.id);
    const ref = S.name || shortName(S.id);
    const changed = !N || N.sigHash !== S.sigHash || N.intentHash !== S.intentHash || N.bodyHash !== S.bodyHash;
    if (S.tags && S.tags.impl === "manual" && lsyms[S.id] && changed) {
      deny(`${ref} is @impl manual (human-owned). Ask the user to edit it, or the user flips @impl to agent.`);
    }
    if (S.kind === "test" && ltests[S.id] && R !== "test-author" && (!N || N.bodyHash !== S.bodyHash || N.intentHash !== S.intentHash)) {
      deny(`Locked test ${ref}; tests change only via /hitl:test + /hitl:approve <T> tests`);
    }
    // 0.25: test support (@impl test-author: fixtures, fakes, builders, test helpers) is test code. The implementer
    // never edits it; once its body is locked with the tests, only the test-author changes it (like a locked test)
    const support = ((S.tags && S.tags.impl) || (lsyms[S.id] && lsyms[S.id].impl)) === "test-author";
    if (support && R === "implementer" && changed) {
      deny(`${ref} is @impl test-author (test support): the test-author writes it in /hitl:test; the implementer never edits it. Report the problem instead`);
    }
    if (support && lsyms[S.id] && lsyms[S.id].support && R !== "test-author" && (!N || N.bodyHash !== S.bodyHash)) {
      deny(`Locked test support ${ref}; it changes only via /hitl:test + /hitl:approve <T> tests`);
    }
    if (R === "implementer" && lsyms[S.id] && (!N || N.sigHash !== S.sigHash || N.intentHash !== S.intentHash || tagsKey(N.tags) !== tagsKey(S.tags))) {
      deny(`Locked contract ${ref}: signature, docstring and @tags are frozen; report contractIssue instead`);
    }
    // 0.29: a data symbol (constant, enum, class/type without methods) locked by the skeleton approval of an open
    // task: its value, members or fields are the contract
    if (R === "implementer" && (!N || N.bodyHash !== S.bodyHash)
      && Object.values((lock && lock.tasks) || {}).some((lt) => lt && !lt.doneAt && lt.skeletonBodyHashes && lt.skeletonBodyHashes[S.id])) {
      deny(`Locked data ${ref}: its value, members or fields were approved with the skeleton; report contractIssue instead`);
    }
  }
  // 0.12: the implementer never builds a task of a change that waits for another change (a note with `source:`)
  if (R === "implementer") {
    const owners = new Set();
    for (const S of before.symbols || []) {
      const N = afterById.get(S.id);
      if (lsyms[S.id] && (!N || N.bodyHash !== S.bodyHash)) for (const T of [...(lsyms[S.id].tasks || []), lsyms[S.id].task].filter(Boolean)) owners.add(T);
    }
    const why = await changeWaitOf(root, lock, [...owners]);
    if (why) deny(why);
    // 0.17: never builds a task an open amend brief touches (it waits until the amendment is approved)
    const held = await amendHoldOf(root, lock, [...owners].filter((T) => !lock?.tasks?.[T]?.doneAt), a);
    if (held) deny(held);
  }
  // R = main with sig/intent change on a locked symbol → allowed (PostToolUse warns)
  silent();
}

/** First task of Ts an open amend brief of its change touches, as a deny reason, or null. Best effort: any error → null. */
async function amendHoldOf(root, lock, Ts, a) {
  if (!Ts.length) return null;
  try {
    const [tm, am, bm] = await Promise.all([optionalLib("tasksmd.mjs"), optionalLib("amend.mjs"), optionalLib("brief.mjs")]);
    if (!tm || !am || !bm) return null;
    const briefs = new Map();
    let tasks = null, index = null;
    for (const T of Ts) {
      const loc = tm.changeOfFile(lock?.tasks?.[T]?.file || "");
      if (!loc.change || loc.archived) continue;
      if (!briefs.has(loc.change)) briefs.set(loc.change, bm.openAmendBrief(await bm.readAmendBriefs(root, loc.dir)));
      const brief = briefs.get(loc.change);
      if (!brief || !brief.refs.length) continue;
      tasks = tasks || await tm.readTasks(root);
      index = index || (await a.readIndex(root).catch(() => null)) || { symbols: {} };
      const hit = am.touchedTasks(brief.refs, tasks.filter((t) => t.id === T && t.change === loc.change), index, lock);
      if (hit[T]) return `${T} is touched by the open amend brief ${brief.amend} (${brief.file}, via ${hit[T].join(", ")}): it waits until the amendment is approved (${brief.skill === "design" ? "/hitl:design" : "/hitl:plan"} ${loc.change} amend); untouched tasks go on`;
    }
  } catch { return null; }
  return null;
}

/** First wait reason of the (active) changes owning tasks Ts, or null. Best effort: any error → null. */
async function changeWaitOf(root, lock, Ts) {
  if (!Ts.length) return null;
  try {
    const [tm, nm] = await Promise.all([optionalLib("tasksmd.mjs"), optionalLib("notes.mjs")]);
    if (!tm || !nm) return null;
    const seen = new Set();
    for (const T of Ts) {
      const loc = tm.changeOfFile(lock?.tasks?.[T]?.file || "");
      if (!loc.change || loc.archived || seen.has(loc.change)) continue;
      seen.add(loc.change);
      const w = nm.changeWait(await nm.readNotes(root, loc.dir));
      if (w.blocked) return `${T} belongs to ${loc.change}, which is blocked: ${nm.waitReasons(loc.change, w)[0]}`;
    }
  } catch { return null; }
  return null;
}

run(main, { watchdogMs: 18000, onFail: tidierFails });
