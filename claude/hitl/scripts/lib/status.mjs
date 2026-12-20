// P2 — status machine (§E.6). Pure: computeStatuses(index, lock, state, config, tasks).
import { CODE_KINDS, isTest, coversOf, taskSymbolIds, taskRisk, isOverride, lockedTasks, openReopen, isTestSupport, methodHosts, isDataSymbol, countsAsCode, noTestMark, noTestText } from "./lock.mjs";
import { nextForTask } from "./nextstep.mjs";
import { mutationRequiredFor, isTestFile, DEFAULTS } from "./config.mjs";
import { acPlan, testOverrides } from "./testplan.mjs";
import { archivedChangeOf, removeStillPresent } from "./tasksmd.mjs";
import { resolveRef } from "./graph.mjs";

export const ORDER = ["skeleton", "red", "wip", "green", "verified", "done"];
export const rank = (s) => { const i = ORDER.indexOf(s); return i < 0 ? -1 : i; };
const minStatus = (arr) => arr.reduce((a, b) => (rank(b) < rank(a) ? b : a));

const MAX_DEPTH = 3;
const REV = new WeakMap();
const HOSTS = new WeakMap(); // index -> methodHosts(index), set per computeStatuses call

/** Map symbolId -> test ids covering it directly. */
export function directCoverage(index) {
  const m = new Map();
  for (const [id, s] of Object.entries(index?.symbols || {})) {
    if (!isTest(s)) continue;
    for (const c of coversOf(index, s)) { if (!m.has(c)) m.set(c, []); m.get(c).push(id); }
  }
  return m;
}

/** Callers of id (from index.callers, else reverse of callees), transitive up to depth. */
function callerClosure(index, id, depth = MAX_DEPTH) {
  let rev = REV.get(index); if (!rev) { rev = buildReverse(index); REV.set(index, rev); }
  const seen = new Set([id]); let frontier = [id];
  for (let d = 0; d < depth && frontier.length; d++) {
    const next = [];
    for (const x of frontier) for (const c of rev.get(x) || []) if (!seen.has(c)) { seen.add(c); next.push(c); }
    frontier = next;
  }
  seen.delete(id);
  return [...seen];
}
function buildReverse(index) {
  const rev = new Map();
  const add = (callee, caller) => { if (!rev.has(callee)) rev.set(callee, new Set()); rev.get(callee).add(caller); };
  for (const [id, s] of Object.entries(index.symbols || {})) {
    for (const c of s.callers || []) add(id, c);
    for (const c of s.callees || []) add(c, id);
  }
  return rev;
}

/** Transitive callees (depth-limited) — used to record coveredBodyHashes for a test run. */
export function calleeClosure(index, ids, depth = MAX_DEPTH) {
  const seen = new Set(ids); let frontier = [...ids];
  for (let d = 0; d < depth && frontier.length; d++) {
    const next = [];
    for (const x of frontier) for (const c of index.symbols?.[x]?.callees || []) if (!seen.has(c) && index.symbols[c]) { seen.add(c); next.push(c); }
    frontier = next;
  }
  return [...seen];
}

/**
 * Tests that exercise S. Direct `@covers` first; if none, tests covering a (transitive) caller of S
 * (P2 decision: a test of createUser also exercises findByEmail). Returns {tests, indirect}.
 */
export function testsFor(index, id, cov = directCoverage(index)) {
  const direct = cov.get(id) || [];
  if (direct.length) return { tests: direct, indirect: false };
  const set = new Set();
  for (const c of callerClosure(index, id)) for (const t of cov.get(c) || []) set.add(t);
  return { tests: [...set].sort(), indirect: set.size > 0 };
}

export function isFresh(index, state, testId, symId) {
  const r = state?.runs?.[testId]; const t = index.symbols[testId]; const s = index.symbols[symId];
  return !!(r && t && s && r.testBodyHash === t.bodyHash && r.coveredBodyHashes?.[symId] === s.bodyHash);
}

function tracked(index, lock, extra, hosts) {
  const out = new Set(extra);
  for (const [id, s] of Object.entries(index.symbols || {})) {
    if (isTest(s) || s.kind === "suite" || (s.kind === "type" && !isDataSymbol(index, id, hosts))) continue;
    if ((s.tags?.task || []).length || lock.symbols?.[id]) out.add(id);
  }
  return out;
}

const isDone = (lock, T) => !!lock.tasks?.[T]?.doneAt;

/** Tasks that have started work on symbol id: its `@task` tags, lock approvals, done records and scoped TODO lines. */
export function tasksOfSymbol(index, lock, id) {
  const S = index.symbols?.[id];
  const out = new Set([...(S?.tags?.task || []), ...lockedTasks(lock.symbols?.[id]), ...(S?.todoTasks || []).filter(Boolean)]);
  for (const [T, lt] of Object.entries(lock.tasks || {})) if (lt?.doneBodyHashes?.[id]) out.add(T);
  return [...out].sort();
}

/**
 * Open `TODO(impl)` steps of S that belong to task T. A scoped line (`TODO(impl T-3): …`) belongs to its task; a plain
 * line belongs to every not-done task working on S (conservative: with two open tasks on one symbol, both wait for it).
 * A done task has none.
 */
export function openStepsFor(index, lock, id, T) {
  const S = index.symbols?.[id];
  if (!T || isDone(lock, T) || !(S?.todos || []).length) return 0;
  const scope = S.todoTasks || [];
  return S.todos.filter((_, i) => (scope[i] ? scope[i] === T : true)).length;
}

/**
 * Test state of one symbol for messages and the accept gate: "fresh pass" (every active covering test ran fresh and
 * passed), "failing" (a fresh run failed or errored), "stale" (a run is missing or older than the code/test), or
 * "no tests" (no active covering test).
 */
export function testState(index, state, id, cov = directCoverage(index)) {
  const f = testFacts(index, state || {}, id, cov);
  const state_ = !f.A.length ? "no tests" : f.failing.length ? "failing" : f.allPass ? "fresh pass" : "stale";
  return { state: state_, tests: f.A, failing: f.failing };
}

/** Test facts of one symbol, independent of the task. */
function testFacts(index, state, id, cov) {
  const reasons = [];
  const { tests: T, indirect } = testsFor(index, id, cov);
  const A = T.filter((t) => index.symbols[t]?.test?.mode === "active");
  if (indirect) reasons.push("covered indirectly via callers' tests");
  const fresh = (t) => isFresh(index, state, t, id);
  const stale = A.some((t) => state.runs?.[t] && !fresh(t));
  if (stale) reasons.push("stale test runs (code or test changed since last run)");
  const failing = A.filter((t) => fresh(t) && ["fail", "error"].includes(state.runs?.[t]?.outcome));
  const allPass = A.length > 0 && A.every((t) => fresh(t) && state.runs[t].outcome === "pass");
  return { A, stale, failing, allPass, reasons, indirect };
}

/**
 * The stub caller that keeps the tests of symbol id from reaching it, or null (implement step 3 "unreachable",
 * `agents/implementer.md`). A caller counts when it still holds its sentinel, shares a task with id and names id in
 * `@calls` (or calls it in the graph). Every fresh failing run that reaches id must have failed at a `TODO(impl)` sentinel:
 * a failure with any other message (an assertion, a crash) means the tests do reach id, so the result is null.
 */
export function unreachableVia(index, state, id, cov = directCoverage(index)) {
  const S = index?.symbols?.[id];
  if (!S) return null;
  const f = testFacts(index, state || {}, id, cov);
  const runs = state?.runs || {};
  // fresh failing runs of id: its covering tests, plus any run that recorded id's current body as covered
  const failing = new Set([...f.failing, ...Object.keys(runs).filter((t) => isFresh(index, state, t, id) && ["fail", "error"].includes(runs[t].outcome))]);
  if ([...failing].some((t) => !/TODO\(impl\)/.test(runs[t]?.message || ""))) return null;
  const tasks = new Set(S.tags?.task || []);
  for (const [cid, C] of Object.entries(index.symbols)) {
    if (cid === id || C.stub !== true || isTest(C)) continue;
    if (!(C.tags?.task || []).some((t) => tasks.has(t))) continue;
    const calls = new Set([...(C.tags?.calls || []).map((r) => resolveRef(index, r, C.file)?.id), ...(C.callees || [])]);
    if (calls.has(id)) return cid;
  }
  return null;
}

/**
 * Status of symbol id for task T (T null: a tracked symbol no task works on). Rules, in order:
 * - T only lists it in `### Symbols` (no tag, approval, done record): skeleton, flagged `untouched`.
 * - T is done and archived (frozen history): done, whatever the code or test runs do now; drift reports the changes.
 * - T is done and a later task has started on it (open, or done after T): done; that task now owns its changes.
 * - a fresh failing test → red; the sentinel, or open TODO(impl) steps of T → skeleton;
 * - all tests fresh and passing → done (T's done record matches the body) / verified (T's review PASS) / green;
 * - no active test, T is done and its done record matches the body → done; else wip.
 * 0.30: an approved `@notest` mark (noTestMark) counts only the symbol's direct `@covers` tests (a caller's tests judge
 * the caller); with none, its written body counts like all-pass: green → verified (T's review PASS; no mutation) → done.
 */
function statusFor(index, lock, state, config, id, T, facts, owners, archivedOf = () => null, noTest = () => false) {
  const S = index.symbols[id];
  const mark = noTestMark(S, lock.symbols?.[id]);
  if (mark?.approved && facts.indirect) facts = { ...facts, A: [], failing: [], allPass: false, stale: false, indirect: false, reasons: [] };
  const reasons = [...facts.reasons];
  const { stale } = facts;
  const lt = T ? lock.tasks?.[T] : null;
  if (T && !owners.includes(T)) return { status: "skeleton", stale: false, untouched: true, reasons: [`not started for ${T} (### Symbols row only, no @task ${T})`] };
  if (T && lt?.doneAt) {
    const arch = archivedOf(T);
    if (arch) return { status: "done", stale: false, reasons: [`archived in ${arch}`] };
  }
  if (T && lt?.doneAt && lt.doneBodyHashes?.[id]) {
    const later = owners.filter((u) => u !== T && (!isDone(lock, u) || lock.tasks[u].doneAt > lt.doneAt));
    if (later.length) return { status: "done", stale: false, reasons: [`done in ${T}; later changes belong to ${later.join(", ")}`] };
  }
  // 0.25: test support (@impl test-author) is test code: the test-author writes it in /hitl:test and the tests lock
  // locks it; its status never depends on test runs and it is never implement work
  if (isTestSupport(S, lock.symbols?.[id])) return supportStatus(index, lock, id, T, S, config);
  // 0.29: a data symbol (module constant, class/type without methods) is written in the skeleton, never implemented
  if (T && isDataSymbol(index, id, HOSTS.get(index))) return dataStatus(lock, state, id, T, S, facts);
  if (facts.failing.length) { reasons.push(`${facts.failing.length} failing test(s)`); return { status: "red", stale, reasons }; }
  if (S.stub) { reasons.push("stub (TODO(impl) sentinel present)"); return { status: "skeleton", stale, reasons }; }
  const steps = openStepsFor(index, lock, id, T);
  if (steps) { reasons.push(`${steps} open TODO(impl) step(s) for ${T}`); return { status: "skeleton", stale, reasons }; }
  // 0.16: a task whose test plan gives no AC a new or shared test (only none / manual / covered) may have code with no
  // test of its own: it counts like all-pass once its body is written (covered tests run with the task at review)
  const byMark = !facts.A.length && !facts.failing.length && !!mark?.approved;
  const byPlan = !byMark && !facts.A.length && !facts.failing.length && T && noTest(T);
  if (byMark) reasons.push(noTestText(mark));
  if (byPlan) reasons.push("no test of its own by the test plan (none/manual/covered)");
  if (facts.allPass || byPlan || byMark) {
    const task = T || lock.symbols?.[id]?.task;
    const rv = state.reviews?.[task]; const mut = state.mutation?.[id];
    const impl = S.tags?.impl || lock.symbols?.[id]?.impl;
    const thr = config?.mutationThreshold ?? 0.8;
    // 0.30: a @notest symbol is never mutated (mutate and l0 skip it)
    const mutOk = !mutationRequiredFor(config, lock.tasks?.[task]?.risk || "high") || impl === "manual" || !!mark || (mut && mut.bodyHash === S.bodyHash && mut.score >= thr);
    if (lock.tasks?.[task]?.doneBodyHashes?.[id] && lock.tasks[task].doneBodyHashes[id] === S.bodyHash) return { status: "done", stale, reasons };
    if (rv && rv.verdict === "PASS" && rv.bodyHashes?.[id] === S.bodyHash && mutOk) return { status: "verified", stale, reasons };
    if (rv && rv.verdict === "PASS" && !mutOk) reasons.push("mutation score below threshold or missing");
    if (!byMark) reasons.push(`${facts.A.length} test(s) pass`);
    return { status: "green", stale, reasons };
  }
  // a symbol no test covers, approved done with T (e.g. `--force` by the human): done while its body is the recorded one
  if (!facts.A.length && T && lt?.doneAt && lt.doneBodyHashes?.[id] === S.bodyHash) {
    reasons.push(`done record of ${T} matches the body (no test of its own)`);
    return { status: "done", stale, reasons };
  }
  if (!facts.A.length) reasons.push("no active tests"); else reasons.push("tests not run fresh or not all passing");
  if (mark && !mark.approved) reasons.push(notApprovedText(lock, id, T, S));
  return { status: "wip", stale, reasons };
}

/** 0.30: why a `@notest` mark has no effect yet (it is not in the approved intent). */
export function notApprovedText(lock, id, T, S) {
  const owner = T || lock.symbols?.[id]?.task || "<T>";
  return lock.symbols?.[id] ? `@notest is not approved yet (the intent changed since the approval): the human re-approves it with /hitl:approve ${owner} skeleton ${S.name}`
    : `@notest is approved with the skeleton (/hitl:approve ${owner} skeleton)`;
}

/**
 * Status of a test-support symbol (`@impl test-author`) for task T: skeleton while the sentinel or open TODO(impl) steps
 * of T remain (the test-author writes it in /hitl:test); done once its body is the one locked with the tests (or T's
 * done record); wip when written but not locked yet, or changed since the tests lock (re-locked by /hitl:approve <T> tests).
 */
function supportStatus(index, lock, id, T, S, config) {
  const out = (status, reason) => ({ status, stale: false, support: true, reasons: [reason] });
  // outside the test globs the test-author cannot open the file: the human writes it before the tests lock
  const who = isTestFile(S.file, config?.testGlobs ? config : DEFAULTS) ? `the test-author writes it${T ? ` in /hitl:test ${T}` : ""}` : `${S.file} is not a test file, so you write it before the tests lock`;
  if (S.stub) return out("skeleton", `test support (@impl test-author): ${who}`);
  const steps = openStepsFor(index, lock, id, T);
  if (steps) return out("skeleton", `test support (@impl test-author): ${steps} open TODO(impl) step(s) for ${T}; ${who}`);
  const l = lock.symbols?.[id]?.support;
  const done = T && lock.tasks?.[T]?.doneAt ? lock.tasks[T].doneBodyHashes?.[id] : null;
  if ((l && l.bodyHash === S.bodyHash) || (done && done === S.bodyHash)) return out("done", `test support, locked with the tests of ${l?.task || T}`);
  const relock = `/hitl:approve ${T || l?.task || "<T>"} tests`;
  return out("wip", l ? `test support changed since the tests lock of ${l.task}: re-lock it with ${relock}` : `test support written; it is locked with the tests (${relock})`);
}

/**
 * 0.29: status of a data symbol (module constant, class/type without methods) for task T. Its body is the contract the
 * skeleton writes, so it is never implement work: skeleton until T's skeleton is approved, and until T's tests lock
 * (the task goes approved → /hitl:test); then red on a fresh failing test of its own (direct @covers only: a caller's
 * tests judge the caller), wip while its own tests are not fresh, else green → verified (T's review PASS; no mutation
 * testing) → done (T's done record matches the body). A task done before 0.29 recorded no data body: done.
 * Legacy: a skeleton approved before 0.29 recorded no data body (no `skeletonBodyHashes`); its data symbols get a
 * status for display (`legacyData`) but do not drive the task status or the done gate, as before 0.29.
 */
function dataStatus(lock, state, id, T, S, facts) {
  const lt = lock.tasks?.[T];
  const legacy = !!lt?.skeletonAt && !lt.skeletonBodyHashes;
  const out = (status, why, stale = false) => ({ status, stale, data: true, ...(legacy ? { legacyData: true } : {}), reasons: [why] });
  if (!lt?.skeletonAt) return out("skeleton", `data symbol: its body is written in the skeleton; /hitl:approve ${T} skeleton locks it`);
  if (!legacy && !lt.doneAt && !(id in lt.skeletonBodyHashes))
    return out("skeleton", `data symbol not locked by the skeleton approval of ${T} yet: /hitl:approve ${T} skeleton`);
  // unfinished data (an open TODO(impl) line, e.g. fields to define): implement work, like a function's open steps
  if (S.dataTodo && !(lt.doneAt && lt.doneBodyHashes?.[id] === S.bodyHash)) {
    const testsLocked0 = !!lt.testsAt || Object.values(lock.tests || {}).some((t) => t.task === T && t.stage === "locked");
    return { ...out("skeleton", testsLocked0 ? "data with an open TODO(impl) line: the implementer completes it" : `data with an open TODO(impl) line; next: the tests stage (/hitl:test ${T})`), todo: true };
  }
  if (lt.doneAt) {
    const d = lt.doneBodyHashes?.[id];
    if (!d) return out("done", `done in ${T} (its done record predates data symbols)`);
    if (d === S.bodyHash) return out("done", `done record of ${T} matches the body`);
  }
  const testsLocked = !!lt.testsAt || Object.values(lock.tests || {}).some((t) => t.task === T && t.stage === "locked");
  if (!testsLocked && !lt.doneAt) return out("skeleton", `data symbol locked with the skeleton; next: the tests stage (/hitl:test ${T})`);
  const f = facts.indirect ? { A: [], failing: [], allPass: false, stale: false } : facts;
  if (f.failing.length) return out("red", `${f.failing.length} failing test(s) of the data`);
  if (f.A.length && !f.allPass) return out("wip", "tests of the data not run fresh or not all passing", f.stale);
  const rv = state.reviews?.[T];
  if (rv?.verdict === "PASS" && (rv.bodyHashes?.[id] == null || rv.bodyHashes[id] === S.bodyHash)) return out("verified", `data symbol: review of ${T} PASS`);
  return out("green", f.A.length ? `${f.A.length} test(s) pass` : "data symbol: no test of its own; checked at review");
}

/** Per-task statuses of one symbol + their minimum (the symbol's overall status, e.g. for its source @status tag). */
function symbolStatuses(index, lock, state, config, id, cov, archivedOf, noTest) {
  const facts = testFacts(index, state, id, cov);
  const owners = tasksOfSymbol(index, lock, id);
  if (!owners.length) return { overall: statusFor(index, lock, state, config, id, null, facts, owners, archivedOf), byTask: {} };
  const byTask = Object.fromEntries(owners.map((T) => [T, statusFor(index, lock, state, config, id, T, facts, owners, archivedOf, noTest)]));
  if (owners.length === 1) return { overall: byTask[owners[0]], byTask };
  const low = owners.reduce((a, b) => (rank(byTask[b].status) < rank(byTask[a].status) ? b : a));
  const overall = { ...byTask[low], reasons: [`${low}: ${byTask[low].reasons.join("; ") || byTask[low].status}`],
    byTask: Object.fromEntries(owners.map((T) => [T, byTask[T].status])) };
  return { overall, byTask };
}

/**
 * A symbol several tasks work on has one status per task (`tasks[T].symbolStatus`); `symbols[id]` is the lowest of them
 * (plus `byTask` when there are several). Task status, work lists and approvals use the per-task one.
 * `testSupport` lists the task's `@impl test-author` symbols (test code the test-author writes; never implement work),
 * `data` (0.29) its data symbols (module constants, classes/types without methods: written in the skeleton, never
 * implement work),
 * `supportChanged` those changed since the tests lock (next: re-lock with /hitl:approve <T> tests).
 * @returns {{symbols:{[id]:{status,stale,reasons,byTask?,support?}}, tasks:{[T]:{status,next,symbols:[ids],targets:[ids],symbolStatus:{[id]:{status,stale,reasons,untouched?,support?}},testsLocked:boolean,risk,override:boolean,testOverride?:[AC ids],testSupport?:[ids],supportChanged?:[ids]}}}}
 */
export function computeStatuses(index, lock, state, config, tasks) {
  index = index || { symbols: {} };
  lock = { symbols: {}, tests: {}, tasks: {}, ...(lock || {}) };
  state = { runs: {}, mutation: {}, reviews: {}, ...(state || {}) };
  // 0.9: a review older than the task's last reopen is stale (the report md stays; it is not evidence any more)
  const staleReview = (T) => { const r = lock.tasks?.[T]?.reopened; const at = Array.isArray(r) ? r.at(-1)?.at : null; return !!(at && state.reviews[T] && String(state.reviews[T].at || "") < at); };
  if (Object.keys(state.reviews).some(staleReview)) state = { ...state, reviews: Object.fromEntries(Object.entries(state.reviews).filter(([T]) => !staleReview(T))) };
  config = config || {};
  tasks = tasks || [];
  const cov = directCoverage(index);
  const hosts = methodHosts(index);
  HOSTS.set(index, hosts);
  const archMemo = new Map();
  const archivedOf = (T) => { if (!archMemo.has(T)) archMemo.set(T, archivedChangeOf(lock, tasks, T)); return archMemo.get(T); };
  const noTestSet = new Set(tasks.filter((t) => (t.testPlan || []).some((r) => !r.legacy) && t.acs.length
    && t.acs.every((a) => ["none", "manual", "covered"].includes(acPlan(t, a.id).test))).map((t) => t.id));
  const noTest = (T) => noTestSet.has(T);
  const taskIds = new Set(tasks.map((t) => t.id));
  for (const s of Object.values(index.symbols || {})) for (const t of s.tags?.task || []) taskIds.add(t);
  for (const t of Object.keys(lock.tasks || {})) taskIds.add(t);
  const perTaskSyms = {};
  const extra = [];
  for (const T of taskIds) {
    const task = tasks.find((t) => t.id === T);
    perTaskSyms[T] = taskSymbolIds(index, T, task, undefined, hosts);
    extra.push(...perTaskSyms[T]);
  }
  const symbols = {}, perTask = {};
  const tr = tracked(index, lock, extra, hosts);
  for (const id of [...tr]) { const p = index.symbols[id]?.parent; if (p && index.symbols[p]?.kind === "class") tr.add(p); }
  const ids = [...tr].filter((id) => index.symbols[id]);
  const facts = (id) => testFacts(index, state, id, cov);
  for (const id of ids) {
    const S = index.symbols[id];
    if (!countsAsCode(index, id, hosts)) continue;
    const r = symbolStatuses(index, lock, state, config, id, cov, archivedOf, noTest);
    symbols[id] = r.overall; perTask[id] = r.byTask;
  }
  // status of id for task T: computed per task (owners), or for a ### Symbols row T has not started on
  // test support is judged per task too (open TODO(impl) steps of T, the re-lock command), as approve's tests stage,
  // also a support class with methods, which does not count as code
  const forTask = (id, T) => perTask[id]?.[T]
    || (countsAsCode(index, id, hosts) || isTestSupport(index.symbols[id], lock.symbols?.[id]) ? statusFor(index, lock, state, config, id, T, facts(id), tasksOfSymbol(index, lock, id), archivedOf, noTest) : symbols[id]);
  for (const id of ids) { // classes: min of their members
    const S = index.symbols[id];
    if (S.kind !== "class") continue;
    const mem = Object.values(index.symbols).filter((m) => m.parent === id && CODE_KINDS.has(m.kind))
      .filter((m) => symbols[m.id]).map((m) => symbols[m.id]); // tracked members only
    if (mem.length) symbols[id] = { status: minStatus(mem.map((m) => m.status)), stale: mem.some((m) => m.stale), reasons: ["min of members"] };
  }
  // a task target that is a class without tracked members (e.g. an enum row): its own status, shown in `targets` only
  for (const T of taskIds) for (const id of perTaskSyms[T]) {
    if (!symbols[id] && index.symbols[id]?.kind === "class") symbols[id] = statusFor(index, lock, state, config, id, null, facts(id), []);
  }

  const out = {};
  for (const T of [...taskIds].sort()) {
    const task = tasks.find((t) => t.id === T);
    const lt = lock.tasks?.[T];
    const testsLocked = !!lt?.testsAt || Object.values(lock.tests || {}).some((t) => t.task === T && t.stage === "locked");
    const symbolStatus = {};
    for (const id of perTaskSyms[T]) if (symbols[id]) symbolStatus[id] = forTask(id, T);
    // a data symbol of a skeleton approved before 0.29 does not drive the task (dataStatus: legacyData)
    const syms = perTaskSyms[T].filter((id) => symbols[id] && countsAsCode(index, id, hosts) && !symbolStatus[id]?.legacyData);
    // 0.25: test support (@impl test-author) drives the task status until the tests lock (it must be written first);
    // after the lock it is test code, never implement work: a support symbol changed since the lock asks for a re-lock
    const support = perTaskSyms[T].filter((id) => symbols[id] && isTestSupport(index.symbols[id], lock.symbols?.[id]));
    const supportChanged = testsLocked ? support.filter((id) => symbolStatus[id]?.support && symbolStatus[id].status !== "done") : [];
    const code = syms.filter((id) => !support.includes(id));
    const drive = testsLocked && code.length ? code : syms;
    let status;
    if (lt?.doneAt && archivedOf(T)) status = "done"; // archived: frozen history
    else if (!syms.length || syms.every((id) => symbolStatus[id].untouched)) status = lt?.doneAt ? "done" : "todo";
    else {
      const sts = drive.map((id) => symbolStatus[id].status);
      const anyStub = sts.includes("skeleton"); // sentinel, open TODO(impl) steps of T, or a row T has not started
      const m = minStatus(sts);
      if (!lt?.skeletonAt && anyStub && m !== "red") status = "skeleton";
      else if (lt?.skeletonAt && !testsLocked && m === "skeleton") status = "approved";
      else if (m === "skeleton" || m === "red") status = "red";
      else if (m === "green") {
        const rv = state.reviews?.[T];
        status = rv && rv.verdict !== "PASS" ? "review" : "green";
      } else if (m === "done" && !lt?.doneAt) { // a task with only test support still goes through review and done
        const rv = state.reviews?.[T];
        status = rv?.verdict === "PASS" ? "verified" : rv ? "review" : "green";
      } else status = m;
    }
    // 0.17: remove rows (shared/task-changes.md): the task is not finished while a symbol it removes still exists; a
    // task with only remove rows is todo until they are gone, then green → review → verified
    const removes = (task?.symbols || []).filter((x) => x.change === "remove");
    const present = removes.length ? removeStillPresent(index, task) : [];
    if (removes.length && !(lt?.doneAt)) {
      if (!syms.length) {
        const rv = state.reviews?.[T];
        status = present.length ? "todo" : rv?.verdict === "PASS" ? "verified" : rv ? "review" : "green";
      } else if (present.length && ["green", "review", "verified"].includes(status)) status = "wip";
    }
    // 0.9: a reopen the human confirmed routes back to the skeleton or the tests until those are re-approved
    const reo = openReopen(lt);
    const pendingStage = reo?.pending?.[0] || null;
    if (pendingStage && !archivedOf(T)) status = "reopened";
    // 0.17: a dropped task (`hitl-index tasks drop`, todo tasks only) is history: no next step, never in the frontier
    if (task?.status === "dropped" && !lt?.doneAt) status = "dropped";
    const risk = taskRisk(task, lock, T);
    // targets: every task symbol with a status, classes included (display); `symbols` (code kinds and 0.29 data
    // symbols) drives the task status
    const targets = perTaskSyms[T].filter((id) => symbols[id]);
    // 0.29: data symbols (constants, classes/types without methods) are written in the skeleton: never implement work
    const data = targets.filter((id) => symbolStatus[id]?.data && !symbolStatus[id]?.todo);
    const tov = task ? testOverrides(task).map((x) => x.ac) : [];
    let next = supportChanged.length && !["done", "dropped", "reopened"].includes(status) ? `/hitl:approve ${T} tests` : nextForTask(T, status, { risk, testsLocked, reopenStage: pendingStage });
    // 0.29: a data-only task has nothing to implement: a red or not-fresh test of its data is run and judged instead
    if (testsLocked && ["red", "wip"].includes(status) && syms.length && syms.every((id) => symbolStatus[id]?.data && !symbolStatus[id]?.todo)) next = `/hitl:test ${T} run`;
    out[T] = { status, next, symbols: syms, targets, symbolStatus, testsLocked, risk, override: isOverride(lock, T),
      ...(support.length ? { testSupport: support } : {}), ...(supportChanged.length ? { supportChanged } : {}),
      ...(data.length ? { data } : {}),
      ...(tov.length ? { testOverride: [...new Set(tov)] } : {}),
      ...(present.length ? { removePending: present } : {}),
      ...(reo ? { reopen: { note: reo.note, at: reo.at, stage: pendingStage, pending: reo.pending || [], acs: reo.acs || [], symbols: reo.symbols || [], tests: reo.tests || [] } } : {}) };
  }
  return { symbols, tasks: out };
}
