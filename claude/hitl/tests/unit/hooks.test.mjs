// Unit tests for the HITL hook scripts (P3). Run: node --test tests/unit/hooks.test.mjs
//
// Each test builds a tmp project, spawns a hook with crafted stdin JSON and asserts exit code + stdout.
// Modes:
//  - real: when scripts/lib/api.mjs (P1) exists, hooks run in place against the real index core.
//  - stub: otherwise (or HITL_HOOKS_STUB=1), hooks are copied into a tmp plugin tree whose lib/api.mjs
//    is a small stand-in implementing the §G P1 contract for the fixture format used below.
//    Real P2 status.mjs/lock.mjs/nextstep.mjs are copied in when present.
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const REAL = fs.existsSync(path.join(PLUGIN, "scripts/lib/api.mjs")) && !process.env.HITL_HOOKS_STUB;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-hooks-"));
let HOOKS; // dir containing hook scripts
let LIB;   // dir containing api.mjs

// ------------------------------------------------------------------ stub P1 api (stub mode only)
const STUB_API = String.raw`
import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
const h = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
export function paths(root) {
  const c = path.join(root, ".hitl"), i = path.join(c, "index");
  return { custom: c, docs: path.join(c, "docs"), planning: path.join(c, "planning"), tasks: path.join(c, "tasks"), index: i,
    indexJson: path.join(i, "index.json"), indexMd: path.join(i, "index.md"), cache: path.join(i, ".cache.json"), lock: path.join(i, "skeleton.lock.json"),
    state: path.join(i, "state.json"), session: path.join(i, ".session"), contracts: path.join(i, "contracts"), reviews: path.join(c, "reviews"),
    config: path.join(c, "hitl.config.json"), codebaseMap: path.join(c, "docs/CODEBASE-MAP.md") };
}
export async function findRoot(d) { for (let x = path.resolve(d);; x = path.dirname(x)) { if (fs.existsSync(path.join(x, ".hitl/hitl.config.json"))) return x; if (path.dirname(x) === x) return null; } }
const GLOBS = ["tests/**","test/**","**/__tests__/**","**/*.test.*","**/*.spec.*","**/test_*.py","**/*_test.py"];
const g2r = (g) => new RegExp("^" + g.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*\*\//g, "\u0001").replace(/\*\*/g, "\u0002").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0001/g, "(?:.*/)?").replace(/\u0002/g, ".*") + "$");
export async function loadConfig(root) { return { schema: "hitl.config/1", testGlobs: GLOBS, stopGate: true, ...JSON.parse(fs.readFileSync(paths(root).config, "utf8")) }; }
export function langOf(rel) { return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(rel) ? "ts" : /\.py$/.test(rel) ? "py" : null; }
export function isTestFile(rel, config) { return (config?.testGlobs || GLOBS).some((g) => g2r(g).test(rel)); }
export async function readJson(f, fb) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } }
export async function writeJsonAtomic(f, o) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + ".tmp", JSON.stringify(o, null, 2) + "\n"); fs.renameSync(f + ".tmp", f); }
export async function withIndexLock(root, fn) { return fn(); }
export async function readIndex(root) { return readJson(paths(root).indexJson, null); }
export async function readTasks() { return []; }
function tagsOf(doc) {
  const t = { task: [], impl: null, status: null, prio: null, calls: [], concurrency: null, covers: [], ac: [], kind: null, origin: null };
  const one = (k) => { const m = new RegExp("@" + k + "\\s+([^@\\n]+)").exec(doc); return m ? m[1].trim() : null; };
  for (const k of ["impl", "status", "concurrency", "kind", "origin"]) t[k] = one(k);
  for (const k of ["task", "calls", "covers", "ac"]) { const v = one(k); t[k] = v ? v.split(/,\s*/) : []; }
  const p = one("prio"); t.prio = p ? Number(p) : null; return t;
}
function prose(doc) { return doc.split("\n").map((l) => l.replace(/^\s*\*?\s?/, "").trim()).filter((l) => l && !/^@/.test(l)).join("\n"); }
export async function parseSources(root, files) {
  return files.map(({ path: rel, content }) => {
    if (content === undefined) content = fs.readFileSync(path.join(root, rel), "utf8");
    const lines = content.split("\n"); const symbols = []; let doc = null; let parseError = null;
    if (/SYNTAX_ERROR/.test(content)) parseError = "stub parse error";
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i];
      if (L.startsWith("/**")) { let d = []; for (; i < lines.length; i++) { d.push(lines[i]); if (lines[i].includes("*/")) break; } doc = d.join("\n").replace("/**", "").replace("*/", ""); continue; }
      let m = /^export function (\w+)(\(.*\)[^{]*)\{\s*$/.exec(L);
      let t = /^it\("([^"]+)"/.exec(L);
      if (!m && !t) { if (L.trim()) doc = null; continue; }
      const start = i; const body = [];
      for (i++; i < lines.length && !/^\}\)?;?\s*$/.test(lines[i]); i++) body.push(lines[i]);
      const tags = tagsOf(doc || ""); const bodyText = body.join("\n");
      const name = m ? m[1] : t[1];
      symbols.push({ id: rel + "#" + name, name, file: rel, kind: m ? "function" : "test", parent: null, exported: !!m, async: false,
        signature: m ? m[1] + m[2].trim() : "", intent: prose(doc || ""), tags, stub: /TODO\(impl\)/.test(bodyText) && /throw/.test(bodyText),
        todos: [], flowSteps: [], features: [], locals: {}, calleesRaw: [],
        span: { start: start + 1, end: i + 1 }, docSpan: null, bodyLines: body.length,
        sigHash: h(m ? m[2].replace(/\s+/g, "") : ""), bodyHash: h(bodyText.replace(/\s+/g, " ").trim()),
        intentHash: h(prose(doc || "") + "\n" + tags.calls.join(",") + "|" + tags.concurrency), todoHash: h(""),
        test: t ? { titlePath: [name], mode: "active", coversResolved: [] } : null, _body: bodyText });
      doc = null;
    }
    return { path: rel, lang: langOf(rel), imports: [], parseError, symbols };
  });
}
function walk(root, d = "", out = []) {
  for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
    const r = d ? d + "/" + e.name : e.name;
    if (e.isDirectory()) { if (!["node_modules", ".claude", ".hitl", ".git"].includes(e.name)) walk(root, r, out); } else if (langOf(r)) out.push(r);
  } return out;
}
function link(index) {
  const all = Object.values(index.symbols);
  for (const s of all) {
    s.callees = all.filter((o) => o.kind !== "test" && o.id !== s.id && new RegExp("\\b" + o.name + "\\(").test(s._body)).map((o) => o.id);
    if (s.test) s.test.coversResolved = s.tags.covers.map((c) => (all.find((o) => o.name === c) || {}).id).filter(Boolean);
  }
  for (const s of all) s.callers = all.filter((o) => o.callees.includes(s.id)).map((o) => o.id);
}
function driftFor(index, lock, files) {
  const items = [];
  for (const [id, L] of Object.entries(lock.symbols || {})) {
    const S = index.symbols[id]; if (files && !files.includes(id.split("#")[0])) continue;
    if (!S) { items.push({ level: "warn", code: "DELETED_LOCKED", symbol: id, file: id.split("#")[0], task: L.task, message: "deleted", affected: [] }); continue; }
    if (S.sigHash !== L.sigHash) items.push({ level: "warn", code: "SIG_CHANGED", symbol: id, file: S.file, task: L.task, message: "sig", affected: S.callers });
    if (S.intentHash !== L.intentHash) items.push({ level: "warn", code: "INTENT_CHANGED", symbol: id, file: S.file, task: L.task, message: "intent", affected: S.callers });
  }
  return { schema: "hitl.drift/1", items, summary: { block: 0, warn: items.length, info: 0 } };
}
export async function updateIndex(root, rels, opts = {}) {
  const p = paths(root); const cache = await readJson(p.cache, { files: {} }); const prev = (await readIndex(root)) || { files: {}, symbols: {} };
  const files = walk(root); let changed;
  if (rels) changed = rels;
  else if (opts.full || !fs.existsSync(p.indexJson)) changed = files;
  else changed = files.filter((f) => { const st = fs.statSync(path.join(root, f)); const c = cache.files[f]; return !c || c.mtimeMs !== st.mtimeMs || c.size !== st.size; });
  const parsed = await parseSources(root, files.map((f) => ({ path: f })));
  const index = { schema: "hitl.index/1", files: {}, symbols: {} };
  for (const f of parsed) { index.files[f.path] = { lang: f.lang, symbols: f.symbols.map((s) => s.id), parseError: f.parseError }; for (const s of f.symbols) index.symbols[s.id] = s; }
  link(index);
  for (const f of files) { const st = fs.statSync(path.join(root, f)); cache.files[f] = { mtimeMs: st.mtimeMs, size: st.size }; }
  await writeJsonAtomic(p.indexJson, index); await writeJsonAtomic(p.cache, cache);
  const lock = await readJson(p.lock, {});
  const added = Object.keys(index.symbols).filter((id) => !prev.symbols[id]);
  return { schema: "hitl.indexResult/1", changedFiles: changed, added, removed: [], modified: [], drift: driftFor(index, lock, changed) };
}
export async function computeDrift(root, { files } = {}) { const idx = await readIndex(root); return driftFor(idx || { symbols: {} }, await readJson(paths(root).lock, {}), files); }
export function resolveRef() { return null; }
export async function buildContext() { return { markdown: "", symbols: [], files: [] }; }
export const tags = {};
`;
const STUB_CLI = `if (process.argv.includes("status")) console.log("QT-T1 approved — next: /hitl:test QT-T1\\nline2\\nline3");\n`;

// ------------------------------------------------------------------ fixture project
const FILES = {
  "package.json": `{"name":"fx","private":true,"type":"module"}\n`,
  "src/repo.ts": `/**
 * Finds a user by email, case-insensitive.
 * @task QT-T1 @impl manual @status skeleton @prio 2
 * @concurrency none
 */
export function findByEmail(email: string): string {
  return email.toLowerCase();
}
`,
  "src/svc.ts": `import { findByEmail } from "./repo.ts";

/**
 * Creates a user; rejects duplicates.
 * @task QT-T1 @impl agent @status skeleton @prio 1
 * @calls findByEmail
 * @concurrency none
 */
export function createUser(email: string): string {
  // TODO(impl): 1. look up the email
  throw new Error("TODO(impl): createUser");
}
`,
  "src/ctrl.ts": `import { createUser } from "./svc.ts";

export function register(email: string): string {
  return createUser(email);
}
`,
  "tests/svc.test.ts": `import { it } from "node:test";
import { createUser } from "../src/svc.ts";

/** @covers createUser @ac QT-T1.AC1 @kind example @origin skeleton */
it("QT-T1.AC1 rejects duplicate", () => {
  createUser("a@x.io");
});
`,
  ".hitl/hitl.config.json": `{"schema":"hitl.config/1"}\n`,
  ".hitl/index/contracts/QT-T1.md": "# Context QT-T1\n",
  ".hitl/tasks/feat-x.md": "# X Tasks\n",
  ".hitl/docs/ARCHITECTURE.md": "# Arch\n",
};
const IMPLEMENTED = FILES["src/svc.ts"].replace(
  `  // TODO(impl): 1. look up the email\n  throw new Error("TODO(impl): createUser");`,
  `  // 1. look up the email\n  return findByEmail(email);`);

let projN = 0;
async function mkProject({ lock = true } = {}) {
  const root = path.join(TMP, `proj${++projN}`);
  for (const [rel, c] of Object.entries(FILES)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), c); }
  const api = await import(pathToFileURL(path.join(LIB, "api.mjs")).href);
  await api.updateIndex(root, null, { full: true });
  const index = await api.readIndex(root);
  const ids = idsOf(index);
  if (lock) {
    const L = { schema: "hitl.lock/2", symbols: {}, tests: {}, tasks: { "QT-T1": { file: ".hitl/tasks/feat-x.md", risk: "high", skeletonAt: "2026-01-01T00:00:00Z", testsAt: "2026-01-01T00:00:00Z", doneAt: null, doneBodyHashes: {} } } };
    for (const id of [ids.createUser, ids.findByEmail]) {
      const S = index.symbols[id];
      L.symbols[id] = { task: "QT-T1", impl: S.tags.impl, signature: S.signature, intent: S.intent, todos: S.todos || [], sigHash: S.sigHash, intentHash: S.intentHash, todoHash: S.todoHash, approvedAt: "2026-01-01T00:00:00Z", approvedBy: "human" };
    }
    const T = index.symbols[ids.test];
    L.tests[ids.test] = { task: "QT-T1", covers: [ids.createUser], ac: ["QT-T1.AC1"], kind: "example", stage: "locked", bodyHash: T.bodyHash, intentHash: T.intentHash, origin: "skeleton", lockedAt: "2026-01-01T00:00:00Z", lockedBy: "human" };
    fs.writeFileSync(path.join(root, ".hitl/index/skeleton.lock.json"), JSON.stringify(L, null, 2) + "\n");
  }
  return { root, ids, api };
}
function idsOf(index) {
  const find = (pred) => Object.keys(index.symbols).find((id) => pred(index.symbols[id]));
  return {
    createUser: find((s) => s.file === "src/svc.ts" && /createUser$/.test(s.name)),
    findByEmail: find((s) => s.file === "src/repo.ts" && /findByEmail$/.test(s.name)),
    register: find((s) => s.file === "src/ctrl.ts" && /register$/.test(s.name)),
    test: find((s) => s.kind === "test" && s.file === "tests/svc.test.ts"),
  };
}

function hook(name, input, { cwd } = {}) {
  const r = spawnSync(process.execPath, [path.join(HOOKS, name)], {
    input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", cwd: cwd || TMP, timeout: 30000,
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: path.dirname(path.dirname(HOOKS)) },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const json = (r) => JSON.parse(r.out);
function pre(root, tool, toolInput, agent, sid = "s1") {
  const inp = { session_id: sid, cwd: root, hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput };
  if (agent) { inp.agent_type = agent; inp.agent_id = "a123"; }
  return hook("pre-tool.mjs", inp);
}
function assertDeny(r, re) {
  assert.equal(r.code, 0, r.err);
  const o = json(r);
  assert.equal(o.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(o.hookSpecificOutput.permissionDecision, "deny");
  if (re) assert.match(o.hookSpecificOutput.permissionDecisionReason, re);
}
function assertSilent(r) { assert.equal(r.code, 0, r.err); assert.equal(r.out, ""); }
function assertAllow(r) { assert.equal(r.code, 0, r.err); assert.equal(json(r).hookSpecificOutput.permissionDecision, "allow"); }

before(() => {
  if (REAL) { HOOKS = path.join(PLUGIN, "scripts/hooks"); LIB = path.join(PLUGIN, "scripts/lib"); return; }
  const pr = path.join(TMP, "plugin");
  HOOKS = path.join(pr, "scripts/hooks"); LIB = path.join(pr, "scripts/lib");
  fs.mkdirSync(HOOKS, { recursive: true }); fs.mkdirSync(LIB, { recursive: true });
  for (const f of fs.readdirSync(path.join(PLUGIN, "scripts/hooks"))) fs.copyFileSync(path.join(PLUGIN, "scripts/hooks", f), path.join(HOOKS, f));
  fs.writeFileSync(path.join(LIB, "api.mjs"), STUB_API);
  // Real P2 libs plus everything they import (static `from "./x.mjs"`), so their imports resolve; api.mjs stays the stub.
  const queue = ["status.mjs", "lock.mjs", "nextstep.mjs", "paths.mjs", "amend.mjs", "brief.mjs"], seen = new Set(["api.mjs"]);
  while (queue.length) {
    const f = queue.shift(); if (seen.has(f)) continue; seen.add(f);
    const src = path.join(PLUGIN, "scripts/lib", f);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(path.dirname(path.join(LIB, f)), { recursive: true });
    fs.copyFileSync(src, path.join(LIB, f));
    for (const m of fs.readFileSync(src, "utf8").matchAll(/(?:from\s+|import\(\s*)"(\.\.?\/[\w./-]+\.mjs)"/g)) {
      const dep = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
      if (!dep.startsWith("..")) queue.push(dep);
    }
  }
  fs.writeFileSync(path.join(pr, "scripts/hitl-index.mjs"), STUB_CLI);
});

// ------------------------------------------------------------------ tests
describe(`hooks (${REAL ? "real P1 lib" : "stub P1 lib"})`, () => {
  test("hooks.json is valid and references every hook script", () => {
    const hj = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks/hooks.json"), "utf8"));
    for (const ev of ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop"]) assert.ok(hj.hooks[ev], ev);
    const cmds = JSON.stringify(hj);
    for (const s of ["session-start", "prompt-submit", "pre-tool", "post-edit", "stop"]) {
      assert.ok(cmds.includes(`\${CLAUDE_PLUGIN_ROOT}/scripts/hooks/${s}.mjs`), s);
      assert.ok(fs.existsSync(path.join(PLUGIN, `scripts/hooks/${s}.mjs`)), s);
    }
  });

  test("fail-open: every hook is silent with exit 0 outside a HITL project", () => {
    const empty = fs.mkdtempSync(path.join(TMP, "empty-"));
    const inputs = [
      "{}", "not json", "",
      JSON.stringify({ session_id: "x", cwd: empty, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: path.join(empty, "a.ts"), old_string: "a", new_string: "b" }, agent_type: "hitl:test-author", agent_id: "1" }),
      JSON.stringify({ session_id: "x", cwd: empty, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "hitl-index approve QT-T1 --by human" } }),
      JSON.stringify({ session_id: "x", cwd: empty, hook_event_name: "UserPromptSubmit", prompt: "/hitl:approve QT-T1" }),
      JSON.stringify({ session_id: "x", cwd: empty, hook_event_name: "Stop", stop_hook_active: false }),
      JSON.stringify({ session_id: "x", cwd: empty, hook_event_name: "SessionStart", source: "startup" }),
    ];
    for (const h of ["pre-tool.mjs", "post-edit.mjs", "prompt-submit.mjs", "session-start.mjs", "stop.mjs"]) {
      for (const inp of inputs) {
        const r = hook(h, inp, { cwd: empty });
        assert.equal(r.code, 0, `${h} ${inp}: ${r.err}`);
        assert.equal(r.out, "", `${h} ${inp}`);
      }
    }
  });

  test("main-thread fast path: Read/Grep/Glob/Bash are silent", async () => {
    const { root } = await mkProject();
    assertSilent(pre(root, "Read", { file_path: path.join(root, "src/svc.ts") }));
    assertSilent(pre(root, "Grep", { pattern: "x" }));
    assertSilent(pre(root, "Bash", { command: "npm test" }));
  });

  test("generated files are denied for every role", async () => {
    const { root } = await mkProject();
    assertDeny(pre(root, "Edit", { file_path: path.join(root, ".hitl/index/index.json"), old_string: "a", new_string: "b" }), /Generated by hitl-index/);
    assertDeny(pre(root, "Write", { file_path: path.join(root, ".hitl/reviews/QT-T1.review.md"), content: "x" }), /Generated/);
    assertDeny(pre(root, "Write", { file_path: path.join(root, ".hitl/docs/CODEBASE-MAP.md"), content: "x" }, "hitl:codebase-mapper"), /Generated/);
    assertDeny(pre(root, "Write", { file_path: path.join(root, ".hitl/hitl.config.json"), content: "{}" }, "hitl:implementer"), /Generated/);
    assertSilent(pre(root, "Write", { file_path: path.join(root, ".hitl/hitl.config.json"), content: "{\"schema\":\"hitl.config/1\"}" }));
    // only the project-root .hitl/ is protected: look-alike paths elsewhere are ordinary files
    for (const p of ["src/.hitl/index/index.json", "docs.hitl/index/x.json", ".hitlx/index/x.json", "pkg/.hitl/reviews/QT-T1.review.md", ".claude/custom/index/index.json"])
      assertSilent(pre(root, "Write", { file_path: path.join(root, p), content: "x" }));
  });

  test("design v3: living specs, archived changes and .base.json are CLI-only; deltas, archive tasks.md stay editable", async () => {
    const { root } = await mkProject();
    const W = (rel, agent) => pre(root, "Write", { file_path: path.join(root, rel), content: "x" }, agent);
    assertDeny(W(".hitl/specs/accounts/spec.md"), /Living specs are written only by hitl-index spec merge/);
    assertDeny(W(".hitl/specs/GLOSSARY.md"), /Living specs/);
    assertDeny(W(".hitl/archive/2026-10-20-feat-2fa/proposal.md"), /Archived changes are frozen/);
    assertDeny(W(".hitl/archive/2026-10-20-feat-2fa/specs/accounts/spec.md", "hitl:implementer"), /Archived changes are frozen/);
    assertDeny(W(".hitl/changes/feat-x/.base.json"), /\.base\.json is written only by hitl-index/);
    assertSilent(W(".hitl/archive/2026-10-20-feat-2fa/tasks.md"));
    assertSilent(W(".hitl/changes/feat-x/specs/accounts/spec.md"));
    assertSilent(W(".hitl/changes/feat-x/proposal.md"));
    assertSilent(W(".hitl/changes/feat-x/.scout.json"));
    assertSilent(W("src/.base.json"));
    const TA = "hitl:test-author";
    for (const rel of [".hitl/changes/feat-x/tasks.md", ".hitl/specs/accounts/spec.md", ".hitl/archive/2026-10-20-feat-2fa/tasks.md", ".hitl/planning/feat-x.md"])
      assertSilent(pre(root, "Read", { file_path: path.join(root, rel) }, TA));
  });

  test("0.9: a change's notes.md is CLI-only for every role; other change files stay editable", async () => {
    const { root } = await mkProject();
    const rel = ".hitl/changes/feat-x/notes.md";
    for (const agent of [undefined, "hitl:implementer", "hitl:test-author", "hitl:spec-scout"]) {
      assertDeny(pre(root, "Write", { file_path: path.join(root, rel), content: "x" }, agent), /Notes are written only by hitl-index note add\|apply/);
      assertDeny(pre(root, "Edit", { file_path: path.join(root, rel), old_string: "a", new_string: "b" }, agent), /Notes are written only/);
    }
    assertSilent(pre(root, "Write", { file_path: path.join(root, ".hitl/changes/feat-x/notes-draft.md"), content: "x" }));
    assertSilent(pre(root, "Write", { file_path: path.join(root, "docs/notes.md"), content: "x" }));
  });

  test("0.14: brief files are written by the main thread (Claude and the user), not by the spec agents", async () => {
    const { root } = await mkProject();
    for (const f of ["plan-brief.md", "design-brief.md"]) {
      const p = path.join(root, ".hitl/changes/feat-x", f);
      assertSilent(pre(root, "Write", { file_path: p, content: "# Plan brief — feat-x\n" }));
      assertSilent(pre(root, "Edit", { file_path: p, old_string: "a", new_string: "b" }));
      assertSilent(pre(root, "Bash", { command: `sed -i 's/a/b/' .hitl/changes/feat-x/${f}` }));
      assertDeny(pre(root, "Write", { file_path: p, content: "x" }, "hitl:spec-scout"), /spec-scout may write only/);
    }
  });

  test("session-start: one migrate --specs line while v0.5 planning files exist", async () => {
    const { root } = await mkProject();
    fs.mkdirSync(path.join(root, ".hitl/planning"), { recursive: true });
    fs.writeFileSync(path.join(root, ".hitl/planning/feat-x.md"), "# X - Planning\n");
    const r = hook("session-start.mjs", { session_id: "lp", cwd: root, hook_event_name: "SessionStart", source: "startup" });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("⚠️ HITL: v0.5 planning files — run hitl-index migrate --specs"), r.out);
    fs.rmSync(path.join(root, ".hitl/planning/feat-x.md"));
    const r2 = hook("session-start.mjs", { session_id: "lp2", cwd: root, hook_event_name: "SessionStart", source: "startup" });
    assert.ok(!r2.out.includes("migrate --specs"), r2.out);
  });

  test("legacy .claude/custom/ project: SessionStart prints one migrate notice; other hooks stay silent", () => {
    const legacy = fs.mkdtempSync(path.join(TMP, "legacy-"));
    fs.mkdirSync(path.join(legacy, ".claude/custom"), { recursive: true });
    fs.writeFileSync(path.join(legacy, ".claude/custom/hitl.config.json"), "{}");
    const ss = hook("session-start.mjs", { session_id: "lg", cwd: legacy, hook_event_name: "SessionStart" });
    assert.equal(ss.code, 0, ss.err);
    assert.equal(ss.out.trim(), "⚠️ HITL: legacy dir .claude/custom/ — run hitl-index migrate");
    assertSilent(pre(legacy, "Write", { file_path: path.join(legacy, ".claude/custom/index/index.json"), content: "x" }));
    assertSilent(hook("prompt-submit.mjs", { session_id: "lg", cwd: legacy, hook_event_name: "UserPromptSubmit", prompt: "hi" }));
  });

  test("codebase-mapper writes only docs/*.md", async () => {
    const { root } = await mkProject();
    assertSilent(pre(root, "Write", { file_path: path.join(root, ".hitl/docs/ARCHITECTURE.md"), content: "# A\n" }, "hitl:codebase-mapper"));
    assertDeny(pre(root, "Write", { file_path: path.join(root, "src/new.ts"), content: "x" }, "hitl:codebase-mapper"), /codebase-mapper/);
  });

  test("manual symbol: Edit is denied (main and implementer)", async () => {
    const { root } = await mkProject();
    const inp = { file_path: path.join(root, "src/repo.ts"), old_string: "toLowerCase()", new_string: "toUpperCase()" };
    assertDeny(pre(root, "Edit", inp), /@impl manual/);
    assertDeny(pre(root, "Edit", inp, "hitl:implementer"), /@impl manual/);
    // an edit whose old_string is absent: let the tool fail by itself
    assertSilent(pre(root, "Edit", { ...inp, old_string: "nope-not-there" }));
  });

  test("0.29 implementer: a body locked as data by an open task's skeleton approval is denied; main may edit it", async () => {
    const { root, ids } = await mkProject();
    const lf = path.join(root, ".hitl/index/skeleton.lock.json");
    const L = JSON.parse(fs.readFileSync(lf, "utf8"));
    L.tasks["QT-T1"].skeletonBodyHashes = { [ids.createUser]: "recorded" };
    fs.writeFileSync(lf, JSON.stringify(L, null, 2) + "\n");
    const f = path.join(root, "src/svc.ts");
    assertDeny(pre(root, "Write", { file_path: f, content: IMPLEMENTED }, "hitl:implementer"), /Locked data/);
    assertSilent(pre(root, "Write", { file_path: f, content: IMPLEMENTED }));
    L.tasks["QT-T1"].doneAt = "2026-01-02T00:00:00Z"; // a done task's record no longer guards the body (drift reports it)
    fs.writeFileSync(lf, JSON.stringify(L, null, 2) + "\n");
    assertSilent(pre(root, "Write", { file_path: f, content: IMPLEMENTED }, "hitl:implementer"));
  });

  test("locked test: denied for main, allowed for test-author", async () => {
    const { root } = await mkProject();
    const inp = { file_path: path.join(root, "tests/svc.test.ts"), old_string: `createUser("a@x.io");`, new_string: `createUser("b@x.io");` };
    assertDeny(pre(root, "Edit", inp), /Locked test/);
    assertSilent(pre(root, "Edit", inp, "hitl:test-author"));
  });

  test("implementer: signature/doc change denied, body change allowed, tests denied", async () => {
    const { root } = await mkProject();
    const f = path.join(root, "src/svc.ts");
    assertDeny(pre(root, "Edit", { file_path: f, old_string: "createUser(email: string)", new_string: "createUser(email: string, role: string)" }, "hitl:implementer"), /Locked contract/);
    assertDeny(pre(root, "Edit", { file_path: f, old_string: "rejects duplicates.", new_string: "allows duplicates." }, "hitl:implementer"), /Locked contract/);
    assertSilent(pre(root, "Write", { file_path: f, content: IMPLEMENTED }, "hitl:implementer"));
    assertDeny(pre(root, "Write", { file_path: path.join(root, "tests/other.test.ts"), content: "x" }, "hitl:implementer"), /implementer never edits tests/);
    // main may change a locked signature (warned in PostToolUse)
    assertSilent(pre(root, "Edit", { file_path: f, old_string: "createUser(email: string)", new_string: "createUser(email: string, role: string)" }));
    // parse failure of the new content → allow
    assertSilent(pre(root, "Write", { file_path: f, content: FILES["src/svc.ts"] + "\nSYNTAX_ERROR {{{\n" + (REAL ? "export function (" : "") }, "hitl:implementer"));
  });

  test("0.25 test support (@impl test-author): the test-author edits it; the implementer never; once locked with the tests, nobody else", async () => {
    const { root, api } = await mkProject();
    const support = (name) => `/**
 * A mailer that records every message it is asked to send.
 * @task QT-T1 @impl test-author @status skeleton @prio 3
 * @concurrency none
 */
export function ${name}(): string[] {
  return [];
}
`;
    fs.writeFileSync(path.join(root, "tests/support.ts"), support("fakeMailer"));
    fs.writeFileSync(path.join(root, "src/fake.ts"), support("fakeClock"));
    await api.updateIndex(root, null, { full: true });
    const index = await api.readIndex(root);
    const lockFile = path.join(root, ".hitl/index/skeleton.lock.json");
    const L = JSON.parse(fs.readFileSync(lockFile, "utf8"));
    const entry = (S, extra = {}) => ({ task: "QT-T1", impl: "test-author", signature: S.signature, intent: S.intent, todos: [], sigHash: S.sigHash, intentHash: S.intentHash, todoHash: S.todoHash, approvedAt: "x", approvedBy: "human", ...extra });
    const sup = Object.values(index.symbols).find((s) => s.file === "tests/support.ts" && /fakeMailer$/.test(s.name));
    const clk = Object.values(index.symbols).find((s) => s.file === "src/fake.ts" && /fakeClock$/.test(s.name));
    assert.ok(sup && clk, "support symbols indexed");
    L.symbols[sup.id] = entry(sup);
    L.symbols[clk.id] = entry(clk);
    fs.writeFileSync(lockFile, JSON.stringify(L, null, 2) + "\n");
    const body = (f) => ({ file_path: path.join(root, f), old_string: "return [];", new_string: "return [\"sent\"];" });
    // skeleton locked, body not locked yet: the test-author and the main thread may write it; the implementer never
    assertSilent(pre(root, "Edit", body("tests/support.ts"), "hitl:test-author"));
    assertSilent(pre(root, "Edit", body("tests/support.ts")));
    assertDeny(pre(root, "Edit", body("tests/support.ts"), "hitl:implementer"), /implementer never edits tests/);
    // outside the test globs (approvable with an IMPL_OWNER_FILE warning, e.g. a Rust #[cfg(test)] module in src/lib.rs):
    // the path rule does not apply, the tag rule still denies the implementer
    assertDeny(pre(root, "Edit", body("src/fake.ts"), "hitl:implementer"), /fakeClock is @impl test-author \(test support\): the test-author writes it in \/hitl:test/);
    assertSilent(pre(root, "Edit", body("src/fake.ts")));
    // the tag alone decides, before any lock entry exists for the symbol
    fs.writeFileSync(path.join(root, "src/draft.ts"), support("fakeQueue"));
    assertDeny(pre(root, "Edit", body("src/draft.ts"), "hitl:implementer"), /fakeQueue is @impl test-author \(test support\)/);
    // locked with the tests (lock.symbols[id].support): only the test-author changes the body
    L.symbols[sup.id] = entry(sup, { support: { task: "QT-T1", bodyHash: sup.bodyHash, lockedAt: "x", lockedBy: "human" } });
    L.symbols[clk.id] = entry(clk, { support: { task: "QT-T1", bodyHash: clk.bodyHash, lockedAt: "x", lockedBy: "human" } });
    fs.writeFileSync(lockFile, JSON.stringify(L, null, 2) + "\n");
    assertDeny(pre(root, "Edit", body("tests/support.ts")), /Locked test support fakeMailer; it changes only via \/hitl:test \+ \/hitl:approve <T> tests/);
    assertDeny(pre(root, "Edit", body("src/fake.ts")), /Locked test support fakeClock/);
    assertSilent(pre(root, "Edit", body("tests/support.ts"), "hitl:test-author"));
    // the docstring of a locked support symbol stays editable by the main thread (e.g. /hitl:tidy); the body does not
    assertSilent(pre(root, "Edit", { file_path: path.join(root, "tests/support.ts"), old_string: "records every message", new_string: "keeps every message" }));
  });

  test("0.12: implementer body edits are denied while the task's change waits for another change; allowed once it is archived", async () => {
    const { root } = await mkProject();
    const lf = path.join(root, ".hitl/index/skeleton.lock.json");
    const L = JSON.parse(fs.readFileSync(lf, "utf8"));
    L.tasks["QT-T1"].file = ".hitl/changes/feat-x/tasks.md";
    fs.writeFileSync(lf, JSON.stringify(L, null, 2) + "\n");
    const prop = (id) => `# ${id}\n> change: ${id} | status: draft | created: 2026-11-06 | updated: 2026-11-06\n\n## Why\nx\n`;
    for (const id of ["feat-x", "feat-b"]) { fs.mkdirSync(path.join(root, ".hitl/changes", id), { recursive: true }); fs.writeFileSync(path.join(root, ".hitl/changes", id, "proposal.md"), prop(id)); }
    fs.writeFileSync(path.join(root, ".hitl/changes/feat-x/notes.md"), "# Notes — feat-x\n\n## N-1 wait\n- kind: order\n- source: feat-b\n- refs: none\n- status: open\n- from: x · 2026-11-06\n");
    const f = path.join(root, "src/svc.ts");
    assertDeny(pre(root, "Write", { file_path: f, content: IMPLEMENTED }, "hitl:implementer"), /QT-T1 belongs to feat-x, which is blocked: _Waits:_ feat-x waits for feat-b \(N-1\)/);
    assertSilent(pre(root, "Write", { file_path: f, content: IMPLEMENTED }), "main is not the implementer");
    fs.mkdirSync(path.join(root, ".hitl/archive"), { recursive: true });
    fs.renameSync(path.join(root, ".hitl/changes/feat-b"), path.join(root, ".hitl/archive/2026-11-06-feat-b"));
    assertSilent(pre(root, "Write", { file_path: f, content: IMPLEMENTED }, "hitl:implementer"));
  });

  test("0.17: implementer body edits are denied while an open amend brief touches the task; untouched or approved → allowed", async () => {
    const { root } = await mkProject();
    const lf = path.join(root, ".hitl/index/skeleton.lock.json");
    const L = JSON.parse(fs.readFileSync(lf, "utf8"));
    L.tasks["QT-T1"].file = ".hitl/changes/feat-x/tasks.md";
    fs.writeFileSync(lf, JSON.stringify(L, null, 2) + "\n");
    const dir = path.join(root, ".hitl/changes/feat-x");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "proposal.md"), "# X\n> change: feat-x | key: QT | status: approved | created: 2026-11-20 | updated: 2026-11-20\n\n## Why\nx\n");
    fs.writeFileSync(path.join(dir, "tasks.md"), "# X Tasks\n\n← Change: feat-x\n\n> status: approved\n\n## QT-T1 Register\n\n- prio: P1 | risk: high | impl: agent | blocked-by: none | status: red\n\n### Acceptance criteria\n\n- [ ] QT-T1.AC1 Given x When y Then z\n");
    const brief = (refs, status) => `# Amend brief — feat-x · QT-A1\n\n> change: feat-x | key: QT | kind: amend | amend: QT-A1 | from: none | refs: ${refs} | transition: — | skill: plan | status: ${status} | round: 1 | updated: 2026-11-20\n`;
    const bf = path.join(dir, "amend-QT-A1-brief.md");
    const f = path.join(root, "src/svc.ts");
    fs.writeFileSync(bf, brief("QT-T1.AC1", "open"));
    assertDeny(pre(root, "Write", { file_path: f, content: IMPLEMENTED }, "hitl:implementer"), /QT-T1 is touched by the open amend brief QT-A1 .*via QT-T1\.AC1.*\/hitl:plan feat-x amend/);
    assertSilent(pre(root, "Write", { file_path: f, content: IMPLEMENTED }), "main is not the implementer");
    fs.writeFileSync(bf, brief("QT-T9", "open"));
    assertSilent(pre(root, "Write", { file_path: f, content: IMPLEMENTED }, "hitl:implementer"), "untouched task goes on");
    fs.writeFileSync(bf, brief("QT-T1.AC1", "done"));
    assertSilent(pre(root, "Write", { file_path: f, content: IMPLEMENTED }, "hitl:implementer"), "approved amendment: no hold");
  });

  test("test-author isolation: reads, grep, writes", async () => {
    const { root } = await mkProject();
    const TA = "hitl:test-author";
    assertDeny(pre(root, "Read", { file_path: path.join(root, "src/svc.ts") }, TA), /contract pack/);
    assertSilent(pre(root, "Read", { file_path: path.join(root, "tests/svc.test.ts") }, TA));
    assertSilent(pre(root, "Read", { file_path: path.join(root, ".hitl/index/contracts/QT-T1.md") }, TA));
    assertSilent(pre(root, "Read", { file_path: path.join(root, ".hitl/tasks/feat-x.md") }, TA));
    assertSilent(pre(root, "Read", { file_path: path.join(root, "package.json") }, TA));
    // plugin files outside the project (templates, references) stay readable
    assertSilent(pre(root, "Read", { file_path: path.join(PLUGIN, "shared/templates/skeleton-ts.md") }, TA));
    assertSilent(pre(root, "Read", { file_path: path.join(PLUGIN, "scripts/hooks/common.mjs") }, TA));
    assertDeny(pre(root, "Grep", { pattern: "createUser" }, TA), /contract pack/);
    assertDeny(pre(root, "Grep", { pattern: "createUser", path: path.join(root, "src") }, TA), /contract pack/);
    assertDeny(pre(root, "Grep", { pattern: "createUser", path: root }, TA), /contract pack/);
    assertSilent(pre(root, "Grep", { pattern: "createUser", path: path.join(root, "tests") }, TA));
    assertSilent(pre(root, "Glob", { pattern: "**/*.ts" }, TA));
    assertDeny(pre(root, "Write", { file_path: path.join(root, "src/x.ts"), content: "x" }, TA), /only test files/);
    assertSilent(pre(root, "Write", { file_path: path.join(root, "tests/new.test.ts"), content: "x" }, TA));
    // non-hitl subagents are not restricted by role rules
    assertSilent(pre(root, "Read", { file_path: path.join(root, "src/svc.ts") }, "other-plugin:test-author"));
  });

  test("testAuthorMayRead: outside the project and non-code files are allowed; code bodies stay denied", async () => {
    const { root } = await mkProject();
    const TA = "hitl:test-author";
    const read = (abs) => pre(root, "Read", { file_path: abs }, TA);
    const grepFile = (abs) => pre(root, "Grep", { pattern: "x", path: abs }, TA);
    const outside = path.join(TMP, `outside${projN}`);
    fs.mkdirSync(outside, { recursive: true });
    for (const f of ["impl.ts", "notes.md"]) fs.writeFileSync(path.join(outside, f), "export const x = 1;\n");
    for (const [rel, c] of [["src/README.md", "# repo\n"], ["src/data.json", "{}\n"], ["config/app.yaml", "a: 1\n"], ["src/deep/impl.ts", "export const y = 2;\n"]]) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), c);
    }
    // rel === null: anything outside the project, code included, and a path that climbs out of it
    assertSilent(read(path.join(outside, "impl.ts")));
    assertSilent(read(path.join(outside, "notes.md")));
    assertSilent(read(path.join(root, "..", path.basename(outside), "impl.ts")));
    assertSilent(grepFile(path.join(outside, "impl.ts")));
    // non-code files inside the project, also next to code
    for (const rel of ["src/README.md", "src/data.json", "config/app.yaml", "package.json", ".hitl/docs/PATTERNS-CONVENTIONS.md"]) {
      assertSilent(read(path.join(root, rel)));
    }
    assertSilent(grepFile(path.join(root, "src/README.md")));
    // implementation code bodies: denied for Read and for a Grep on the file; the project root itself too
    for (const rel of ["src/svc.ts", "src/repo.ts", "src/ctrl.ts", "src/deep/impl.ts"]) {
      assertDeny(read(path.join(root, rel)), /contract pack/);
      assertDeny(grepFile(path.join(root, rel)), /contract pack/);
    }
    assertDeny(read(root), /contract pack/);
  });

  test("Bash allowlists for test-author and reviewer", async () => {
    const { root } = await mkProject();
    const TA = "hitl:test-author", RV = "hitl:reviewer";
    assertSilent(pre(root, "Bash", { command: "hitl-index test --task QT-T1 --json" }, TA));
    assertSilent(pre(root, "Bash", { command: `node "/p/scripts/hitl-index.mjs" context QT-T1 --contract` }, TA));
    assertDeny(pre(root, "Bash", { command: "hitl-index test --task QT-T1; cat src/svc.ts" }, TA), /test-author may run only/);
    assertDeny(pre(root, "Bash", { command: "cat src/svc.ts" }, TA));
    assertDeny(pre(root, "Bash", { command: "hitl-index test $(cat src/svc.ts)" }, TA));
    assertDeny(pre(root, "Bash", { command: "hitl-index drift" }, TA));
    assertSilent(pre(root, "Bash", { command: "git diff HEAD~1 -- src" }, RV));
    assertSilent(pre(root, "Bash", { command: "hitl-index drift --task QT-T1 --json" }, RV));
    assertDeny(pre(root, "Bash", { command: "git diff > out.txt" }, RV), /reviewer may run only/);
    // B7: `git -C <path> [--no-pager] diff|log|show|blame` is a natural reviewer form
    assertSilent(pre(root, "Bash", { command: "git -C /abs/proj diff HEAD -- src" }, RV));
    assertSilent(pre(root, "Bash", { command: "git -C . --no-pager log -3" }, RV));
    assertDeny(pre(root, "Bash", { command: "git -C . push" }, RV), /reviewer may run only/);
    assertDeny(pre(root, "Bash", { command: "git -C . diff | tee x" }, RV), /reviewer may run only/);
    assertDeny(pre(root, "Bash", { command: "rm -rf src" }, "hitl:finding-verifier"));
    assertSilent(pre(root, "Write", { file_path: path.join(root, ".hitl/reviews/QT-T1/findings-contract.json"), content: "{}" }, RV));
    assertDeny(pre(root, "Write", { file_path: path.join(root, "src/svc.ts"), content: "x" }, RV), /reviews/);
  });

  test("spec-scout / spec-reviewer: one scratch file each, read-only CLI, reviewer reads only .hitl/", async () => {
    const { root } = await mkProject();
    const SC = "hitl:spec-scout", SR = "hitl:spec-reviewer";
    const W = (rel, agent) => pre(root, "Write", { file_path: path.join(root, rel), content: "{}" }, agent);
    assertSilent(W(".hitl/changes/feat-x/.scout.json", SC));
    assertSilent(W(".hitl/changes/feat-x/.spec-review.json", SR));
    assertDeny(W(".hitl/changes/feat-x/.spec-review.json", SC), /spec-scout may write only/);
    assertDeny(W(".hitl/changes/feat-x/proposal.md", SC), /spec-scout may write only/);
    assertDeny(W(".hitl/changes/feat-x/specs/accounts/spec.md", SR), /spec-reviewer may write only/);
    assertDeny(W(".hitl/changes/feat-x/.scout.json", SR), /spec-reviewer may write only/);
    assertDeny(W("src/svc.ts", SC), /spec-scout may write only/);
    assertDeny(W(".hitl/specs/accounts/spec.md", SR), /Living specs/);
    assertSilent(pre(root, "Bash", { command: "hitl-index spec list --json" }, SC));
    assertSilent(pre(root, "Bash", { command: "hitl-index spec show ACC-R1 --change feat-x --json" }, SC));
    assertSilent(pre(root, "Bash", { command: `node "/p/scripts/hitl-index.mjs" change --json` }, SC));
    assertSilent(pre(root, "Bash", { command: "hitl-index context src/svc.ts --json" }, SC));
    assertDeny(pre(root, "Bash", { command: "hitl-index spec validate feat-x --json" }, SC), /spec-scout may run only/);
    assertDeny(pre(root, "Bash", { command: "hitl-index spec merge feat-x" }, SC), /spec-scout may run only/);
    assertDeny(pre(root, "Bash", { command: "hitl-index spec list --json > x.json" }, SC), /spec-scout may run only/);
    assertSilent(pre(root, "Bash", { command: "hitl-index spec validate feat-x --json" }, SR));
    assertDeny(pre(root, "Bash", { command: "hitl-index spec archive feat-x" }, SR), /spec-reviewer may run only/);
    assertDeny(pre(root, "Bash", { command: "cat src/svc.ts" }, SR), /spec-reviewer may run only/);
    // 0.13.1 /hitl:overlap: the overlap verdict goes to the inbox; the reviewer never runs `overlap --review` itself
    assertSilent(W(".hitl/.inbox/overlap-review.json", SR));
    assertDeny(W(".hitl/.inbox/route.json", SR), /spec-reviewer may write only/);
    assertDeny(W(".hitl/.inbox/overlap-review.json", SC), /spec-scout may write only/);
    assertSilent(pre(root, "Bash", { command: "hitl-index overlap feat-x --with feat-y,feat-z --json" }, SR));
    assertDeny(pre(root, "Bash", { command: "hitl-index overlap feat-x --with feat-y --review --json" }, SR), /spec-reviewer may run only/);
    // reads: the scout reads code; the reviewer reads only .hitl/ (plus files outside the project)
    assertSilent(pre(root, "Read", { file_path: path.join(root, "src/svc.ts") }, SC));
    assertSilent(pre(root, "Read", { file_path: path.join(root, ".hitl/changes/feat-x/proposal.md") }, SR));
    assertSilent(pre(root, "Read", { file_path: path.join(PLUGIN, "shared/formats/requirement-quality.md") }, SR));
    assertDeny(pre(root, "Read", { file_path: path.join(root, "src/svc.ts") }, SR), /spec-reviewer reads only/);
    assertDeny(pre(root, "Grep", { pattern: "x" }, SR), /Grep needs a path/);
    assertSilent(pre(root, "Grep", { pattern: "x", path: path.join(root, ".hitl/changes") }, SR));
  });

  test("0.20 spec-scout reads git history (an archive branch): read-only git subcommands only", async () => {
    const { root } = await mkProject();
    const SC = "hitl:spec-scout";
    for (const command of ["git show archive/feat-a:.hitl/archive/2026-01-01-feat-a/proposal.md", "git -C /repo --no-pager log --oneline archive/feat-a -- src",
      "git diff main archive/feat-a -- src/a.ts", "git ls-tree -r --name-only archive/feat-a", "git cat-file -p archive/feat-a:README.md",
      "git rev-parse --verify archive/feat-a", "git branch --list 'archive/*'", "git branch -l -a"])
      assertSilent(pre(root, "Bash", { command }, SC));
    for (const command of ["git checkout archive/feat-a", "git commit -m x", "git branch archive/new", "git branch --list -D archive/feat-a", "git branch -l -m a b",
      "git diff --output=/tmp/x main", "git log --ext-diff -p", "git cat-file blob HEAD:x", "git -c core.pager=sh log", "git show HEAD:x > /tmp/x",
      "git show HEAD:x | head", "git log; rm -rf src", "git stash", "git reset --hard"])
      assertDeny(pre(root, "Bash", { command }, SC), /spec-scout may run only/);
    // other read-only agents keep their own lists
    assertDeny(pre(root, "Bash", { command: "git show HEAD:x" }, "hitl:spec-reviewer"), /spec-reviewer may run only/);
  });

  test("work-router (0.11): writes only .hitl/.inbox/route.json, runs only read-only CLI, reads anything", async () => {
    const { root } = await mkProject();
    const WR = "hitl:work-router";
    const W = (rel) => pre(root, "Write", { file_path: path.join(root, rel), content: "{}" }, WR);
    assertSilent(W(".hitl/.inbox/route.json"));
    assertDeny(W(".hitl/.inbox/tickets-push.json"), /work-router may write only/);
    assertDeny(W(".hitl/changes/feat-x/.scout.json"), /work-router may write only/);
    assertDeny(W("src/svc.ts"), /work-router may write only/);
    assertDeny(pre(root, "Edit", { file_path: path.join(root, ".hitl/changes/feat-x/proposal.md"), old_string: "a", new_string: "b" }, WR), /work-router may write only/);
    for (const command of ["hitl-index change --json", "hitl-index status --brief", "hitl-index spec list --json", "hitl-index spec show ACC-R1 --change feat-x --json",
      "hitl-index context UserService.createUser --json", `node "/p/scripts/hitl-index.mjs" change --json`])
      assertSilent(pre(root, "Bash", { command }, WR));
    for (const command of ["hitl-index status --sync-tags", "hitl-index context QT-T1 --out x.md", "hitl-index context QT-T1 --out=x.md", "hitl-index spec validate feat-x",
      "hitl-index note add --change feat-x --kind spec --text x", "hitl-index route --json", "hitl-index change --json > x", "cat src/svc.ts", "hitl-index change --json && rm -rf src"])
      assertDeny(pre(root, "Bash", { command }, WR), /work-router may run only/);
    assertSilent(pre(root, "Read", { file_path: path.join(root, "src/svc.ts") }, WR));
    assertSilent(pre(root, "Grep", { pattern: "createUser" }, WR));
  });

  test("prose-reader (0.26): reads only the files under review and the glossary, writes only its findings, runs nothing", async () => {
    const { root } = await mkProject();
    const PR = "hitl:prose-reader";
    const R = (rel) => pre(root, "Read", { file_path: path.join(root, rel) }, PR);
    for (const rel of [".hitl/changes/feat-x/plan-brief.md", ".hitl/changes/feat-x/design-brief.md", ".hitl/changes/feat-x/proposal.md",
      ".hitl/changes/feat-x/design.md", ".hitl/changes/feat-x/glossary.md", ".hitl/specs/GLOSSARY.md", ".hitl/.inbox/prose-review.json"]) assertSilent(R(rel));
    for (const rel of ["src/svc.ts", ".hitl/docs/ARCHITECTURE.md", ".hitl/changes/feat-x/specs/accounts/spec.md", ".hitl/changes/feat-x/.scout.json",
      ".hitl/changes/feat-x/tasks.md", ".hitl/.inbox/prose/feat-x/design.md.before.md"]) assertDeny(R(rel), /prose-reader reads only/);
    assertDeny(pre(root, "Read", { file_path: path.join(PLUGIN, "shared/conventions.md") }, PR), /prose-reader reads only/);
    assertDeny(pre(root, "Grep", { pattern: "x" }, PR), /prose-reader reads only/);
    assertSilent(pre(root, "Write", { file_path: path.join(root, ".hitl/.inbox/prose-review.json"), content: "{}" }, PR));
    assertSilent(pre(root, "Write", { file_path: path.join(root, ".hitl/.inbox/prose-review-3.json"), content: "{}" }, PR));
    assertDeny(pre(root, "Write", { file_path: path.join(root, ".hitl/.inbox/prose-review-x.json"), content: "{}" }, PR), /prose-reader may write only/);
    assertDeny(pre(root, "Write", { file_path: path.join(root, ".hitl/changes/feat-x/plan-brief.md"), content: "x" }, PR), /prose-reader may write only/);
    assertDeny(pre(root, "Edit", { file_path: path.join(root, ".hitl/changes/feat-x/design.md"), old_string: "a", new_string: "b" }, PR), /prose-reader may write only/);
    assertDeny(pre(root, "Bash", { command: "hitl-index spec list --json" }, PR), /prose-reader runs no commands/);
  });

  test("approve token: human-only, consumed once, dry-run and --by auto exempt", async () => {
    const { root } = await mkProject();
    const sid = "tok1";
    const cmd = "hitl-index approve QT-T1 --stage skeleton --by human --json";
    assertDeny(pre(root, "Bash", { command: cmd }, null, sid), /human-only/);
    assertSilent(pre(root, "Bash", { command: "hitl-index approve QT-T1 --by auto" }, null, sid));
    // chaining cannot hide a human approve behind --by auto / --dry-run elsewhere in the line
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T1 --by auto; hitl-index approve QT-T1 --by human" }, null, sid), /human-only/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T1 --by human && echo --dry-run" }, null, sid), /human-only/);
    const ps = hook("prompt-submit.mjs", { session_id: sid, cwd: root, hook_event_name: "UserPromptSubmit", prompt: "/hitl:approve QT-T1 skeleton" });
    assert.equal(ps.code, 0, ps.err);
    assertDeny(pre(root, "Bash", { command: cmd }, "hitl:implementer", sid), /human-only/); // subagents never
    assertSilent(pre(root, "Bash", { command: cmd + " --dry-run" }, null, sid)); // does not consume
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T2 --by human" }, null, sid), /token is for QT-T1/);
    assertDeny(pre(root, "Bash", { command: cmd + "; echo EXIT=$?" }, null, sid), /alone.*token is kept/); // not consumed
    assertAllow(pre(root, "Bash", { command: cmd }, null, sid)); // consumed + explicit allow (no later permission prompt)
    assertDeny(pre(root, "Bash", { command: cmd }, null, sid), /human-only/);
    // no --by counts as human; expired token denied
    fs.writeFileSync(path.join(root, ".hitl/index/.session/tok1.json"), JSON.stringify({ approveToken: { at: Date.now() - 11 * 60 * 1000, args: "QT-T1" } }));
    assertDeny(pre(root, "Bash", { command: `node /x/scripts/hitl-index.mjs approve QT-T1` }, null, sid), /human-only/);
    // B6: global flags, quoting/escaping and indirect forms cannot slip a human approve past the guard
    for (const c of ["hitl-index --json approve QT-T1 --by human", "hitl-index --root . approve QT-T1", "hitl-index 'approve' QT-T1",
      "hitl-index \\approve QT-T1", "h=hitl-index; $h approve QT-T1", "eval hitl-index approve QT-T1", "sh -c 'hitl-index approve QT-T1'",
      `node "/x/scripts/hitl-index.mjs" --json approve QT-T1 --by human`])
      assertDeny(pre(root, "Bash", { command: c }, null, "b6"), /human-only|literally/);
    for (const c of ["hitl-index --json approve QT-T1 --by auto", "hitl-index approve QT-T1 --dry-run", "hitl-index review-decide QT-T1 F-1 --note 'approve it'", "git commit -m 'approve'"])
      assertSilent(pre(root, "Bash", { command: c }, null, "b6"));
    // a non-approve prompt (e.g. a background task notification) issues no token
    hook("prompt-submit.mjs", { session_id: "tok2", cwd: root, hook_event_name: "UserPromptSubmit", prompt: "<task-notification> /hitl:approve QT-T1" });
    assertDeny(pre(root, "Bash", { command: cmd }, null, "tok2"), /human-only/);
  });

  test("0.9 --ack: human approvals only, and only the note ids the user typed", async () => {
    const { root } = await mkProject();
    const prompt = (p, s) => { const r = hook("prompt-submit.mjs", { session_id: s, cwd: root, hook_event_name: "UserPromptSubmit", prompt: p }); assert.equal(r.code, 0, r.err); };
    for (const c of ["hitl-index approve QT-T1 --stage tests --by auto --ack N-1", "hitl-index approve QT-T1 --stage tests --by human-override --ack N-1",
      "hitl-index approve QT-T1 --by auto --ack=N-1 --dry-run"])
      assertDeny(pre(root, "Bash", { command: c }, null, "ak0"), /--ack is human-only/);
    prompt("/hitl:approve QT-T1 skeleton", "ak1");
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T1 --stage skeleton --ack N-1 --by human" }, null, "ak1"), /--ack N-1 was not typed by the user.*token is kept/);
    assertAllow(pre(root, "Bash", { command: "hitl-index approve QT-T1 --stage skeleton --by human" }, null, "ak1"));
    prompt("/hitl:approve QT-T1 skeleton --ack N-1,N-3", "ak2");
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T1 --stage skeleton --ack N-1,N-2 --by human" }, null, "ak2"), /--ack N-2 was not typed/);
    assertAllow(pre(root, "Bash", { command: "hitl-index approve QT-T1 --stage skeleton --ack N-1,N-3 --by human --json" }, null, "ak2"));
  });

  test("approve token for a change's intent stage: bound to that change id, --by human only, task tokens do not cross", async () => {
    const { root } = await mkProject();
    const prompt = (p, s) => { const r = hook("prompt-submit.mjs", { session_id: s, cwd: root, hook_event_name: "UserPromptSubmit", prompt: p }); assert.equal(r.code, 0, r.err); };
    const ok = "hitl-index approve --change feat-x --stage intent --by human --json";
    // no token; --by auto / human-override refused for the intent stage in any form (dry run too)
    assertDeny(pre(root, "Bash", { command: ok }, null, "ci0"), /human-only/);
    for (const c of ["hitl-index approve --change feat-x --stage intent --by auto", "hitl-index approve --change feat-x --by auto --dry-run",
      "hitl-index approve --change feat-x --stage intent --by human-override", "hitl-index approve QT-T1 --stage intent --by auto"])
      assertDeny(pre(root, "Bash", { command: c }, null, "ci0"), /Intent re-approval is human-only/);
    prompt("/hitl:approve feat-x intent", "ci0");
    assertDeny(pre(root, "Bash", { command: "hitl-index approve --change feat-x --stage intent --by auto" }, null, "ci0"), /Intent re-approval is human-only/);
    // a task token never authorizes --change; the token is kept on that deny
    prompt("/hitl:approve QT-T1", "ci1");
    assertDeny(pre(root, "Bash", { command: ok }, null, "ci1"), /token is for QT-T1/);
    assertAllow(pre(root, "Bash", { command: "hitl-index approve QT-T1 --by human" }, null, "ci1"));
    // a token typed without a T-id (any one task) does not authorize --change either
    prompt("/hitl:approve", "ci2");
    assertDeny(pre(root, "Bash", { command: ok }, null, "ci2"), /not bound to a change/);
    // the change token: minted bound to the change and stage
    prompt("/hitl:approve feat-x intent a,b", "ci3");
    const sess = JSON.parse(fs.readFileSync(path.join(root, ".hitl/index/.session/ci3.json"), "utf8"));
    assert.equal(sess.approveToken.change, "feat-x"); assert.equal(sess.approveToken.stage, "intent");
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T1 --by human" }, null, "ci3"), /for change feat-x/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve --change feat-y --stage intent --by human" }, null, "ci3"), /for change feat-x/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve --change feat-x --change feat-y --stage intent" }, null, "ci3"), /for change feat-x/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve --change feat-x --by human" }, null, "ci3"), /Run exactly/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T1 --change feat-x --stage intent --by human" }, null, "ci3"), /names a change, not a task/);
    assertDeny(pre(root, "Bash", { command: ok }, "hitl:implementer", "ci3"), /human-only/);
    assertDeny(pre(root, "Bash", { command: ok }, "general-purpose", "ci3"), /human-only/);
    assertDeny(pre(root, "Bash", { command: ok + " && echo ok" }, null, "ci3"), /alone/);
    assertSilent(pre(root, "Bash", { command: "hitl-index approve --change feat-x --stage intent --dry-run" }, null, "ci3")); // preview: no token use
    assertAllow(pre(root, "Bash", { command: "hitl-index approve --change=feat-x --stage=intent --symbols a,b" }, null, "ci3"));
    assertDeny(pre(root, "Bash", { command: ok }, null, "ci3"), /human-only/); // one use
    // "<word> intent" never binds a stage word or a T-id as a change
    prompt("/hitl:approve QT-T1 intent", "ci4");
    assertDeny(pre(root, "Bash", { command: "hitl-index approve --change QT-T1 --stage intent" }, null, "ci4"), /token is for QT-T1/);
  });

  test("approve token for a change's accept stage: bound to (change, accept); intent and task tokens never cross", async () => {
    const { root } = await mkProject();
    const prompt = (p, s) => { const r = hook("prompt-submit.mjs", { session_id: s, cwd: root, hook_event_name: "UserPromptSubmit", prompt: p }); assert.equal(r.code, 0, r.err); };
    const acc = "hitl-index approve --change refactor-x --stage accept --by human --json";
    const int = "hitl-index approve --change refactor-x --stage intent --by human --json";
    assertDeny(pre(root, "Bash", { command: acc }, null, "ca0"), /human-only/);
    for (const c of ["hitl-index approve --change refactor-x --stage accept --by auto", "hitl-index approve --change refactor-x --stage accept --by human-override --dry-run"])
      assertDeny(pre(root, "Bash", { command: c }, null, "ca0"), /Accept is human-only/);
    // an intent token does not authorize accept, nor the reverse (the token is kept on these denies)
    prompt("/hitl:approve refactor-x intent", "ca1");
    assertDeny(pre(root, "Bash", { command: acc }, null, "ca1"), /token is for change refactor-x \(intent\)/);
    assertAllow(pre(root, "Bash", { command: int }, null, "ca1"));
    prompt("/hitl:approve refactor-x accept", "ca2");
    const sess = JSON.parse(fs.readFileSync(path.join(root, ".hitl/index/.session/ca2.json"), "utf8"));
    assert.equal(sess.approveToken.change, "refactor-x"); assert.equal(sess.approveToken.stage, "accept");
    assertDeny(pre(root, "Bash", { command: int }, null, "ca2"), /token is for change refactor-x \(accept\)/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve --change refactor-x --by human" }, null, "ca2"), /Run exactly: hitl-index approve --change refactor-x --stage accept/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T1 --by human" }, null, "ca2"), /for change refactor-x \(accept\)/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve --change refactor-y --stage accept --by human" }, null, "ca2"), /for change refactor-x/);
    assertDeny(pre(root, "Bash", { command: acc }, "hitl:implementer", "ca2"), /human-only/);
    assertSilent(pre(root, "Bash", { command: "hitl-index approve --change refactor-x --stage accept --dry-run" }, null, "ca2"));
    assertAllow(pre(root, "Bash", { command: "hitl-index approve --change=refactor-x --stage=accept --symbols a,b" }, null, "ca2"));
    assertDeny(pre(root, "Bash", { command: acc }, null, "ca2"), /human-only/); // one use
    // a task token authorizes neither change stage
    prompt("/hitl:approve QT-T1", "ca3");
    assertDeny(pre(root, "Bash", { command: acc }, null, "ca3"), /token is for QT-T1/);
  });

  test("0.9 reopen / dismiss / defer tokens: human-only, bound to (change, stage, note, target); no other token crosses", async () => {
    const { root } = await mkProject();
    const prompt = (p, s) => { const r = hook("prompt-submit.mjs", { session_id: s, cwd: root, hook_event_name: "UserPromptSubmit", prompt: p }); assert.equal(r.code, 0, r.err); };
    const reo = "hitl-index approve --change feat-x --stage reopen --by human --json";
    const dis = 'hitl-index approve --change feat-x --stage dismiss --note N-3 --reason "not needed" --by human';
    const dfr = "hitl-index approve --change feat-x --stage defer --note N-3 --to feat-y --by human";
    for (const [c, re] of [[reo, /Reopen is human-only/], [dis, /Dismissing a note is human-only/], [dfr, /Deferring a note is human-only/]]) {
      assertDeny(pre(root, "Bash", { command: c.replace("--by human", "--by auto") }, null, "r0"), re);
      assertDeny(pre(root, "Bash", { command: c.replace("--by human", "--by human-override") + " --dry-run" }, null, "r0"), re);
      assertDeny(pre(root, "Bash", { command: c }, null, "r0"), /human-only/); // no token
      assertDeny(pre(root, "Bash", { command: c }, "hitl:implementer", "r0"), /human-only/);
    }
    // a reopen token: only reopen of that change; intent/accept/task/dismiss never cross
    prompt("/hitl:approve feat-x reopen", "r1");
    for (const c of ["hitl-index approve --change feat-x --stage intent --by human", "hitl-index approve --change feat-x --stage accept --by human", dis, "hitl-index approve QT-T1 --by human"])
      assertDeny(pre(root, "Bash", { command: c }, null, "r1"), /token is for change feat-x \(reopen\)/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve --change feat-y --stage reopen --by human" }, null, "r1"), /for change feat-x/);
    assertAllow(pre(root, "Bash", { command: reo }, null, "r1"));
    prompt("/hitl:approve feat-x reopen N-4", "r2");
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, ".hitl/index/.session/r2.json"), "utf8")).approveToken.stage, "reopen");
    assertDeny(pre(root, "Bash", { command: reo.replace("--by", "--note N-5 --by") }, null, "r2"), /reopen N-4/);
    assertAllow(pre(root, "Bash", { command: reo.replace("--by", "--note N-4 --by") }, null, "r2"));
    // intent/accept/task tokens never authorize reopen
    for (const p of ["/hitl:approve feat-x intent", "/hitl:approve feat-x accept", "/hitl:approve QT-T1"]) {
      prompt(p, "r3");
      assertDeny(pre(root, "Bash", { command: reo }, null, "r3"), /token is (for change feat-x \((intent|accept)\)|for QT-T1)/);
    }
    // dismiss/defer: bound to the typed note (and target)
    prompt("/hitl:approve feat-x dismiss N-3 the security review dropped it", "r4");
    assertDeny(pre(root, "Bash", { command: dis.replace("N-3", "N-2") }, null, "r4"), /dismiss N-3/);
    assertDeny(pre(root, "Bash", { command: dfr }, null, "r4"), /Run exactly/);
    assertAllow(pre(root, "Bash", { command: dis }, null, "r4"));
    prompt("/hitl:approve feat-x dismiss", "r5");
    assertDeny(pre(root, "Bash", { command: dis }, null, "r5"), /no note id typed/);
    prompt("/hitl:approve feat-x defer N-3 feat-y", "r6");
    assertDeny(pre(root, "Bash", { command: dfr.replace("--to feat-y", "--to feat-z") }, null, "r6"), /defers N-3 to feat-y/);
    assertAllow(pre(root, "Bash", { command: dfr }, null, "r6"));
  });

  test("Bash backstop: a shell write to a protected hitl file is denied (any role); reads, data heredocs and hitl-index runs pass", async () => {
    const { root } = await mkProject();
    const N = ".hitl/changes/feat-x/notes.md";
    const deny = [
      [`sed -i 's/open/dismissed/' ${N}`, /notes\.md \(sed -i\).*Notes are written only by hitl-index/],
      [`sed -E -i.bak 's/a/b/' src/a.ts ${N}`, /sed -i/],
      [`echo "- status: dismissed" >> ${N}`, /\(redirect\)/],
      [`cat /tmp/x > "${root}/${N}"`, /redirect/],
      [`hitl-index status --json > .hitl/index/skeleton.lock.json`, /skeleton\.lock\.json \(redirect\)/],
      [`printf x 2>&1 | tee -a ${N}`, /\(tee\)/],
      [`cp /tmp/lock.json .hitl/index/skeleton.lock.json`, /\(cp\)/],
      [`mv ${N} /tmp/notes.bak`, /\(mv\)/],
      [`rm -f .hitl/index/state.json`, /\(rm\)/],
      [`rm -rf .hitl/index`, /\.hitl\/index \(rm\)/],
      [`perl -pi -e 's/a/b/' .hitl/specs/accounts/spec.md`, /perl -i.*Living specs/],
      [`git checkout -- ${N}`, /git checkout/],
      [`truncate -s 0 .hitl/docs/CODEBASE-MAP.md`, /CODEBASE-MAP/],
      [`echo '{"approveToken":{"at":1}}' > .hitl/index/.session/s1.json`, /redirect/],
      [`python3 -c "open('${N}','a').write('x')"`, /inline script/],
      [`node -e "require('fs').writeFileSync('.hitl/index/skeleton.lock.json', '{}')"`, /inline script/],
      [`python3 - <<'EOF'\np='${N}'\ns=open(p).read()\nopen(p,'w').write(s.replace('open','dismissed'))\nEOF`, /inline script/],
      [`bash <<'EOF'\nrm .hitl/index/state.json\nEOF`, /\(rm\)/],
      [`cat > ${N} <<'EOF'\n## N-1 x\nEOF`, /redirect/],
      [`cd /tmp && sed -i s/a/b/ ${root}/.hitl/archive/2026-01-01-feat-a/proposal.md`, /Archived changes are frozen/],
    ];
    for (const [c, re] of deny) assertDeny(pre(root, "Bash", { command: c }, null, "g1"), re);
    assertDeny(pre(root, "Bash", { command: `sed -i 's/a/b/' ${N}` }, "hitl:implementer", "g1"), /sed -i/);
    const pass = [
      `cat ${N}`, `grep -n "status:" ${N}`, `jq '.symbols | length' .hitl/index/skeleton.lock.json`, `head -40 ${N} | grep N-`,
      `sed -n 1,20p ${N}`, `git diff -- ${N}`, `git log -p .hitl/index/skeleton.lock.json`, `git show HEAD:${N}`,
      `cat ${N} > /tmp/notes.copy`, `cp ${N} /tmp/notes.copy`, `grep x ${N} 2>/dev/null >&2`,
      `hitl-index note apply --change feat-x N-2 --impact ACC-R1=behaviour`, `node /p/scripts/hitl-index.mjs context QT-T1 --out .hitl/index/contracts/QT-T1.md`,
      `hitl-index context QT-T1 --out .hitl/index/contracts/QT-T1.md && cat .hitl/index/contracts/QT-T1.md`,
      `sed -i 's/a/b/' src/a.ts`, `echo hi > .hitl/.inbox/route.json`, `cat > .hitl/changes/feat-x/proposal.md <<'EOF'\nx\nEOF`,
      `cat > /tmp/notes.txt <<'EOF'\necho x > ${N}\nrm -rf .hitl/index\nEOF`,
      `cp .hitl/archive/2026-01-01-feat-a/tasks.md /tmp/t.md`, `python3 -c "print(open('${N}').read())"`,
    ];
    for (const c of pass) assertSilent(pre(root, "Bash", { command: c }, null, "g2"));
    // 0.20: a protected path named only as text (a quoted string, a commit message, a comment, an input redirect) is no
    // write; a command substitution inside double quotes still runs
    const A = ".hitl/archive/2026-01-01-feat-a";
    for (const c of [`grep -n "x > ${A}/proposal.md" README.md`, `git commit -m "docs: notes -> ${A}/notes.md"`, `echo "a" # > ${A}/x`,
      `tee /tmp/log.txt < ${A}/proposal.md`, `cp src/a.ts /tmp/b # ${A}`, `git checkout main -- src/a.ts  # ${A}`, "git commit -m 'run `cat > " + A + "/x` later'",
      `git show archive/feat-a:${A}/proposal.md | head -50`, `ls ${A} 2>/dev/null || echo none`, `wc -l < ${A}/proposal.md`])
      assertSilent(pre(root, "Bash", { command: c }, null, "g2"));
    for (const [c, re] of [[`echo "$(cat /tmp/x > ${A}/y)"`, /redirect/], ["echo `rm " + A + "/y`", /\(rm\)/], [`printf x >| ${A}/y`, /redirect/],
      [`printf x &> ${A}/y`, /redirect/], [`tee -a ${A}/y < /tmp/in`, /\(tee\)/], [`echo x | tee ${A}/y # note`, /\(tee\)/]])
      assertDeny(pre(root, "Bash", { command: c }, null, "g1"), re);
    // outside a hitl project the guard stays quiet (e.g. a plugin's own fixtures)
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-plain-"));
    assertSilent(pre(plain, "Bash", { command: `sed -i s/a/b/ ${N}` }, null, "g3"));
  });

  test("override token: /hitl:implement <T> --lane fast → --by human-override for that task only, multi-use, main thread", async () => {
    const { root } = await mkProject();
    const sid = "ov1";
    const prompt = (p, s = sid) => { const r = hook("prompt-submit.mjs", { session_id: s, cwd: root, hook_event_name: "UserPromptSubmit", prompt: p }); assert.equal(r.code, 0, r.err); };
    const ov = (T, stage = "skeleton") => `hitl-index approve ${T} --stage ${stage} --by human-override --json`;
    assertDeny(pre(root, "Bash", { command: ov("QT-T1") }, null, sid), /override is human-only/);
    prompt("/hitl:implement QT-T1"); // no --lane fast → no token
    assertDeny(pre(root, "Bash", { command: ov("QT-T1") }, null, sid), /override is human-only/);
    prompt("/hitl:implement QT-T1 --lane fast");
    // the approve token is not an override token and vice versa
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T1 --by human" }, null, sid), /human-only: type \/hitl:approve/);
    assertDeny(pre(root, "Bash", { command: ov("QT-T1") }, "hitl:implementer", sid), /override is human-only/);
    assertDeny(pre(root, "Bash", { command: ov("QT-T2") }, null, sid), /covers QT-T1/);
    assertDeny(pre(root, "Bash", { command: ov("QT-T1", "done") }, null, sid), /explicit --stage skeleton\|tests/);
    assertDeny(pre(root, "Bash", { command: "hitl-index approve QT-T1 --by human-override" }, null, sid), /explicit --stage/);
    assertDeny(pre(root, "Bash", { command: ov("QT-T1") + " && echo ok" }, null, sid), /alone/);
    assertDeny(pre(root, "Bash", { command: `hitl-index approve QT-T1 --by auto; ${ov("QT-T1")}` }, null, sid), /alone/);
    assertAllow(pre(root, "Bash", { command: ov("QT-T1") }, null, sid));
    assertAllow(pre(root, "Bash", { command: ov("QT-T1", "tests") }, null, sid)); // not one-use within the run
    assertAllow(pre(root, "Bash", { command: `node /x/scripts/hitl-index.mjs approve QT-T1 tests --by=human-override` }, null, sid));
    // a plain reply at a gate keeps it; any other slash command ends the run
    prompt("done");
    assertAllow(pre(root, "Bash", { command: ov("QT-T1", "tests") }, null, sid));
    prompt("/hitl:review QT-T1");
    assertDeny(pre(root, "Bash", { command: ov("QT-T1", "tests") }, null, sid), /override is human-only/);
    // expired
    prompt("/hitl:implement QT-T1 --lane fast");
    const f = path.join(root, ".hitl/index/.session/ov1.json");
    const sess = JSON.parse(fs.readFileSync(f, "utf8"));
    assert.deepEqual(sess.overrideToken.tasks, ["QT-T1"]);
    sess.overrideToken.at = Date.now() - 4 * 60 * 60 * 1000; fs.writeFileSync(f, JSON.stringify(sess));
    assertDeny(pre(root, "Bash", { command: ov("QT-T1") }, null, sid), /override is human-only/);
    if (!REAL) return;
    // feature run: token bound to the tasks of that file
    fs.writeFileSync(path.join(root, ".hitl/tasks/feat-x.md"), ["# X Tasks", "← Planning: .hitl/planning/feat-x.md", "",
      "## QT-T1 One", "- prio: P1 | risk: high (security) | impl: agent | blocked-by: none | status: todo", "",
      "## QT-T2 Two", "- prio: P2 | risk: high | impl: agent | blocked-by: QT-T1 | status: todo", ""].join("\n"));
    fs.writeFileSync(path.join(root, ".hitl/tasks/other.md"), ["# O", "", "## QT-T3 Three", "- prio: P1 | risk: high | impl: agent | blocked-by: none | status: todo", ""].join("\n"));
    prompt("/hitl:implement --feature .hitl/planning/feat-x.md --lane fast", "ov2");
    assertAllow(pre(root, "Bash", { command: ov("QT-T2") }, null, "ov2"));
    assertDeny(pre(root, "Bash", { command: ov("QT-T3") }, null, "ov2"), /feature feat-x \(QT-T1, QT-T2\)/);
    prompt("/hitl:implement --feature nope --lane fast", "ov3"); // unresolvable → no token
    assertDeny(pre(root, "Bash", { command: ov("QT-T1") }, null, "ov3"), /override is human-only/);
  });

  test("feature summary report is generated (agents cannot write it)", async () => {
    const { root } = await mkProject();
    assertDeny(pre(root, "Write", { file_path: path.join(root, ".hitl/reviews/feature-feat-x.md"), content: "x" }), /Generated/);
  });

  test("post-edit: SIG_CHANGED with affected callers as additionalContext; silent when clean", async () => {
    const { root } = await mkProject();
    const f = path.join(root, "src/svc.ts");
    // a clean body edit by implementer → no output
    fs.writeFileSync(f, IMPLEMENTED);
    const ok = hook("post-edit.mjs", { session_id: "pe", cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: f, content: IMPLEMENTED }, agent_type: "hitl:implementer", agent_id: "a1" });
    assertSilent(ok);
    const sess = JSON.parse(fs.readFileSync(path.join(root, ".hitl/index/.session/pe.json"), "utf8"));
    const ids = Object.keys(sess.touched);
    assert.ok(ids.some((id) => /createUser$/.test(id)));
    const t = sess.touched[ids.find((id) => /createUser$/.test(id))];
    assert.equal(t.beforeStub, true); assert.equal(t.role, "implementer");
    // signature change by main
    fs.writeFileSync(f, IMPLEMENTED.replace("createUser(email: string)", "createUser(email: string, role: string)"));
    const r = hook("post-edit.mjs", { session_id: "pe", cwd: root, hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: f, old_string: "x", new_string: "y" }, tool_response: {} });
    assert.equal(r.code, 0, r.err);
    const o = json(r);
    assert.equal(o.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.match(o.hookSpecificOutput.additionalContext, /SIG_CHANGED/);
    assert.match(o.hookSpecificOutput.additionalContext, /createUser/);
    assert.match(o.hookSpecificOutput.additionalContext, /register/);
    // non-code file → silent
    assertSilent(hook("post-edit.mjs", { session_id: "pe", cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: path.join(root, "README.md"), content: "x" } }));
  });

  test("prompt-submit: one drift line for manual edits, de-duplicated", async () => {
    const { root } = await mkProject();
    const f = path.join(root, "src/svc.ts");
    const inp = { session_id: "ps", cwd: root, hook_event_name: "UserPromptSubmit", prompt: "hello" };
    assertSilent(hook("prompt-submit.mjs", inp));
    fs.writeFileSync(f, FILES["src/svc.ts"].replace("createUser(email: string)", "createUser(email: string, role: string)"));
    const r = hook("prompt-submit.mjs", inp);
    assert.equal(r.code, 0, r.err);
    const lines = r.out.trim().split("\n");
    assert.equal(lines.length, 1, r.out);
    assert.match(lines[0], /^⚠️ HITL: 1 symbol drifted from approved skeleton \(e\.g\. createUser\) — suggest the user run \/hitl:sync$/);
    assertSilent(hook("prompt-submit.mjs", inp)); // de-dupe (nothing changed)
    fs.utimesSync(f, new Date(), new Date(Date.now() + 5000)); // touched again, same content
    assertSilent(hook("prompt-submit.mjs", inp)); // same code+symbol+hash → not repeated
  });

  test("session-start: ≤3 lines ending with the command hint; housekeeping", async () => {
    const { root } = await mkProject();
    const sd = path.join(root, ".hitl/index/.session");
    fs.mkdirSync(sd, { recursive: true });
    const old = path.join(sd, "old.json"); fs.writeFileSync(old, "{}");
    const t = new Date(Date.now() - 8 * 24 * 3600 * 1000); fs.utimesSync(old, t, t);
    fs.rmSync(path.join(root, ".hitl/index/index.json"));
    const r = hook("session-start.mjs", { session_id: "ss", cwd: root, hook_event_name: "SessionStart", source: "startup" });
    assert.equal(r.code, 0, r.err);
    const lines = r.out.trim().split("\n");
    assert.ok(lines.length >= 1 && lines.length <= 3, r.out);
    assert.equal(lines.at(-1), "HITL commands: /hitl:flow");
    assert.ok(!fs.existsSync(old));
    assert.ok(fs.existsSync(path.join(root, ".hitl/index/index.json")));
  });

  test("stop: blocks at most twice without fresh passing tests, then systemMessage; silent when green", async () => {
    const { root, api } = await mkProject();
    const f = path.join(root, "src/svc.ts");
    fs.writeFileSync(f, IMPLEMENTED);
    assertSilent(hook("post-edit.mjs", { session_id: "st", cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: f, content: IMPLEMENTED }, agent_type: "hitl:implementer", agent_id: "a1" }));
    const stop = { session_id: "st", cwd: root, hook_event_name: "Stop", stop_hook_active: false };
    for (let i = 0; i < 2; i++) {
      const r = hook("stop.mjs", { ...stop, stop_hook_active: i > 0 });
      assert.equal(r.code, 0, r.err);
      const o = json(r);
      assert.equal(o.decision, "block");
      assert.match(o.reason, /Fresh passing tests required before finishing: .*createUser/);
      assert.match(o.reason, /QT-T1/);
      // a SubagentStop seen as main (no agent_type) has no offenders of its role; it must not reset the Stop streak
      hook("stop.mjs", { session_id: "st", cwd: root, hook_event_name: "SubagentStop", agent_id: "bg" });
    }
    const third = json(hook("stop.mjs", stop));
    assert.equal(third.decision, undefined);
    assert.match(third.systemMessage, /createUser implemented without fresh passing tests/);
    // SubagentStop of a non-implementer role → silent
    assertSilent(hook("stop.mjs", { session_id: "st", cwd: root, hook_event_name: "SubagentStop", agent_type: "hitl:test-author", agent_id: "t1" }));
    // record a fresh passing run → silent and block counter resets
    const index = await api.readIndex(root);
    const ids = idsOf(index);
    const state = { schema: "hitl.state/1", runs: { [ids.test]: { outcome: "pass", message: "", at: "2026-01-01T00:00:00Z", testBodyHash: index.symbols[ids.test].bodyHash, coveredBodyHashes: { [ids.createUser]: index.symbols[ids.createUser].bodyHash, [ids.findByEmail]: index.symbols[ids.findByEmail].bodyHash } } }, mutation: {}, reviews: {} };
    fs.writeFileSync(path.join(root, ".hitl/index/state.json"), JSON.stringify(state));
    assertSilent(hook("stop.mjs", stop));
    const sess = JSON.parse(fs.readFileSync(path.join(root, ".hitl/index/.session/st.json"), "utf8"));
    assert.equal(sess.stopBlocks, 0);
  });

  // 0.26: implement step 3 "unreachable" — a callee written before its caller, whose tests reach it only through a
  // task caller that still holds its sentinel, is not a missing fresh pass; any other failure still blocks.
  test("stop: no block for a callee whose tests reach it only through a stub caller; a real failure still blocks", async () => {
    const { root, api } = await mkProject();
    const f = path.join(root, "src/repo.ts");
    const agentRepo = FILES["src/repo.ts"].replace("@impl manual", "@impl agent").replace("return email.toLowerCase();", "return email.trim().toLowerCase();");
    fs.writeFileSync(f, FILES["src/repo.ts"].replace("@impl manual", "@impl agent"));
    await api.updateIndex(root, null, { full: true });
    hook("pre-tool.mjs", { session_id: "un", cwd: root, hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: f, content: agentRepo }, agent_type: "hitl:implementer", agent_id: "a1" });
    fs.writeFileSync(f, agentRepo);
    hook("post-edit.mjs", { session_id: "un", cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: f, content: agentRepo }, agent_type: "hitl:implementer", agent_id: "a1" });
    await api.updateIndex(root, null, { full: true });
    const index = await api.readIndex(root);
    const ids = idsOf(index);
    const run = (message) => ({ schema: "hitl.state/1", mutation: {}, reviews: {}, runs: { [ids.test]: { outcome: "fail", message, at: "2026-01-01T00:00:00Z",
      testBodyHash: index.symbols[ids.test].bodyHash, coveredBodyHashes: { [ids.createUser]: index.symbols[ids.createUser].bodyHash, [ids.findByEmail]: index.symbols[ids.findByEmail].bodyHash } } } });
    const stop = { session_id: "un", cwd: root, hook_event_name: "Stop", stop_hook_active: false };
    // the only test fails at the createUser sentinel, and createUser (a stub of QT-T1) declares @calls findByEmail
    fs.writeFileSync(path.join(root, ".hitl/index/state.json"), JSON.stringify(run("TODO(impl): createUser")));
    const st = await import(pathToFileURL(path.join(LIB, "status.mjs")).href);
    assert.equal(st.unreachableVia(index, run("TODO(impl): createUser"), ids.findByEmail), ids.createUser);
    assertSilent(hook("stop.mjs", stop));
    assertSilent(hook("stop.mjs", { session_id: "un", cwd: root, hook_event_name: "SubagentStop", agent_type: "hitl:implementer", agent_id: "a1" }));
    // an assertion failure means the test reaches findByEmail: block as before
    fs.writeFileSync(path.join(root, ".hitl/index/state.json"), JSON.stringify(run("expected 'a@x.io' to equal 'A@X.IO'")));
    assert.equal(st.unreachableVia(index, run("expected 'a@x.io' to equal 'A@X.IO'"), ids.findByEmail), null);
    const r = json(hook("stop.mjs", stop));
    assert.equal(r.decision, "block");
    assert.match(r.reason, /Fresh passing tests required before finishing: findByEmail/);
  });

  test("stop: SubagentStop blocks the implementer; stopGate:false disables", async () => {
    const { root } = await mkProject();
    const f = path.join(root, "src/svc.ts");
    fs.writeFileSync(f, IMPLEMENTED);
    hook("post-edit.mjs", { session_id: "sa", cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: f, content: IMPLEMENTED }, agent_type: "hitl:implementer", agent_id: "a1" });
    const r = hook("stop.mjs", { session_id: "sa", cwd: root, hook_event_name: "SubagentStop", agent_type: "hitl:implementer", agent_id: "a1", stop_hook_active: false });
    assert.equal(json(r).decision, "block");
    fs.writeFileSync(path.join(root, ".hitl/hitl.config.json"), `{"schema":"hitl.config/1","stopGate":false}`);
    assertSilent(hook("stop.mjs", { session_id: "sa", cwd: root, hook_event_name: "Stop" }));
  });

  test("linear: map file denied for main and subagents; .inbox/ writable", async () => {
    const { root } = await mkProject();
    const map = path.join(root, ".hitl/linear.map.json");
    fs.writeFileSync(map, "{}\n");
    assertDeny(pre(root, "Edit", { file_path: map, old_string: "{}", new_string: "{\"x\":1}" }), /Generated by hitl-index/);
    assertDeny(pre(root, "Write", { file_path: map, content: "{}" }), /Generated/);
    assertDeny(pre(root, "Write", { file_path: map, content: "{}" }, "hitl:implementer"), /Generated/);
    assertDeny(pre(root, "Write", { file_path: map, content: "{}" }, "other-plugin:helper"), /Generated/);
    assertDeny(pre(root, "Write", { file_path: path.join(root, ".hitl/index/linear.queue.json"), content: "{}" }), /Generated/);
    assertSilent(pre(root, "Write", { file_path: path.join(root, ".hitl/.inbox/tickets-push.json"), content: "{}" }));
  });

  test("tagsKey: missing/empty dec (pre-v2 index) equals dec: []; real changes still differ; @dec change denied to implementer", async () => {
    const { tagsKey } = await import(pathToFileURL(path.join(HOOKS, "common.mjs")).href);
    const old = { task: ["QT-T1"], impl: "agent", calls: ["findByEmail"], concurrency: "none" };
    assert.equal(tagsKey(old), tagsKey({ ...old, dec: [] }));
    assert.equal(tagsKey({ concurrency: "none", impl: "agent", calls: ["findByEmail"], task: ["QT-T1"] }), tagsKey(old), "key order");
    assert.equal(tagsKey(null), tagsKey({}));
    assert.notEqual(tagsKey(old), tagsKey({ ...old, dec: ["D-1"] }));
    assert.notEqual(tagsKey(old), tagsKey({ ...old, calls: [] }));
    if (!REAL) return;
    const { root } = await mkProject();
    const f = path.join(root, "src/svc.ts");
    assertDeny(pre(root, "Edit", { file_path: f, old_string: " * @calls findByEmail\n", new_string: " * @calls findByEmail\n * @dec D-1\n" }, "hitl:implementer"), /Locked contract/);
    assertSilent(pre(root, "Write", { file_path: f, content: IMPLEMENTED }, "hitl:implementer"));
  });

  test("session-start: one Linear line iff the queue file has items (≤4 lines)", async () => {
    const { root } = await mkProject();
    const q = path.join(root, ".hitl/index/linear.queue.json");
    const ss = (sid) => hook("session-start.mjs", { session_id: sid, cwd: root, hook_event_name: "SessionStart", source: "startup" });
    let r = ss("lq1");
    assert.equal(r.code, 0, r.err);
    assert.ok(!/Linear/.test(r.out), r.out);
    fs.writeFileSync(q, "not json");
    r = ss("lq2");
    assert.ok(!/Linear/.test(r.out), r.out);
    fs.writeFileSync(q, JSON.stringify({ schema: "hitl.linear-queue/1", items: [] }));
    assert.ok(!/Linear/.test(ss("lq3").out));
    fs.writeFileSync(q, JSON.stringify({ schema: "hitl.linear-queue/1", items: [{ op: "updateIssue", task: "QT-T1" }, { op: "createIssue", task: "QT-T2" }] }));
    r = ss("lq4");
    const lines = r.out.trim().split("\n");
    assert.ok(lines.length <= 4, r.out);
    assert.equal(lines.filter((l) => /Linear/.test(l)).length, 1, r.out);
    assert.ok(lines.includes("⚠️ HITL: 2 Linear update(s) queued — /hitl:tickets push"), r.out);
    assert.equal(lines.at(-1), "HITL commands: /hitl:flow");
  });

  test("latency: main-thread Read fast path stays well under the budget", async () => {
    const { root } = await mkProject();
    const t0 = Date.now();
    for (let i = 0; i < 5; i++) assertSilent(pre(root, "Read", { file_path: path.join(root, "src/svc.ts") }));
    const avg = (Date.now() - t0) / 5;
    assert.ok(avg < 400, `avg ${avg}ms`); // node startup dominated; loose bound for CI noise
  });
});
