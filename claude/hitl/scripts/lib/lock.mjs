// P2 — skeleton.lock.json (hitl.lock/2; /1 = pre-0.13 ids, read until `migrate --ids` re-keys it) IO + approve planning (§E.5).
// Also hosts the small shared helpers used by the other P2 modules (paths, sorted atomic JSON, index lock,
// lazy P1 api loader) so that P2 code is testable without P1 being present.
import { promises as fsp } from "node:fs";
import { join, dirname, basename } from "node:path";
import { HITL_DIR } from "./paths.mjs";
import { archivedChangeOf, removeStillPresent } from "./tasksmd.mjs";
import { testState, openStepsFor, directCoverage } from "./status.mjs";
import { blockingNotes, applyCommand, changeWait, waitReasons } from "./notes.mjs";
import { acPlan, duplicateTestNames, resolveCovered, rewriteTargets, rowsOf, testBudget, testOverrides } from "./testplan.mjs";
import { isBuiltinDunderCall } from "./graph.mjs";
import { mutationRequiredFor, isTestFile, DEFAULTS } from "./config.mjs";

export const LOCK_SCHEMA = "hitl.lock/2";

// ---------------------------------------------------------------- shared helpers
/** Fixed per-project layout (§A). Mirrors P1 api.paths for the files P2 owns/reads. */
export function p2paths(root) {
  const custom = join(root, HITL_DIR);
  const index = join(custom, "index");
  return {
    custom, index,
    indexJson: join(index, "index.json"),
    lock: join(index, "skeleton.lock.json"),
    state: join(index, "state.json"),
    idxLock: join(index, ".lock"),
    tasks: join(custom, "tasks"),
    planning: join(custom, "planning"),
    specs: join(custom, "specs"),
    changes: join(custom, "changes"),
    archive: join(custom, "archive"),
    reviews: join(custom, "reviews"),
    config: join(custom, "hitl.config.json"),
  };
}

let apiPromise = null;
/** Lazily import P1's api.mjs; resolves to null when it is not available (unit tests). */
export function loadApi() {
  if (!apiPromise) apiPromise = import("./api.mjs").catch(() => null);
  return apiPromise;
}

export function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = sortKeys(v[k]);
    return o;
  }
  return v;
}
export function stableStringify(obj) { return JSON.stringify(sortKeys(obj), null, 2) + "\n"; }

export async function readJsonFile(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, "utf8")); } catch { return fallback; }
}

export async function writeFileAtomic(file, text) {
  await fsp.mkdir(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.${Date.now()}.tmp`);
  await fsp.writeFile(tmp, text);
  await fsp.rename(tmp, file);
}
export async function writeJsonSorted(file, obj) { await writeFileAtomic(file, stableStringify(obj)); }

/** Same protocol as P1 fsutil.withIndexLock (§E.10): index/.lock with wx, retry 100ms up to 3s, steal if >15s old. */
export async function withLock(root, fn) {
  const lockFile = p2paths(root).idxLock;
  await fsp.mkdir(dirname(lockFile), { recursive: true });
  const start = Date.now();
  let fh = null;
  while (!fh) {
    try { fh = await fsp.open(lockFile, "wx"); }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        const st = await fsp.stat(lockFile);
        if (Date.now() - st.mtimeMs > 15000) { await fsp.rm(lockFile, { force: true }); continue; }
      } catch { continue; }
      if (Date.now() - start > 3000) throw new Error("hitl: index lock busy (" + lockFile + ")");
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try { await fh.writeFile(String(process.pid)); await fh.close(); return await fn(); }
  finally { await fsp.rm(lockFile, { force: true }); }
}

export const nowIso = () => new Date().toISOString();

/** Non-empty prose lines of an intent (annotation/tag lines starting with `@` not counted): the growth measure. */
export function intentLines(intent) { return String(intent || "").split("\n").filter((l) => l.trim() && !l.trim().startsWith("@")).length; }

// ---------------------------------------------------------------- lock IO
export function emptyLock() { return { schema: LOCK_SCHEMA, symbols: {}, tests: {}, tasks: {} }; }

export function normalizeLock(l) {
  const lock = l && typeof l === "object" ? l : {};
  if (lock.schema && lock.schema !== LOCK_SCHEMA) {
    const major = String(lock.schema).split("/")[1];
    if (Number(major) > 2) throw new Error(`skeleton.lock.json has newer schema ${lock.schema}; update the hitl plugin`);
  }
  return { schema: LOCK_SCHEMA, symbols: lock.symbols || {}, tests: lock.tests || {}, tasks: lock.tasks || {} };
}

/** Pre-0.13 task ids (`T-n`) still in a lock: [] once `migrate --ids` re-keyed it. */
export function lockLegacyIds(lock) {
  const out = new Set();
  const t = (x) => { if (/^T-\d+(\.AC\d+)?$/.test(String(x || ""))) out.add(String(x).replace(/\.AC\d+$/, "")); };
  for (const k of Object.keys(lock?.tasks || {})) t(k);
  for (const s of Object.values(lock?.symbols || {})) { t(s.task); for (const x of s.tasks || []) t(x); }
  for (const s of Object.values(lock?.tests || {})) { t(s.task); for (const a of s.ac || []) t(a); }
  return [...out].sort();
}
export const LEGACY_LOCK_MESSAGE = "skeleton.lock.json holds pre-0.13 task ids (T-n): run /hitl:migrate (hitl-index migrate --ids) first";

export async function readLock(root) { return normalizeLock(await readJsonFile(p2paths(root).lock, null)); }
export async function writeLock(root, lock) {
  await withLock(root, () => writeJsonSorted(p2paths(root).lock, normalizeLock(lock)));
}

// ---------------------------------------------------------------- task/symbol helpers (pure)
export const CODE_KINDS = new Set(["function", "method", "const"]);
export const isTest = (s) => s && s.kind === "test";

// ---------------------------------------------------------------- 0.29 data symbols
// A data symbol holds data, not behaviour: a module constant (kind `const`: Python UPPER_CASE / Final), or a class or
// type with no method of its own (an enum, a dataclass or TypedDict with only fields, a TS interface / enum / type
// alias, a Go/Rust struct without methods). It counts as a task's code like a function, its body (value, members,
// fields) is written in the skeleton and locked by the skeleton approval (lock.tasks[T].skeletonBodyHashes) and by the
// done record, and it is not implement work: no sentinel, no mutation testing. Exception: data whose body still has a
// `TODO(impl)` line (index `dataTodo`, e.g. fields to define) is implement work until it is gone (recorded as null).
// A class with methods keeps the pre-0.29 rule: it counts only through its methods.
const METHOD_KINDS = new Set(["method", "function"]);
/** Ids of the symbols that have a method (or nested function) of their own. Precompute once for loops over many ids. */
export function methodHosts(index) {
  const out = new Set();
  for (const s of Object.values(index?.symbols || {})) if (s.parent && METHOD_KINDS.has(s.kind)) out.add(s.parent);
  return out;
}
/** True for a data symbol (see above). `hosts` = methodHosts(index), optional. */
export function isDataSymbol(index, id, hosts = null) {
  const s = index?.symbols?.[id];
  if (!s || s.test) return false;
  if (s.kind === "const") return true;
  if (s.kind !== "class" && s.kind !== "type") return false;
  return !(hosts || methodHosts(index)).has(id);
}
/** True when the symbol counts as a task's code (the "at least one symbol" rule, statuses, done records). */
export function countsAsCode(index, id, hosts = null) {
  return CODE_KINDS.has(index?.symbols?.[id]?.kind) || isDataSymbol(index, id, hosts);
}

export const TASK_NO_SYMBOL = "TASK_NO_SYMBOL";
const DATA_HINT = "a function, a method, a module constant (Python: UPPER_CASE or annotated Final) or a class/type without methods (an enum, a dataclass, a TS interface) counts; a data-only task needs no factory function";
/**
 * 0.29: why task T has no symbol that counts as its code, or null when it has one (or `remove` rows). Names what is
 * tagged or listed and why it does not count, and what to do. Message starts with `TASK_NO_SYMBOL:`.
 */
export function noSymbolReason(index, taskId, task, api, hosts = methodHosts(index)) {
  if ((task?.symbols || []).some((x) => x.change === "remove")) return null;
  const all = taskSymbolIds(index, taskId, task, api, hosts);
  if (all.some((id) => countsAsCode(index, id, hosts))) return null;
  const S = index?.symbols || {};
  const parts = [];
  for (const id of all) {
    const s = S[id];
    const methods = Object.values(S).filter((m) => m.parent === id && METHOD_KINDS.has(m.kind)).map((m) => m.name);
    if (methods.length) {
      const shown = methods.slice(0, 3).join(", ") + (methods.length > 3 ? ` (+${methods.length - 3})` : "");
      parts.push(`${s.kind} ${s.name} (${s.file}) is tagged, but it has methods (${shown}) and a class with methods counts only through its methods: tag each method this task writes @task ${taskId} (or list it in ### Symbols)`);
    } else parts.push(`${s.kind} ${s.name} (${s.file}) does not count`);
  }
  if (!all.length) {
    parts.push(`nothing in the index is tagged @task ${taskId} and no ### Symbols row resolves to an indexed symbol: write the skeleton first (/hitl:skeleton ${taskId}), then re-index`);
    for (const r of (task?.symbols || []).filter((x) => x.change !== "remove" && /\.py$/.test(x.file || "") && /^_*[a-z]\w*$/.test(x.ref) && !resolveWith(api, index, x.ref, x.file)?.id))
      parts.push(`${r.ref} (${r.file}) is a lower-case module variable: py-ast indexes a module variable only when its name is UPPER_CASE or it is annotated Final`);
  }
  return `${TASK_NO_SYMBOL}: ${taskId} has no symbol that counts as its code — ${parts.join("; ")}. (${DATA_HINT}.)`;
}

/** 0.25: the `@impl` owner of test support (fixtures, fakes, test data builders, helpers only tests use). */
export const TEST_SUPPORT = "test-author";
/**
 * True when the test-author writes this code symbol's body (`@impl test-author`; the lock entry decides when the tag is
 * gone). Test support is test code: written in /hitl:test, locked with the tests, never implement work.
 */
/** 0.25: the IMPL_OWNER_FILE text for test support outside the test globs (approve warning and drift item). */
export const supportOutsideTests = (s) => `${s.name}: @impl test-author (test support) in ${s.file}, which is not a test file (config testGlobs + extraTestGlobs). The test-author reads and writes only test files, so you write its body before the tests lock; or move it into a test file, or add its path to extraTestGlobs`;
export const isTestSupport = (sym, entry) => (sym?.tags?.impl || entry?.impl) === TEST_SUPPORT;

/**
 * 0.30: the `@notest` mark of a code symbol (shared/tag-grammar.md §2), or null. `{reason, approved}`: reason is the
 * optional text after the tag ("" when bare); approved = the symbol's current intent (which hashes the tag and its
 * reason) is the locked one. A mark added, removed or reworded after the approval is intent drift and has no effect
 * until the human re-approves it (/hitl:approve <T> skeleton <name>): no separate guard.
 */
export function noTestMark(sym, entry) {
  if (sym?.tags?.notest == null) return null;
  return { reason: sym.tags.notest, approved: !!(entry?.intentHash && entry.intentHash === sym.intentHash) };
}
/** "no test (@notest: <reason>)" / "no test (@notest)". */
export const noTestText = (mark) => `no test (@notest${mark?.reason ? `: ${mark.reason}` : ""})`;

export function resolveRefLocal(index, ref, fromFile) {
  if (!ref || !index?.symbols) return null;
  if (index.symbols[ref]) return { id: ref };
  const all = Object.keys(index.symbols).filter((id) => id.endsWith("#" + ref) || index.symbols[id].name === ref);
  // 0.29: a module constant answers a ref only when no other symbol does (as graph.resolveRef)
  const other = all.filter((id) => index.symbols[id].kind !== "const");
  const ids = other.length ? other : all;
  if (ids.length === 1) return { id: ids[0] };
  if (ids.length > 1) {
    if (fromFile) { const same = ids.filter((i) => index.symbols[i].file === fromFile); if (same.length === 1) return { id: same[0] }; }
    return { ambiguous: ids };
  }
  return null;
}

/** Resolve a ref via P1 api.resolveRef when given, else the local fallback. */
export function resolveWith(api, index, ref, fromFile) {
  try { if (api?.resolveRef) return api.resolveRef(index, ref, fromFile); } catch { /* fall through */ }
  return resolveRefLocal(index, ref, fromFile);
}

export function coversOf(index, t) {
  if (Array.isArray(t?.test?.coversResolved)) return t.test.coversResolved;
  const out = [];
  for (const r of t?.tags?.covers || []) { const x = resolveRefLocal(index, r, t.file); if (x?.id) out.push(x.id); }
  return out;
}

/**
 * Code symbols belonging to task T: tagged @task T (code kinds, classes, and 0.29 data types), plus resolved
 * `### Symbols` refs of the task.
 */
export function taskSymbolIds(index, taskId, task, api, hosts = null) {
  const ids = new Set();
  for (const [id, s] of Object.entries(index?.symbols || {})) {
    if (isTest(s) || s.kind === "suite" || !(s.tags?.task || []).includes(taskId)) continue;
    if (CODE_KINDS.has(s.kind) || s.kind === "class" || (s.kind === "type" && isDataSymbol(index, id, hosts ||= methodHosts(index)))) ids.add(id);
  }
  for (const sym of task?.symbols || []) {
    if (sym.change === "remove") continue; // 0.17: a remove row is work that deletes the symbol, not a symbol of the task
    const r = resolveWith(api, index, sym.ref, sym.file);
    if (r?.id && !isTest(index.symbols[r.id])) ids.add(r.id);
  }
  // classes are tracked only through their members unless tagged; keep only code kinds + tagged classes
  return [...ids].sort();
}

/** Match context of task T for notes (notes.noteHitsTask/blockingNotes): its ACs, Why decisions and symbols (rows, tags, locked). */
export function noteCtxFor(index, lock, task, api) {
  const ids = new Set(taskSymbolIds(index, task.id, task, api));
  for (const [id, l] of Object.entries(lock?.symbols || {})) if (lockedTasks(l).includes(task.id)) ids.add(id);
  return { task: { id: task.id, acs: task.acs || [], decisions: task.decisions || [] }, symIds: ids, index };
}

/**
 * Blocking notes per task of the active changes: {T: [{id, title, kind, status, change, via, apply}]}.
 * changeNotes: [{change, notes}] (readActiveNotes). Acked notes and notes without refs are not listed.
 */
export function notesByTask(changeNotes, tasks, index, lock, api) {
  const out = {};
  for (const { change, notes } of changeNotes || []) for (const t of (tasks || []).filter((x) => x.change === change && !x.archived)) {
    const b = blockingNotes(notes, noteCtxFor(index, lock, t, api)).block;
    if (b.length) out[t.id] = b.map((x) => ({ id: x.note.id, title: x.note.title, kind: x.note.kind, status: x.note.status, change, via: x.via, apply: applyCommand(change, x.note) }));
  }
  return out;
}

/** Test symbols of task T: @ac of the task, @task T, or covering one of its symbols. */
export function taskTestIds(index, taskId, symIds) {
  const symSet = new Set(symIds);
  const pre = taskId + ".AC";
  const out = [];
  for (const [id, s] of Object.entries(index?.symbols || {})) {
    if (!isTest(s)) continue;
    const acs = s.tags?.ac || [];
    if (acs.some((a) => a.startsWith(pre)) || (s.tags?.task || []).includes(taskId) || coversOf(index, s).some((c) => symSet.has(c))) out.push(id);
  }
  return out.sort();
}

/** An unresolved call made through `super`: the call itself (`super`, `super(...)`) or a member of it (`super.m`, `super().m`). */
export function isSuperCall(u) {
  const dot = u.lastIndexOf("."), qual = dot < 0 ? u : u.slice(0, dot);
  return /^super(\(.*\))?$/.test(qual);
}

/**
 * Index symbols that still point at removed symbol id `r` (an unresolved @calls/@covers tag naming it, or an unresolved
 * call to its last name segment). Drift reports these as DELETED_REFERENCED; approve refuses to prune such a symbol.
 * Calls through `super` (Python `super().m` / `super(C, self).m`, TS/JS/Java `super.m` / `super(...)`) are skipped:
 * they target the caller's own base class, and matching them by last segment made every `super().__init__()` a
 * reference to any deleted `X.__init__`. The same holds for a dunder of a built-in Python class (`object.__setattr__`),
 * unless the deleted symbol has exactly that name (a project class called like the built-in).
 * `resolve(ref, fromFile)` defaults to the local resolver; drift passes P1 graph.resolveRef.
 */
export function referencesTo(index, r, resolve = (ref, file) => resolveRefLocal(index, ref, file)) {
  const name = r.slice(r.indexOf("#") + 1), last = name.split(".").at(-1);
  const refs = [];
  for (const [id, s] of Object.entries(index?.symbols || {})) {
    const tagRefs = [...(s.tags?.calls || []), ...(s.tags?.covers || [])];
    const hitTag = tagRefs.some((t) => !resolve(t, s.file) && (t === r || t === name || name.endsWith("." + t)));
    const hitCall = (s.unresolvedCalls || []).some((u) => !isSuperCall(u) && (u === name || !isBuiltinDunderCall(u)) && u.split(".").at(-1) === last);
    if (hitTag || hitCall) refs.push(id);
  }
  return refs.sort();
}

/**
 * Tag-based rename detection: a locked symbol L missing from the index and an unlocked index symbol N form a pair when
 * N is in L's file, tagged `@task <L.task>`, and its `@prio` equals L's locked `prio` (entries locked without prio never
 * match). One-to-one only: L with 0 or >1 candidates, or N matching >1 L, yields no pair (delete + add instead).
 * Returns [{from, to, task}] sorted by `from`.
 */
export function renamePairs(index, lock) {
  const S = index?.symbols || {}, L = lock?.symbols || {};
  const cand = new Map(), back = new Map();
  for (const [old, l] of Object.entries(L)) {
    if (S[old] || l.prio == null) continue;
    const file = old.slice(0, old.indexOf("#"));
    const ns = Object.values(S).filter((s) => s.file === file && !L[s.id] && !isTest(s) && s.kind !== "suite"
      && lockedTasks(l).some((t) => (s.tags?.task || []).includes(t)) && s.tags?.prio === l.prio).map((s) => s.id);
    cand.set(old, ns);
    for (const n of ns) back.set(n, (back.get(n) || 0) + 1);
  }
  const out = [];
  for (const [from, ns] of cand) if (ns.length === 1 && back.get(ns[0]) === 1) out.push({ from, to: ns[0], task: L[from].task });
  return out.sort((a, b) => a.from.localeCompare(b.from));
}

/**
 * Tasks that approved a locked symbol entry, oldest first. `task` is the latest approver (its signature/intent/todos are
 * the locked contract); `tasks` is the approval history, added when a second task approved the same symbol. Entries
 * written before `tasks` existed have only `task`.
 */
export function lockedTasks(entry) {
  if (!entry) return [];
  const out = [...(Array.isArray(entry.tasks) ? entry.tasks : [])];
  if (entry.task && !out.includes(entry.task)) out.push(entry.task);
  return out;
}

/**
 * Owner task of a test: the task of its `@ac` ids (several tasks: the one that locked it, else the first id), else its
 * `@task` tag, else the task that locked it, else null (a plain `@covers` test belongs to whichever task covers it). A
 * test owned by task A that also covers task B's symbols (or carries a B AC id) is a regression check for B: B runs it
 * but never re-locks it or requires it to be red.
 */
export function testOwner(index, lock, id) {
  const t = index?.symbols?.[id];
  const acTasks = (t?.tags?.ac || []).map((a) => a.slice(0, a.indexOf(".AC")));
  const locked = lock?.tests?.[id]?.task || null;
  if (acTasks.length) return locked && acTasks.includes(locked) ? locked : acTasks[0];
  return (t?.tags?.task || [])[0] || locked || null;
}

const taskNum = (t) => Number(/^[A-Z]{2,5}-T(\d+)$/.exec(t)?.[1] ?? -1);
/**
 * The task a symbol is currently worked under: of its `@task` tags and lock approvals, the newest (highest T number)
 * that is not done, else the newest overall; null when it has none. Used where one task must be picked for a symbol
 * (context slice, test command, drift attribution); statuses are computed per task instead.
 */
export function currentTask(sym, lock, id = sym?.id) {
  const all = [...new Set([...(sym?.tags?.task || []), ...lockedTasks(lock?.symbols?.[id])])];
  if (!all.length) return null;
  const open = all.filter((t) => !lock?.tasks?.[t]?.doneAt);
  return (open.length ? open : all).reduce((a, b) => (taskNum(b) > taskNum(a) ? b : a));
}

export function taskRisk(task, lock, taskId) { return task?.risk || lock?.tasks?.[taskId]?.risk || "high"; }

/** `--by` values. "human-override" = the user forced the fast lane (`/hitl:implement <T> --lane fast`, hook token). */
export const APPROVERS = ["human", "auto", "human-override"];
export const OVERRIDE = "human-override";

/** True when any part of task T was approved through a human fast-lane override (sticky: never cleared by tooling). */
export function isOverride(lock, taskId) {
  if (!lock || !taskId) return false;
  if (lock.tasks?.[taskId]?.override) return true;
  if (Object.values(lock.symbols || {}).some((s) => s.task === taskId && s.approvedBy === OVERRIDE)) return true;
  return Object.values(lock.tests || {}).some((t) => t.task === taskId && t.lockedBy === OVERRIDE);
}

// ---------------------------------------------------------------- approve planning (pure)
const STAGES = ["skeleton", "tests", "done", "intent", "accept"];
/** Change-form stages (`--change <id>`): human-only, no task id, no --force. reopen (0.9) unlocks what a recheck note lists. */
export const CHANGE_STAGES = ["intent", "accept", "reopen"];
/** Change-form note decisions (0.9, `--change <id> --stage dismiss|defer --note N-k`): human-only; they write notes.md only. */
export const NOTE_STAGES = ["dismiss", "defer"];

/**
 * Intent growth history of a lock entry (additive, `hitl.lock/1`): [{task, stage, lines, at}], one item per approval that
 * locked a new or changed intent. An entry locked before the log existed is seeded with its locked intent first.
 * Returns the previous log unchanged when the intent did not change.
 */
export function appendIntentLog(prev, sym, { task, stage, at, change }) {
  const log = Array.isArray(prev?.intentLog) ? [...prev.intentLog] : [];
  if (prev && !log.length && prev.intent != null) log.push({ task: prev.task ?? null, stage: "skeleton", lines: intentLines(prev.intent), at: prev.approvedAt ?? null });
  if (prev && prev.intentHash === sym.intentHash && log.length) return log;
  log.push({ task: task ?? null, ...(change ? { change } : {}), stage, lines: intentLines(sym.intent), at });
  return log;
}

/** Body hash recorded for a symbol by the latest `done` approval among `taskIds` that recorded it; null when none did. */
export function doneBodyHash(lock, id, taskIds) {
  let best = null;
  for (const t of taskIds) {
    const lt = lock.tasks?.[t];
    const h = lt?.doneBodyHashes?.[id];
    if (h && (!best || String(lt.doneAt || "") > String(best.at || ""))) best = { hash: h, at: lt.doneAt, task: t };
  }
  return best;
}

/**
 * 0.29: body hash of a data symbol recorded by the latest skeleton approval among `taskIds` that recorded it
 * (`lock.tasks[T].skeletonBodyHashes`, at `skeletonAt`); null when none did. Functions never get one.
 */
export function skeletonBodyHash(lock, id, taskIds) {
  let best = null;
  for (const t of taskIds) {
    const lt = lock.tasks?.[t];
    const h = lt?.skeletonBodyHashes?.[id];
    if (h && (!best || String(lt.skeletonAt || "") > String(best.at || ""))) best = { hash: h, at: lt.skeletonAt ?? null, task: t, skeleton: true };
  }
  return best;
}

/**
 * Body hash a locked symbol is compared against: the newest of the owners' done records (doneBodyHash), the body a
 * human accepted on an archived change (`acceptedBodyHash` at `acceptedAt`) and (0.29, data symbols) the body the
 * owners' skeleton approvals locked (skeletonBodyHash). Returns {hash, at, task|null, accepted?, skeleton?, change?} or
 * null when none exists.
 */
export function bodyBaseline(lock, id, owners) {
  const l = lock.symbols?.[id];
  const acc = l?.acceptedBodyHash ? { hash: l.acceptedBodyHash, at: l.acceptedAt ?? null, task: null, accepted: true, change: l.acceptedChange ?? null } : null;
  let best = null;
  // ties: accepted, then done, then skeleton (as before 0.29: an accept at the same time as a done record wins)
  for (const b of [acc, doneBodyHash(lock, id, owners), skeletonBodyHash(lock, id, owners)]) if (b && (!best || String(b.at || "") > String(best.at || ""))) best = b;
  return best;
}
/** Words for a body baseline in messages: "the done record of T", "it was accepted (in C)", "the skeleton approval of T". */
export const baselineWords = (b) => (b.accepted ? `it was accepted${b.change ? ` in ${b.change}` : ""}` : b.skeleton ? `the skeleton approval of ${b.task}` : `${b.task} was done`);

/**
 * Intent re-approval after a change is done (e.g. /hitl:tidy rewrote docstrings). Pure; same result shape as planApproval.
 * Picks the change's locked symbols whose intentHash moved (or `symbols`), and refuses (before any write) unless every
 * owning task is done and signature, TODO flow and body are exactly what was locked / recorded at done. Writes only
 * intent, intentHash, intentApprovedAt/By and an intentLog item; task/tasks history and lock.tasks stay. Never needs @task
 * tags (they may be stripped): scope = the change's `### Symbols` rows, tags and lock entries.
 */
function planIntentApproval(opts, lock) {
  const { changeId, index, tasks = [], statuses, api } = opts;
  const by = opts.by || "human";
  const now = opts.now || nowIso();
  const reasons = [];
  const changes = { symbols: { new: [], changed: [], unchanged: [], removed: [], renamed: [] }, tests: { new: [], changed: [], unchanged: [], removed: [] }, acCoverage: {} };
  const warnings = [];
  const res = (ok) => ({ ok, stage: "intent", change: changeId ?? null, task: null, by, reasons, warnings, changes, lock });
  if (by !== "human") { reasons.push(`intent re-approval is human-only (--by human), not --by ${by}`); return res(false); }
  if (!changeId) { reasons.push("intent stage needs --change <change-id>"); return res(false); }
  if (!index?.symbols) { reasons.push("index missing: run hitl-index index --all"); return res(false); }
  const scopeTasks = tasks.filter((t) => t.change === changeId);
  if (!scopeTasks.length) { reasons.push(`change ${changeId} has no tasks in the tasks files`); return res(false); }
  const inScope = new Set();
  for (const t of scopeTasks) {
    for (const id of taskSymbolIds(index, t.id, t, api)) inScope.add(id);
    for (const [id, l] of Object.entries(lock.symbols)) if (lockedTasks(l).includes(t.id)) inScope.add(id);
  }
  const candidates = [...inScope].filter((id) => index.symbols[id] && !isTest(index.symbols[id]) && lock.symbols[id]).sort();
  let pick;
  if (opts.symbols?.length) {
    pick = [];
    for (const ref of opts.symbols) {
      const r = resolveWith(api, index, ref);
      if (!r?.id) reasons.push(`--symbols: ${ref} ${r?.ambiguous ? `is ambiguous: ${r.ambiguous.join(", ")}` : "not resolvable"}`);
      else if (!inScope.has(r.id)) reasons.push(`--symbols: ${ref} is not a symbol of change ${changeId}`);
      else if (!lock.symbols[r.id]) reasons.push(`--symbols: ${ref} is not locked (approve its task's skeleton instead)`);
      else pick.push(r.id);
    }
    pick = [...new Set(pick)];
  } else pick = candidates.filter((id) => lock.symbols[id].intentHash !== index.symbols[id].intentHash);
  if (reasons.length) return res(false);
  if (!pick.length) { reasons.push(`no locked symbol of change ${changeId} has an intent that differs from the lock`); return res(false); }

  const status = (t) => statuses?.tasks?.[t]?.status ?? (lock.tasks[t]?.doneAt ? "done" : "todo");
  const rowTasks = (id) => tasks.filter((t) => (t.symbols || []).some((r) => resolveWith(api, index, r.ref, r.file)?.id === id)).map((t) => t.id);
  for (const id of pick) {
    const s = index.symbols[id], l = lock.symbols[id], nm = s.name || id;
    const owners = [...new Set([...lockedTasks(l), ...(s.tags?.task || []), ...rowTasks(id)])];
    const open = owners.filter((t) => status(t) !== "done");
    if (open.length) { reasons.push(`${nm}: owning task ${open.map((t) => `${t} is ${status(t)}`).join(", ")} (intent re-approval only once every owning task is done; else /hitl:approve <T> skeleton)`); continue; }
    if (l.sigHash !== s.sigHash) reasons.push(`${nm}: signature changed since approval (only intent prose may change here)`);
    // implemented TODO(impl) lines became `n.` comments (todos empty): only open TODO lines are compared, as in drift
    if ((s.stub || s.todos?.length) && l.todoHash && s.todoHash !== l.todoHash) reasons.push(`${nm}: TODO(impl) steps changed since approval`);
    const done = bodyBaseline(lock, id, owners);
    if (done && done.hash !== s.bodyHash) reasons.push(`${nm}: body changed since ${baselineWords(done)}${changeOfLock(lock, tasks, owners) ? ` (archived change: /hitl:approve ${changeId} accept, or claim it into an open task)` : ""}`);
    else if (!done && CODE_KINDS.has(s.kind)) reasons.push(`${nm}: no done body record in the lock (approve its task's done stage first)`);
    else if (!done) warnings.push(`${nm}: ${s.kind} has no done body record (done approvals before 0.29 recorded functions only); its body was not compared`);
  }
  if (reasons.length) return res(false);
  for (const id of pick) {
    const s = index.symbols[id], l = lock.symbols[id];
    if (l.intentHash === s.intentHash) { changes.symbols.unchanged.push(id); continue; }
    const entry = { ...l, intent: s.intent, intentHash: s.intentHash, intentApprovedAt: now, intentApprovedBy: by };
    entry.intentLog = appendIntentLog(l, s, { task: l.task, change: changeId, stage: "intent", at: now });
    lock.symbols[id] = entry;
    changes.symbols.changed.push({ id, what: ["intent"] });
  }
  return res(true);
}

/** An ambiguous ref resolves to the one candidate inside `scope` (a task's or change's symbols), when there is exactly one. */
function preferIn(r, scope) {
  if (!r?.ambiguous) return r;
  const hit = r.ambiguous.filter((id) => scope.has(id));
  return hit.length === 1 ? { id: hit[0] } : r;
}

/** Archived change shared by every owner of a symbol (each done and archived), else null. */
function changeOfLock(lock, tasks, owners) {
  if (!owners.length) return null;
  const cs = owners.map((t) => (lock.tasks?.[t]?.doneAt ? archivedChangeOf(lock, tasks, t) : null));
  return cs.every(Boolean) ? cs[0] : null;
}

/** Drift of a locked symbol against its lock entry and body baseline: {sig, intent, todo, body} booleans. */
export function symbolDrift(lock, id, s) {
  const l = lock.symbols?.[id];
  if (!l || !s) return { sig: false, intent: false, todo: false, body: false };
  const base = bodyBaseline(lock, id, lockedTasks(l));
  return { sig: !!(l.sigHash && s.sigHash !== l.sigHash), intent: !!(l.intentHash && s.intentHash !== l.intentHash),
    todo: !!((s.stub || s.todos?.length) && l.todoHash && s.todoHash !== l.todoHash), body: !!(base && base.hash !== s.bodyHash) };
}

/**
 * Accept the drift of an archived change's symbols and locked tests (human-only; pure; same result shape as planApproval).
 * An archived change is frozen history: a later edit to one of its symbols is either claimed into an open task or
 * accepted here. Picks every symbol of the change with intent, TODO or body drift and every locked test of it that
 * changed or is gone (or `symbols`, which may name tests), and refuses (writing nothing) unless the change is archived,
 * no open task owns, tags or lists the item, the signature is unchanged and the covering tests ran fresh and passed.
 * Writes on a symbol: intent/intentHash (+ an intentLog item, stage accept), todos/todoHash, acceptedBodyHash/At/By/
 * Change; on a test: bodyHash/intentHash + accepted* (a deleted test leaves the lock). task/tasks, lock.tasks and the
 * done records stay.
 */
function planAcceptApproval(opts, lock) {
  const { changeId, index, tasks = [], statuses, api } = opts;
  const state = opts.state || {};
  const by = opts.by || "human";
  const now = opts.now || nowIso();
  const reasons = [];
  const changes = { symbols: { new: [], changed: [], unchanged: [], removed: [], renamed: [] }, tests: { new: [], changed: [], unchanged: [], removed: [] }, acCoverage: {} };
  const warnings = [];
  const res = (ok) => ({ ok, stage: "accept", change: changeId ?? null, task: null, by, reasons, warnings, changes, lock });
  if (by !== "human") { reasons.push(`accept is human-only (--by human), not --by ${by}`); return res(false); }
  if (!changeId) { reasons.push("accept stage needs --change <change-id>"); return res(false); }
  if (!index?.symbols) { reasons.push("index missing: run hitl-index index --all"); return res(false); }
  const scopeTasks = tasks.filter((t) => t.change === changeId);
  if (!scopeTasks.length) { reasons.push(`change ${changeId} has no tasks in the tasks files`); return res(false); }
  const live = scopeTasks.filter((t) => archivedChangeOf(lock, tasks, t.id) !== changeId).map((t) => t.id);
  if (live.length) { reasons.push(`change ${changeId} is not archived (${live.join(", ")} in an active tasks file): accept is for archived changes; use /hitl:approve ${changeId} intent or the task stages`); return res(false); }
  const scopeIds = new Set(scopeTasks.map((t) => t.id));
  const inScope = new Set();
  for (const t of scopeTasks) {
    for (const id of taskSymbolIds(index, t.id, t, api)) inScope.add(id);
    for (const [id, l] of Object.entries(lock.symbols)) if (lockedTasks(l).includes(t.id)) inScope.add(id);
  }
  const status = (t) => statuses?.tasks?.[t]?.status ?? (lock.tasks[t]?.doneAt ? "done" : "todo");
  const rowTasks = (id) => tasks.filter((t) => (t.symbols || []).some((r) => resolveWith(api, index, r.ref, r.file)?.id === id)).map((t) => t.id);
  const openOf = (id) => {
    const s = index.symbols[id], l = lock.symbols[id];
    return [...new Set([...lockedTasks(l), ...(s?.tags?.task || []), ...rowTasks(id)])].filter((t) => status(t) !== "done");
  };
  const symDrift = (id) => symbolDrift(lock, id, index.symbols[id]);
  const drifted = (d) => d.intent || d.todo || d.body;
  const lockedTests = Object.entries(lock.tests).filter(([, t]) => scopeIds.has(t.task) && t.stage === "locked").map(([id]) => id);
  const testDrifted = (id) => { const t = index.symbols[id], l = lock.tests[id]; return !t || (l.bodyHash && t.bodyHash !== l.bodyHash) || (l.intentHash && t.intentHash !== l.intentHash); };
  const testOpen = (id) => { const o = testOwner(index, lock, id); return o && status(o) !== "done" ? o : null; };

  let pickS = [], pickT = [];
  if (opts.symbols?.length) {
    for (const ref of opts.symbols) {
      const tid = lockedTests.find((id) => id === ref || id.endsWith("#" + ref));
      const r = tid ? null : preferIn(resolveWith(api, index, ref), inScope);
      if (tid) { if (!testDrifted(tid)) reasons.push(`--symbols: test ${ref} has not changed since it was locked`); else pickT.push(tid); continue; }
      if (!r?.id) reasons.push(`--symbols: ${ref} ${r?.ambiguous ? `is ambiguous: ${r.ambiguous.join(", ")}` : "not resolvable"}`);
      else if (!inScope.has(r.id)) reasons.push(`--symbols: ${ref} is not a symbol of change ${changeId}`);
      else if (!lock.symbols[r.id]) reasons.push(`--symbols: ${ref} is not locked`);
      else if (!drifted(symDrift(r.id))) reasons.push(`--symbols: ${ref} has no intent, TODO or body drift to accept`);
      else pickS.push(r.id);
    }
    pickS = [...new Set(pickS)]; pickT = [...new Set(pickT)];
  } else {
    pickS = [...inScope].filter((id) => index.symbols[id] && !isTest(index.symbols[id]) && lock.symbols[id] && !openOf(id).length && drifted(symDrift(id))).sort();
    pickT = lockedTests.filter((id) => testDrifted(id) && !testOpen(id)).sort();
  }
  if (reasons.length) return res(false);
  if (!pickS.length && !pickT.length) { reasons.push(`nothing to accept: no symbol or locked test of change ${changeId} drifted (outside open tasks)`); return res(false); }

  for (const id of pickS) {
    const s = index.symbols[id], nm = s.name || id;
    const open = openOf(id);
    if (open.length) { reasons.push(`${nm}: owned by open task ${open.map((t) => `${t} (${status(t)})`).join(", ")}: it is claimed, approve it there (/hitl:approve ${open[0]} skeleton ${nm})`); continue; }
    if (symDrift(id).sig) { reasons.push(`${nm}: signature changed: claim it into a task`); continue; }
    const ts = testState(index, state, id);
    // 0.30: a @notest symbol (the accept approves its current intent, the tag included) needs no test; its direct
    // @covers tests, when it has some, must pass as usual
    if (s.tags?.notest != null && !(directCoverage(index).get(id) || []).some((t) => index.symbols[t]?.test?.mode === "active")) { warnings.push(`${nm}: ${noTestText(noTestMark(s, null))}; accepted on review only`); continue; }
    if (ts.state === "no tests" && !["function", "method"].includes(s.kind)) warnings.push(`${nm}: ${s.kind} has no covering test; accepted on review only`);
    else if (ts.state !== "fresh pass") reasons.push(`${nm}: covering tests are ${ts.state === "no tests" ? "missing" : ts.state} (run hitl-index test; accept needs fresh passing tests)`);
  }
  for (const id of pickT) {
    const t = index.symbols[id], nm = t?.test?.titlePath?.at(-1) ?? t?.name ?? id.slice(id.indexOf("#") + 1);
    const o = testOpen(id);
    if (o) { reasons.push(`test ${nm}: owned by open task ${o} (${status(o)}): lock it there (/hitl:approve ${o} tests)`); continue; }
    if (!t) continue; // deleted: accepting drops it from the lock
    const r = state.runs?.[id];
    if (t.test && t.test.mode !== "active") reasons.push(`test ${nm}: is ${t.test.mode}, not active`);
    else if (!r || r.testBodyHash !== t.bodyHash || r.outcome !== "pass") reasons.push(`test ${nm}: ${!r ? "no recorded run" : r.testBodyHash !== t.bodyHash ? "run is stale" : `last run ${r.outcome}`} (run hitl-index test; accept needs a fresh pass)`);
  }
  if (reasons.length) return res(false);

  const acc = { acceptedAt: now, acceptedBy: by, acceptedChange: changeId };
  for (const id of pickS) {
    const s = index.symbols[id], l = lock.symbols[id], d = symDrift(id);
    const entry = { ...l, acceptedBodyHash: s.bodyHash, ...acc };
    const what = [];
    if (d.intent) { entry.intent = s.intent; entry.intentHash = s.intentHash; entry.intentLog = appendIntentLog(l, s, { task: l.task, change: changeId, stage: "accept", at: now }); what.push("intent"); }
    if (d.todo) { entry.todos = s.todos || []; entry.todoHash = s.todoHash; what.push("todo"); }
    if (d.body) what.push("body");
    lock.symbols[id] = entry;
    changes.symbols.changed.push({ id, what });
  }
  for (const id of pickT) {
    const t = index.symbols[id];
    if (!t) { delete lock.tests[id]; changes.tests.removed.push(id); continue; }
    lock.tests[id] = { ...lock.tests[id], bodyHash: t.bodyHash, intentHash: t.intentHash, ...acc };
    changes.tests.changed.push({ id, what: ["body"] });
  }
  return res(true);
}

/** The open reopen of a task (0.9): its last `reopened[]` item without `closedAt`, else null. */
export function openReopen(lt) {
  const r = Array.isArray(lt?.reopened) ? lt.reopened.at(-1) : null;
  return r && !r.closedAt ? r : null;
}
const ownsLockTest = (t, T) => t.task === T || (t.ac || []).some((a) => a.startsWith(T + ".AC"));

/**
 * Reopen (0.9, human-only; pure; same result shape as planApproval). The human confirms what the recheck notes of an
 * active change list (written by `note apply` after an amendment): per task, the locked tests of the changed ACs go back
 * to stage `reopened` (plus, for a contract change, the tests covering the listed symbols), the listed skeleton symbols
 * get a `reopen` marker, and the done record moves into `tasks[T].reopened[]` history. A recheck with nothing to unlock
 * (wording only) just closes. Never touches an archived change. Result adds {reopened:[{task, stage, acs, tests,
 * symbols}], nothing:[tasks], notes:[ids], empty}.
 */
function planReopenApproval(opts, lock) {
  const { changeId, tasks = [], notes = [] } = opts;
  const by = opts.by || "human";
  const now = opts.now || nowIso();
  const reasons = [], warnings = [], reopened = [], nothing = [];
  const changes = { symbols: { new: [], changed: [], unchanged: [], removed: [], renamed: [] }, tests: { new: [], changed: [], unchanged: [], removed: [] }, acCoverage: {} };
  let pick = [];
  const res = (ok) => ({ ok, stage: "reopen", change: changeId ?? null, task: null, by, reasons, warnings, changes, lock, reopened, nothing, notes: pick.map((n) => n.id), empty: !reopened.length });
  if (by !== "human") { reasons.push(`reopen is human-only (--by human), not --by ${by}`); return res(false); }
  if (!changeId) { reasons.push("reopen stage needs --change <change-id>"); return res(false); }
  if (opts.archived) { reasons.push(`${changeId} is archived: archived work never reopens; claim it into an open task, or /hitl:approve ${changeId} accept`); return res(false); }
  const pending = notes.filter((n) => n.kind === "recheck" && n.status === "reopen pending");
  if (opts.noteId) {
    const n = notes.find((x) => x.id === opts.noteId);
    if (!n) { reasons.push(`${opts.noteId} not found in ${changeId}'s notes`); return res(false); }
    if (!pending.includes(n)) { reasons.push(`${opts.noteId} is ${n.kind === "recheck" ? n.status : `a ${n.kind} note (${n.status})`}, not a recheck waiting for reopen`); return res(false); }
    pick = [n];
  } else pick = pending;
  if (!pick.length) { reasons.push(`no recheck note of ${changeId} waits for reopen (hitl-index note apply writes one after an amendment)`); return res(false); }
  const per = new Map();
  const takeovers = []; // 0.17: {task, tests, refs, note, amend} — locked tests of other tasks a new task takes over
  for (const n of pick) for (const r of n.meta?.reopen || []) {
    if (r.stage === "takeover") { takeovers.push({ ...r, note: n.id, amend: n.meta?.amend || null }); continue; }
    const e = per.get(r.task) || { task: r.task, stage: null, acs: new Set(), symbols: new Set(), newAc: new Set() };
    if (r.stage === "skeleton" || (r.stage === "tests" && e.stage !== "skeleton")) e.stage = r.stage;
    for (const a of r.acs || []) e.acs.add(a);
    for (const x of r.symbols || []) e.symbols.add(x);
    for (const x of r.newAc || []) e.newAc.add(x);
    per.set(r.task, e);
  }
  const noteIds = pick.map((n) => n.id).join(",");
  for (const e of per.values()) {
    if (!e.stage) continue;
    const t = tasks.find((x) => x.id === e.task && x.change === changeId);
    if (!t) { reasons.push(`${e.task} is not a task of ${changeId} anymore`); continue; }
    if (t.archived) { reasons.push(`${e.task} is archived: archived work never reopens`); continue; }
    for (const sc of e.newAc) {
      const acs = (t.acs || []).filter((a) => (a.reqs || []).includes(sc));
      if (!acs.length) reasons.push(`${e.task} has no AC for ${sc} yet: /hitl:tasks ${changeId} update first`);
      for (const a of acs) e.acs.add(a.id);
    }
  }
  for (const x of takeovers) {
    const t = tasks.find((y) => y.id === x.task && y.change === changeId);
    if (!t) reasons.push(`${x.task} (takes over ${(x.tests || []).length} test(s)) is not a task of ${changeId} anymore`);
    else if (t.archived || t.status === "dropped") reasons.push(`${x.task} is ${t.archived ? "archived" : "dropped"}: it cannot take over tests`);
  }
  if (reasons.length) return res(false);
  // 0.17: a take-over moves a locked test of another task (a done task of this change, or a task of an archived change)
  // to the new task, stage reopened: the new task rewrites it to its own AC (or deletes it) and locks it at its tests
  // stage. The old task keeps its done record; its lock entry lists what was taken over.
  for (const x of takeovers) {
    const moved = [];
    for (const id of x.tests || []) {
      const l = lock.tests[id];
      if (!l) { warnings.push(`${id.slice(id.indexOf("#") + 1)} is not locked any more: nothing to take over`); continue; }
      if (l.task === x.task) { warnings.push(`${id.slice(id.indexOf("#") + 1)} already belongs to ${x.task}`); continue; }
      const from = l.task;
      lock.tests[id] = { ...l, task: x.task, stage: "reopened", reopenedAt: now, reopenNote: x.note, lockedBodyHash: l.bodyHash ?? null,
        takenFrom: { task: from, ac: l.ac || [], ref: (x.refs || {})[id] ?? null, at: now, note: x.note, ...(x.amend ? { amend: x.amend } : {}) } };
      changes.tests.changed.push({ id, what: ["takeover"] });
      if (from && lock.tasks[from]) lock.tasks[from] = { ...lock.tasks[from], takenOver: [...(lock.tasks[from].takenOver || []), { at: now, note: x.note, to: x.task, tests: [id] }] };
      moved.push(id);
    }
    if (moved.length) reopened.push({ task: x.task, stage: "takeover", acs: [], tests: moved.sort(), symbols: [], from: [...new Set(moved.map((id) => lock.tests[id].takenFrom.task))].sort() });
  }
  for (const e of [...per.values()].sort((a, b) => a.task.localeCompare(b.task, "en", { numeric: true }))) {
    const T = e.task;
    if (!e.stage) { nothing.push(T); continue; }
    const lt = { ...(lock.tasks[T] || { file: null, risk: "high", skeletonAt: null, testsAt: null, doneAt: null, doneBodyHashes: {} }) };
    const open = openReopen(lt);
    if (open && String(open.note).split(",").some((x) => pick.some((n) => n.id === x))) { warnings.push(`${T} is already reopened by ${open.note}`); continue; }
    const syms = [...e.symbols].filter((id) => lock.symbols[id]).sort();
    for (const id of [...e.symbols].filter((id) => !lock.symbols[id])) warnings.push(`${id.slice(id.indexOf("#") + 1)} is not locked any more: nothing to unlock`);
    const tests = Object.entries(lock.tests).filter(([, x]) => x.stage === "locked" && ownsLockTest(x, T)
      && ((x.ac || []).some((a) => e.acs.has(a)) || (x.covers || []).some((c) => syms.includes(c)))).map(([id]) => id).sort();
    const stage = syms.length ? "skeleton" : tests.length || e.acs.size ? "tests" : null;
    if (!stage) { nothing.push(T); continue; }
    for (const id of syms) { lock.symbols[id] = { ...lock.symbols[id], reopen: { at: now, note: noteIds } }; changes.symbols.changed.push({ id, what: ["reopen"] }); }
    for (const id of tests) {
      const x = lock.tests[id];
      lock.tests[id] = { ...x, stage: "reopened", reopenedAt: now, reopenNote: noteIds, lockedBodyHash: x.bodyHash ?? null };
      changes.tests.changed.push({ id, what: ["reopened"] });
    }
    const item = { at: now, by, note: noteIds, change: changeId, acs: [...e.acs].sort(), symbols: syms, tests, pending: stage === "skeleton" ? ["skeleton", "tests"] : ["tests"],
      prev: { doneAt: lt.doneAt ?? null, doneBodyHashes: lt.doneBodyHashes || {} } };
    lt.reopened = [...(Array.isArray(lt.reopened) ? lt.reopened : []), item];
    lt.doneAt = null;
    lt.doneBodyHashes = {};
    lock.tasks[T] = lt;
    reopened.push({ task: T, stage, acs: item.acs, tests, symbols: syms });
  }
  return res(true);
}

export function defaultStage(lock, taskId) {
  const t = lock.tasks[taskId];
  if (!t || !t.skeletonAt) return "skeleton";
  if (!t.testsAt) return "tests";
  return "done";
}

const SENTINEL = "TODO(impl)";

/**
 * Plan an approval. Pure: returns {ok, stage, reasons[], changes, lock(new)}.
 * opts: {taskId, stage?, symbols?:[refs], by:"human"|"auto"|"human-override", force?, index, lock, state, config, task, tasks, statuses, api?, now?}
 * Stages "intent" and "accept" take {changeId} instead of taskId (planIntentApproval, planAcceptApproval); --force
 * does not apply to them.
 */
export function planApproval(opts) {
  const { taskId, index, state = {}, config = {}, task, statuses, api } = opts;
  const by = opts.by || "human";
  const now = opts.now || nowIso();
  const lock = normalizeLock(JSON.parse(JSON.stringify(opts.lock || emptyLock())));
  const stage = opts.stage || (opts.changeId ? "intent" : defaultStage(lock, taskId));
  const reasons = [];
  const changes = { symbols: { new: [], changed: [], unchanged: [], removed: [], renamed: [] }, tests: { new: [], changed: [], unchanged: [], removed: [] }, acCoverage: {} };
  const warnings = [];
  let noteAcks = [], blockedBy = [];
  const extra = {};
  const res = (ok) => ({ ok, stage, task: taskId, by, reasons, warnings, changes, lock, noteAcks, blockedBy, ...extra });

  if (opts.ack?.length && by !== "human") { reasons.push(`--ack is human-only (--by human), not --by ${by}`); return res(false); }
  if (CHANGE_STAGES.includes(stage) || opts.changeId) {
    if (!CHANGE_STAGES.includes(stage)) { reasons.push(`--change approves only the intent, accept or reopen stage, not "${stage}"`); return res(false); }
    if (taskId) { reasons.push(`${stage} stage takes --change <change-id>, not a task id`); return res(false); }
    return stage === "accept" ? planAcceptApproval(opts, lock) : stage === "reopen" ? planReopenApproval(opts, lock) : planIntentApproval(opts, lock);
  }
  if (!STAGES.includes(stage)) { reasons.push(`unknown stage "${stage}" (skeleton|tests|done|intent|accept|reopen)`); return res(false); }
  if (!index?.symbols) { reasons.push("index missing: run hitl-index index --all"); return res(false); }
  if (!task && !lock.tasks[taskId]) { reasons.push(`task ${taskId} not found in tasks/*.md`); return res(false); }

  // 0.9 notes inbox: an open note (or a recheck waiting for reopen) whose refs touch T refuses every task stage, even
  // with --force. Only a human --ack (per task), dismiss, defer, apply or reopen releases it.
  if (task) {
    const r = checkNotes(opts.notes || [], opts.ack || [], { index, lock, task, api, stage });
    reasons.push(...r.reasons); warnings.push(...r.warnings); noteAcks = r.acks; blockedBy = r.blockedBy;
    if (reasons.length) return res(false);
  } else if (opts.ack?.length) { reasons.push("--ack needs the task in a tasks file"); return res(false); }
  // 0.21: a task of a draft set (or new/edited in an open tasks brief update) is not built: no skeleton or tests lock,
  // even with --force (opts.tasksHold = {message}, from lib/tasksbrief.mjs tasksHolds)
  if (opts.tasksHold && (stage === "skeleton" || stage === "tests")) { reasons.push(opts.tasksHold.message); extra.code = "TASKS_NOT_APPROVED"; return res(false); }

  const risk = taskRisk(task, lock, taskId);
  if (!APPROVERS.includes(by)) { reasons.push(`--by must be one of ${APPROVERS.join("|")}`); return res(false); }
  if (by === "auto" && risk === "high") { reasons.push("auto approval only for low-risk tasks"); return res(false); }
  if (by === OVERRIDE && stage === "done") { reasons.push("human-override covers skeleton and tests only; done needs /hitl:approve " + taskId + " done after the review"); return res(false); }

  const hosts = methodHosts(index);
  const allIds = taskSymbolIds(index, taskId, task, api, hosts); // incl. tagged classes (locked for sig/intent drift)
  // 0.29: code kinds plus data symbols (module constants, classes/types without methods)
  const symIds = allIds.filter((id) => countsAsCode(index, id, hosts));
  const isData = (id) => isDataSymbol(index, id, hosts);
  const testIds = taskTestIds(index, taskId, symIds);
  // tests owned by another task (its @ac / @task / lock) that cover T's symbols: regression checks T runs, never re-locks
  const ownTestIds = testIds.filter((id) => [null, taskId].includes(testOwner(index, lock, id)));
  const lt = lock.tasks[taskId] || { file: task?.file || null, risk, skeletonAt: null, testsAt: null, doneAt: null, doneBodyHashes: {} };
  lt.file = task?.file || lt.file || null;
  lt.risk = risk;

  if (stage === "skeleton") {
    const nm = (id) => id.slice(id.indexOf("#") + 1);
    const pairs = renamePairs(index, lock).filter((p) => p.task === taskId);
    const pairOf = (ref) => pairs.find((p) => p.from === ref || nm(p.from) === ref);
    if (task?.parseErrors?.length) reasons.push(`tasks file parse errors: ${task.parseErrors.map((e) => e.message || e).join("; ")}`);
    // --symbols: only the picked symbols' rows and tags are checked (a done, tag-stripped task can claim one symbol)
    const scope = new Set(allIds);
    const listed = opts.symbols?.length ? new Set(opts.symbols.flatMap((ref) => { const r = preferIn(resolveWith(api, index, ref), scope); const p = pairOf(ref); return [ref, r?.id, p?.to, p?.from]; }).filter(Boolean)) : null;
    for (const sym of task?.symbols || []) {
      if (sym.change === "remove") continue; // 0.17: deleted by the task, never a stub of it
      const r = resolveWith(api, index, sym.ref, sym.file);
      const rn = !r && pairOf(sym.ref);
      if (listed && !listed.has(sym.ref) && !(r?.id && listed.has(r.id)) && !(rn && (listed.has(rn.to) || listed.has(rn.from)))) continue;
      if (rn) reasons.push(`symbol ${sym.ref} was renamed to ${nm(rn.to)}: update its ### Symbols row in ${task.file || "the tasks md"} (and any @covers/@calls naming it)`);
      else if (!r) reasons.push(`symbol ${sym.ref} not found in index (expected in ${sym.file})${/\.py$/.test(sym.file || "") && /^_*[a-z]\w*$/.test(sym.ref) ? "; a Python module variable is indexed only when its name is UPPER_CASE or it is annotated Final" : ""}`);
      else if (r.ambiguous) reasons.push(`symbol ${sym.ref} is ambiguous: ${r.ambiguous.join(", ")}`);
      else if (!(index.symbols[r.id].tags?.task || []).includes(taskId)) reasons.push(`symbol ${sym.ref} has no @task ${taskId} tag`);
      // 0.30: a row marked `notest` is written as the `@notest` tag (the tag is what counts; the row only carries it)
      else if (sym.notest != null && index.symbols[r.id].tags?.notest == null) warnings.push(`NOTEST_ROW ${sym.ref}: its ### Symbols row says notest but its docstring has no @notest tag: add \`@notest${sym.notest ? ` ${sym.notest}` : ""}\` or it needs tests`);
    }
    // 0.16: what an AC needs depends on its test decision (testplan.mjs): new → a stub with its @ac; shared:<ACk> → one
    // stub carrying both @ac ids; covered:<ref> → the ref resolves to an indexed test; none / manual → nothing
    const hasAcs = (id, want) => want.every((a) => (index.symbols[id].tags?.ac || []).includes(a));
    const allTests = Object.keys(index.symbols).filter((id) => isTest(index.symbols[id]));
    for (const ac of task?.acs || []) {
      const cov = allTests.filter((t) => hasAcs(t, [ac.id]));
      changes.acCoverage[ac.id] = cov;
      const p = acPlan(task, ac.id);
      for (const row of p.rows.length ? p.rows : [{ test: "new" }]) {
        const d = row.test || "new";
        if (d === "new" && !cov.length) reasons.push(`${ac.id} has no test stub with @ac ${ac.id}`);
        else if (d === "shared" && p.sharedWith && !allTests.some((t) => hasAcs(t, [ac.id, p.sharedWith])))
          reasons.push(`${ac.id} shares the test of ${p.sharedWith}: no test stub carries both @ac ${p.sharedWith} ${ac.id}`);
        else if (d === "covered" && row.detail && !resolveCovered(index, row.detail).length)
          reasons.push(`${ac.id} covered: ${row.detail} resolves to no indexed test (a test id file#title, a test title, or an AC id with tests)`);
      }
    }
    // 0.17: a rewrite row names the locked test(s) of another task this task takes over (no stub of its own)
    for (const x of rewriteTargets(index, lock, task)) if (!x.ids.length)
      reasons.push(`${x.ac} rewrite: ${x.ref} resolves to no indexed test (a test id file#title, a test title, or the old AC id)`);
    const removes = (task?.symbols || []).some((x) => x.change === "remove");
    if (!symIds.length && !removes) { reasons.push(noSymbolReason(index, taskId, task, api, hosts)); extra.code ??= TASK_NO_SYMBOL; }
    // 0.25: the tag decides the owner; the file only warns. Test support is expected in a test file (the test-author
    // reads and writes only test files); outside one the human confirms it by approving (e.g. a Rust #[cfg(test)] module)
    const globs = config?.testGlobs ? config : DEFAULTS;
    for (const id of symIds) {
      if (listed && !listed.has(id)) continue;
      const s = index.symbols[id];
      if (s.tags?.impl === TEST_SUPPORT && !isTestFile(s.file, globs))
        warnings.push(`IMPL_OWNER_FILE ${supportOutsideTests(s)}`);
      else if (s.tags?.impl === "agent" && isTestFile(s.file, globs))
        warnings.push(`IMPL_OWNER_FILE ${s.name}: @impl agent in the test file ${s.file}, which the implementer never edits: a fixture, fake or test helper is @impl test-author`);
    }
    if (reasons.length && !opts.force) return res(false);

    // Locked symbols of T gone from the index are pruned (all of them, or only the listed ones with --symbols).
    // Rename pairs (renamePairs) move their entry to the new id instead; in scope when either old or new ref is listed.
    const renamedFrom = new Set(pairs.map((p) => p.from));
    const gone = Object.keys(lock.symbols).filter((id) => lockedTasks(lock.symbols[id]).includes(taskId) && !index.symbols[id] && !renamedFrom.has(id));
    let pick = allIds, prune = gone, renames = pairs;
    if (opts.symbols?.length) {
      pick = []; prune = []; renames = [];
      for (const ref of opts.symbols) {
        const r = preferIn(resolveWith(api, index, ref), new Set(allIds));
        if (r?.id) { pick.push(r.id); const p = pairs.find((x) => x.to === r.id); if (p) renames.push(p); continue; }
        const p = pairOf(ref);
        if (p) { renames.push(p); pick.push(p.to); continue; }
        const g = gone.filter((id) => id === ref || id.endsWith("#" + ref));
        if (g.length === 1) prune.push(g[0]);
        else reasons.push(`--symbols: ${ref} not resolvable`);
      }
      if (reasons.length) return res(false);
      pick = [...new Set(pick)]; renames = [...new Set(renames)];
    }
    const before = reasons.length;
    for (const p of renames) {
      const refs = referencesTo(index, p.from, (t, f) => resolveWith(api, index, t, f));
      if (refs.length) reasons.push(`${nm(p.from)} was renamed to ${nm(p.to)} but the old name is still referenced by ${refs.map((x) => index.symbols[x]?.name || x).join(", ")}: update those callers/@calls/@covers (and the tasks md ### Symbols row) first`);
    }
    if (reasons.length > before) return res(false); // old name still referenced: refused even with --force
    const renameTo = new Map(renames.map((p) => [p.to, p.from]));
    const referenced = new Set();
    for (const id of prune) {
      const refs = referencesTo(index, id, (t, f) => resolveWith(api, index, t, f));
      if (!refs.length) continue;
      referenced.add(id);
      reasons.push(`${id.slice(id.indexOf("#") + 1)} was removed but is still referenced by ${refs.map((x) => index.symbols[x]?.name || x).join(", ")}: restore it or update those callers/@calls/@covers before pruning it from the lock`);
    }
    if (reasons.length && !opts.force) return res(false);
    for (const id of prune) {
      if (referenced.has(id)) continue;
      delete lock.symbols[id];
      if (lt.doneBodyHashes) delete lt.doneBodyHashes[id];
      if (lt.skeletonBodyHashes) delete lt.skeletonBodyHashes[id];
      changes.symbols.removed.push(id);
    }
    // 0.29: the skeleton approval locks the body of each data symbol (its value, members or fields) per task; a full
    // approval rewrites the task's record, a --symbols approval updates only the picked ones. A data symbol with an
    // open `TODO(impl)` line (fields to define) is implement work: recorded as null (approved, body not locked).
    const prevData = { ...(lt.skeletonBodyHashes || {}) };
    if (!opts.symbols?.length) delete lt.skeletonBodyHashes;
    const lockData = (id, from) => {
      if (!isData(id)) { if (lt.skeletonBodyHashes) delete lt.skeletonBodyHashes[id]; return false; }
      const before = prevData[id] ?? (from ? prevData[from] : undefined);
      if (from && lt.skeletonBodyHashes) delete lt.skeletonBodyHashes[from];
      const s = index.symbols[id];
      (lt.skeletonBodyHashes ||= {})[id] = s.dataTodo ? null : s.bodyHash;
      if (s.dataTodo) warnings.push(`${s.name}: data with an open TODO(impl) line: its body is not locked by this approval; the implementer completes it and the done record locks it`);
      return before != null && !s.dataTodo && before !== s.bodyHash;
    };
    for (const id of pick) {
      const s = index.symbols[id];
      const from = renameTo.get(id);
      const prev = lock.symbols[id] || (from && lock.symbols[from]);
      const dataChanged = lockData(id, from);
      let entry = { task: taskId, impl: s.tags?.impl || "agent", signature: s.signature, intent: s.intent, todos: s.todos || [],
        sigHash: s.sigHash, intentHash: s.intentHash, todoHash: s.todoHash, prio: s.tags?.prio ?? undefined, approvedAt: now, approvedBy: by };
      // approval history: a symbol modified by a later task keeps the earlier tasks (written only once there are two)
      const hist = [...new Set([...lockedTasks(prev).filter((t) => t !== taskId), taskId])];
      if (hist.length > 1) entry.tasks = hist;
      entry.intentLog = appendIntentLog(prev, s, { task: taskId, stage: "skeleton", at: now });
      // 0.25: a test-support body locked at a tests stage stays locked until the next tests lock (like a locked test)
      if (prev?.support && entry.impl === TEST_SUPPORT) entry.support = prev.support;
      if (from) {
        entry = { ...prev, ...entry, renamedFrom: from };
        delete lock.symbols[from];
        if (lt.doneBodyHashes?.[from]) { lt.doneBodyHashes[id] = lt.doneBodyHashes[from]; delete lt.doneBodyHashes[from]; }
        changes.symbols.renamed.push({ from, to: id });
      } else if (!prev) changes.symbols.new.push(id);
      else {
        const what = [];
        if (prev.sigHash !== s.sigHash) what.push("sig");
        if (prev.intentHash !== s.intentHash) what.push("intent");
        if (prev.todoHash !== s.todoHash) what.push("todo");
        if (prev.impl !== entry.impl) what.push("impl");
        if (dataChanged) what.push("data");
        if (what.length) changes.symbols.changed.push({ id, what }); else changes.symbols.unchanged.push(id);
      }
      lock.symbols[id] = entry;
    }
    if (!opts.symbols?.length) {
      for (const id of ownTestIds) {
        const t = index.symbols[id];
        const prev = lock.tests[id];
        // never downgrade locked tests; a test the human reopened stays reopened until /hitl:approve <T> tests
        if (prev && (prev.stage === "locked" || prev.stage === "reopened")) { changes.tests.unchanged.push(id); continue; }
        const entry = testEntry(index, t, taskId, "stub", now, by);
        if (!prev) changes.tests.new.push(id);
        else if (prev.bodyHash !== entry.bodyHash || prev.intentHash !== entry.intentHash) changes.tests.changed.push({ id, what: ["body"] });
        else changes.tests.unchanged.push(id);
        lock.tests[id] = entry;
      }
    }
    lt.skeletonAt = now;
    // 0.9: re-approved symbols lose their reopen marker (entries are rebuilt above); none left → the skeleton step is done
    const reo = openReopen(lt);
    if (reo?.pending?.includes("skeleton") && !Object.values(lock.symbols).some((l) => lockedTasks(l).includes(taskId) && l.reopen))
      lt.reopened = [...lt.reopened.slice(0, -1), { ...reo, pending: reo.pending.filter((x) => x !== "skeleton") }];
  } else if (stage === "tests") {
    if (!lt.skeletonAt && !opts.force) { reasons.push(`skeleton of ${taskId} not approved yet: /hitl:approve ${taskId}`); return res(false); }
    const reo = openReopen(lt);
    if (reo?.pending?.includes("skeleton")) { reasons.push(`${taskId} skeleton is reopened (${reo.note}): /hitl:skeleton ${taskId}, then /hitl:approve ${taskId} skeleton, before the tests`); return res(false); }
    const runs = state.runs || {};
    // Re-lock (tests already locked once): red is required only for the first lock. Tests added later
    // (mutation killers, fix-loop regressions) may already be green; they still need a fresh run.
    const relock = !!lt.testsAt;
    const active = ownTestIds.filter((id) => index.symbols[id].test?.mode === "active");
    // 0.16: a test plan with no new row (every AC none / manual / covered / shared on nothing) needs no own test
    // a rewrite row whose taken-over tests were all deleted (the old behaviour is gone) needs no test of its own
    const liveRewrite = rewriteTargets(index, lock, task).some((x) => x.ids.some((id) => index.symbols[id]));
    const planNeedsTests = !(task?.testPlan || []).length || (task.testPlan || []).some((r) => r.legacy || (r.test || "new") === "new") || liveRewrite;
    if (!active.length && planNeedsTests) reasons.push("no active tests cover the task (fill the stubs with /hitl:test first)");
    // 0.25: test support (@impl test-author) is written before the tests lock, so the RED check runs through real
    // fixtures and fakes; it is locked below together with the tests
    // all task symbols, as status.mjs: a support class that gained methods in /hitl:test no longer counts as code
    const support = allIds.filter((id) => isTestSupport(index.symbols[id], lock.symbols[id]));
    for (const id of support) {
      const s = index.symbols[id];
      const left = s.stub ? "the TODO(impl) sentinel" : openStepsFor(index, lock, id, taskId) ? "open TODO(impl) steps" : null;
      if (left) reasons.push(`${s.name}: test support (@impl test-author) still has ${left}: the test-author writes it in /hitl:test ${taskId} before the tests lock`);
    }
    // 0.16 RED table: assertion-failed (the assertion ran and failed) · reached-stub (only the TODO(impl) sentinel was
    // hit: the test reaches the code, its assertion is not yet shown to work) · passes (allowed only for @kind regression
    // at the first lock, or on a re-lock) · broken · skipped · no-run · stale
    const red = [];
    // 0.29: data written in the skeleton (a constant, an enum, a dataclass) already holds its final value, so a test of
    // a data-only task, or a test that covers only data symbols, may pass at the first lock
    const code = symIds.filter((id) => !support.includes(id));
    const dataOnly = code.length > 0 && code.every(isData);
    if (dataOnly) extra.dataOnly = true;
    for (const id of active) {
      const t = index.symbols[id];
      const r = runs[id];
      const name = t.name || id;
      const regression = t.tags?.kind === "regression";
      const cv = coversOf(index, t);
      const ofData = dataOnly || (cv.length > 0 && cv.every(isData));
      const row = (result) => red.push({ id, name: t.test?.titlePath?.at(-1) ?? name, ac: t.tags?.ac || [], kind: t.tags?.kind || "example", result });
      if (!r) { row("no-run"); reasons.push(`${name}: no recorded run (hitl-index test --task ${taskId})`); }
      else if (r.testBodyHash !== t.bodyHash) { row("stale"); reasons.push(`${name}: run is stale (test changed since last run)`); }
      else if (r.outcome === "pass" && !relock && !regression && !ofData) { row("passes"); reasons.push(`${name}: passes against the stub (vacuous test; a test of unchanged behaviour is @kind regression)`); }
      else if (r.outcome === "error" && !String(r.message || "").includes(SENTINEL)) { row("broken"); reasons.push(`${name}: errors without the TODO(impl) sentinel: ${r.message || ""}`); }
      else if (r.outcome === "skip") { row("skipped"); reasons.push(`${name}: skipped`); }
      // 0.9: a reopened test that was rewritten must fail against the current code (it shows the new behaviour)
      else if (lock.tests[id]?.stage === "reopened" && t.bodyHash !== lock.tests[id].lockedBodyHash && r.outcome === "pass") {
        row("passes");
        reasons.push(`${name}: rewritten after the reopen but passes against the current code; it must fail to show the new behaviour (the human may add --force when the code already does it)`);
      } else row(r.outcome === "pass" ? (relock ? "passes" : regression ? "passes (regression)" : ofData ? "passes (data)" : "passes") : r.outcome === "error" ? "reached-stub" : "assertion-failed");
    }
    // 0.16: covered/shared rows hold at the lock; tests added after the skeleton (extras) name the defect they catch
    for (const ac of task?.acs || []) {
      const p = acPlan(task, ac.id);
      for (const row of p.rows) {
        if (row.test === "covered" && row.detail) {
          const ids = resolveCovered(index, row.detail);
          if (!ids.length) reasons.push(`${ac.id} covered: ${row.detail} resolves to no indexed test`);
          else if (!ids.some((id) => index.symbols[id].test?.mode === "active")) reasons.push(`${ac.id} covered: ${row.detail} is not an active test (todo/skip)`);
        } else if (row.test === "shared" && p.sharedWith && !active.some((id) => [ac.id, p.sharedWith].every((a) => (index.symbols[id].tags?.ac || []).includes(a))))
          warnings.push(`${ac.id} shares the test of ${p.sharedWith}, but no active test carries both @ac ${p.sharedWith} ${ac.id}`);
        else if ((row.test || "new") === "new" && row.author !== "human" && !active.some((id) => (index.symbols[id].tags?.ac || []).includes(ac.id)))
          warnings.push(`${ac.id} (new) has no active test yet`);
      }
    }
    // 0.17: a rewrite row's tests are taken over first (the human's reopen moves them to this task), then rewritten to
    // this AC (or deleted when the AC says the old behaviour is gone)
    for (const x of rewriteTargets(index, lock, task)) {
      const notYet = x.ids.filter((id) => lock.tests[id]?.stage === "locked" && lock.tests[id].task !== taskId);
      if (notYet.length) { reasons.push(`${x.ac} rewrite: ${notYet.map((id) => index.symbols[id]?.test?.titlePath?.at(-1) || id).join(", ")} is still locked by ${[...new Set(notYet.map((id) => lock.tests[id].task))].join(", ")}: it is taken over first (the human types /hitl:approve ${task?.change || "<change>"} reopen)`); continue; }
      const live = x.ids.filter((id) => index.symbols[id]);
      if (live.length && !live.some((id) => (index.symbols[id].tags?.ac || []).includes(x.ac))) reasons.push(`${x.ac} rewrite: the taken-over test(s) still carry the old @ac; rewrite them to @ac ${x.ac} (or delete them when the old behaviour is gone)`);
    }
    const budget = testBudget(index, lock, task, active);
    // a pre-0.16 test plan (no `test` column) keeps the old rule: extras without @catches are listed, not refused
    const legacyPlan = !(task?.testPlan || []).some((r) => !r.legacy);
    for (const x of budget.extras) if (!x.catches) (legacyPlan ? warnings : reasons).push(`${x.name}: a test added after the skeleton needs @catches <the defect it catches> (extras only with a named defect)`);
    if (budget.over) warnings.push(`test budget: ${budget.tests} active tests > ${budget.limit} (${budget.newRows} new rows + 2)${budget.extras.length ? `; extras: ${budget.extras.map((x) => `${x.name} (${x.catches || "no defect named"})`).join("; ")}` : ""}`);
    // 0.16: one test name twice in a test file (Python keeps only the last definition) blocks the lock
    for (const d of duplicateTestNames(index, [...new Set(ownTestIds.map((id) => index.symbols[id].file))]))
      reasons.push(`duplicate test name ${d.name} in ${d.file} (${d.ids.length}×): ${d.suggestion}`);
    extra.red = red; extra.budget = budget;
    if (support.length) extra.support = support;
    if (reo?.pending?.includes("tests")) {
      for (const ac of reo.acs || []) if (!active.some((id) => (index.symbols[id].tags?.ac || []).includes(ac))) reasons.push(`${ac} (reopened) has no active test`);
      // only the reopened tests may change while the reopen is open
      for (const id of ownTestIds) {
        const l = lock.tests[id];
        if (l?.stage === "locked" && l.bodyHash && index.symbols[id].bodyHash !== l.bodyHash) reasons.push(`${index.symbols[id].name || id}: locked test changed but was not reopened by ${reo.note}`);
      }
    }
    if (reasons.length && !opts.force) return res(false);
    for (const id of Object.keys(lock.tests)) {
      if (lock.tests[id].task === taskId && !index.symbols[id]) { delete lock.tests[id]; changes.tests.removed.push(id); }
    }
    for (const id of ownTestIds) {
      const t = index.symbols[id];
      const prev = lock.tests[id];
      const entry = testEntry(index, t, taskId, "locked", now, by);
      if (!prev) changes.tests.new.push(id);
      else if (prev.stage !== "locked" || prev.bodyHash !== entry.bodyHash) changes.tests.changed.push({ id, what: prev.stage !== "locked" ? ["stage"] : ["body"] });
      else changes.tests.unchanged.push(id);
      lock.tests[id] = entry;
    }
    for (const id of support) {
      const s = index.symbols[id], l = lock.symbols[id];
      if (!l) { warnings.push(`${s.name}: test support is not in the lock (approve the skeleton first); its body was not locked`); continue; }
      if (l.support?.bodyHash === s.bodyHash && l.support.task === taskId) { changes.symbols.unchanged.push(id); continue; }
      lock.symbols[id] = { ...l, support: { task: taskId, bodyHash: s.bodyHash, lockedAt: now, lockedBy: by } };
      changes.symbols.changed.push({ id, what: ["support"] });
    }
    lt.testsAt = now;
    if (reo?.pending?.includes("tests")) lt.reopened = [...lt.reopened.slice(0, -1), { ...reo, pending: reo.pending.filter((x) => x !== "tests") }];
  } else if (stage === "done") {
    // 0.16: manual checks of the test plan, listed for the human's confirmation
    // (a `manual!` row on a security/concurrency/data task: listed with the human's override reason, 0.20)
    const ovr = new Map(testOverrides(task).filter((x) => x.test === "manual").map((x) => [x.ac, x.reason]));
    extra.manual = (task?.acs || []).flatMap((a) => rowsOf(task, a.id).filter((r) => r.test === "manual" && r.detail)
      .map((r) => ({ ac: a.id, check: r.detail, ...(r.override && ovr.has(a.id) ? { override: r.reason } : {}) })));
    const reo = openReopen(lt);
    if (reo?.pending?.length) { reasons.push(`${taskId} is reopened (${reo.note}, ${reo.pending.join(" then ")} pending): ${reo.pending[0] === "skeleton" ? `/hitl:skeleton ${taskId}` : `/hitl:test ${taskId}`} first`); return res(false); }
    const rv0 = state.reviews?.[taskId];
    const rv = reo && rv0 && String(rv0.at || "") < reo.at ? null : rv0; // a review older than the reopen is stale
    if (by === "auto" && rv?.verdict !== "PASS") { reasons.push("auto done-approval requires review verdict PASS"); return res(false); }
    // per-task status: a symbol shared with another task is judged on T's work (T's TODO steps, review, done record)
    const st = { ...(statuses?.symbols || {}), ...(statuses?.tasks?.[taskId]?.symbolStatus || {}) };
    // test support from all task symbols (as the tests stage): a support class with methods does not count as code
    const supportIds = allIds.filter((id) => !symIds.includes(id) && isTestSupport(index.symbols[id], lock.symbols[id]));
    for (const id of [...symIds, ...supportIds]) {
      const s = st[id]?.status;
      const okGreen = s === "green" && rv?.verdict === "PASS" && !mutationRequiredFor(config, risk);
      if (isTestSupport(index.symbols[id], lock.symbols[id])) { // 0.25: test support is done once locked with the tests
        if (s !== "done") reasons.push(`${index.symbols[id].name}: test support is ${s || "unknown"} (${(st[id]?.reasons || []).join("; ") || "not locked with the tests"})`);
        continue;
      }
      if (st[id]?.legacyData) continue; // 0.29: a data symbol of a skeleton approved before 0.29 does not gate done
      if (s === "verified" || s === "done" || okGreen) continue;
      // 0.30: an approved @notest mark makes a symbol without a direct test verified by the review alone (status.mjs);
      // a mark added after the approval counts only once the human re-approves the intent
      const mark = noTestMark(index.symbols[id], lock.symbols[id]);
      const hint = mark && !mark.approved ? `; @notest is not approved yet: the human re-approves it with /hitl:approve ${taskId} skeleton ${index.symbols[id].name}` : "";
      reasons.push(`${index.symbols[id].name}: status ${s || "unknown"} (needs verified)${hint}`);
    }
    // 0.17: a remove row is done only when the symbol is gone from the code
    for (const id of removeStillPresent(index, task)) reasons.push(`REMOVE_STILL_PRESENT: ${id.slice(id.indexOf("#") + 1)} (a remove row of ${taskId}) still exists in ${id.slice(0, id.indexOf("#"))}`);
    if (!symIds.length && !(task?.symbols || []).some((x) => x.change === "remove")) { reasons.push(noSymbolReason(index, taskId, task, api, hosts)); extra.code ??= TASK_NO_SYMBOL; }
    if (reasons.length && !opts.force) return res(false);
    lt.doneAt = now;
    // 0.17: the symbols its remove rows deleted leave the lock (the done record of the task that built them stays)
    for (const r of (task?.symbols || []).filter((x) => x.change === "remove")) {
      const id = `${r.file}#${r.ref}`;
      if (!index.symbols[id] && lock.symbols[id]) { delete lock.symbols[id]; changes.symbols.removed.push(id); }
    }
    if (reo) lt.reopened = [...lt.reopened.slice(0, -1), { ...reo, closedAt: now }];
    lt.doneBodyHashes = {};
    for (const id of [...symIds, ...supportIds]) { lt.doneBodyHashes[id] = index.symbols[id].bodyHash; changes.symbols.unchanged.push(id); }
  }
  if (by === OVERRIDE) { lt.override = true; lt.overrideAt = now; }
  lock.tasks[taskId] = lt;
  return res(true);
}

const noteName = (n) => `${n.id} (${n.title})`;
/** Notes check of a task approval: reasons (blocking notes, bad --ack), warnings (no-refs notes, acked notes), acks to record. */
function checkNotes(notes, ack, { index, lock, task, api, stage }) {
  const reasons = [], warnings = [], acks = [], blockedBy = [];
  const chg = task.change || "<change>";
  // 0.12: a note from another change blocks every task approval of this change (no --ack, no --force)
  const w = changeWait(notes);
  if (w.blocked) {
    for (const id of ack) if (notes.some((n) => n.id === id && n.source)) reasons.push(`--ack ${id}: a note from another change cannot be acked; it blocks the whole change`);
    reasons.push(...waitReasons(chg, w));
    for (const x of w.waits) for (const id of x.notes) { const n = notes.find((y) => y.id === id); blockedBy.push({ note: id, title: n.title, status: n.status, source: x.source, wait: x.state, apply: applyCommand(chg, n) }); }
    for (const n of w.amend) blockedBy.push({ note: n.id, title: n.title, status: n.status, source: n.source, wait: "amend", apply: applyCommand(chg, n) });
  }
  const nb = blockingNotes(notes, noteCtxFor(index, lock, task, api));
  for (const id of ack) {
    const n = notes.find((x) => x.id === id);
    if (n?.source) { if (!w.blocked) reasons.push(`--ack ${id}: ${noteName(n)} comes from ${n.source} and blocks nothing now (status ${n.status})`); continue; }
    const hit = nb.block.find((x) => x.note.id === id) || nb.acked.find((x) => x.note.id === id);
    if (!n) reasons.push(`--ack ${id}: no such note in ${chg}`);
    else if (n.status === "reopen pending") reasons.push(`--ack ${id}: ${noteName(n)} is a recheck waiting for /hitl:approve ${chg} reopen ${id} (or dismiss); an ack does not apply`);
    else if (!hit) reasons.push(`--ack ${id}: ${noteName(n)} does not block ${task.id} (status ${n.status})`);
    else if (nb.block.some((x) => x.note.id === id)) acks.push(id);
  }
  for (const x of nb.block) {
    if (ack.includes(x.note.id) && x.note.status === "open") continue;
    blockedBy.push({ note: x.note.id, title: x.note.title, status: x.note.status, via: x.via, apply: applyCommand(chg, x.note) });
    const how = x.note.status === "reopen pending"
      ? `the human confirms it with /hitl:approve ${chg} reopen ${x.note.id}, or /hitl:approve ${chg} dismiss ${x.note.id} <reason>`
      : `apply it (${applyCommand(chg, x.note)}), or /hitl:approve ${task.id} ${stage} --ack ${x.note.id}, or /hitl:approve ${chg} dismiss|defer ${x.note.id}`;
    reasons.push(`_Note_ ${noteName(x.note)} touches ${task.id} via ${x.via.join(", ")}: ${how}`);
  }
  for (const x of nb.acked) warnings.push(`_Note_ ${noteName(x.note)} is open but acked for ${task.id}`);
  for (const x of nb.warn) warnings.push(`_Note_ ${noteName(x.note)} is open and has no refs: check it does not change ${task.id}`);
  return { reasons, warnings, acks, blockedBy };
}

function testEntry(index, t, taskId, stage, now, by) {
  const origin = ["skeleton", "test-author", "human"].includes(t.tags?.origin) ? t.tags.origin : (t.tags?.origin ? "human" : "skeleton");
  const e = { task: taskId, covers: coversOf(index, t), ac: t.tags?.ac || [], kind: t.tags?.kind || "example", stage,
    bodyHash: t.bodyHash, intentHash: t.intentHash, origin };
  if (stage === "locked") { e.lockedAt = now; e.lockedBy = by; }
  return e;
}
