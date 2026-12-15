// 0.29 — data symbols: Python module constants (py-ast@3 kind const) and classes/types without methods (enums,
// dataclasses, TS interfaces) count as task code, their body is locked by the skeleton approval and the done record,
// and a data-only task goes skeleton → tests → done without a factory function. TASK_NO_SYMBOL says early why a task
// has no symbol that counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planApproval, emptyLock, isDataSymbol, countsAsCode, noSymbolReason, bodyBaseline, readLock } from "../../scripts/lib/lock.mjs";
import { applyRuns, emptyState } from "../../scripts/lib/state.mjs";
import { buildRunRecords, selectTests } from "../../scripts/lib/runner.mjs";
import { computeStatuses } from "../../scripts/lib/status.mjs";
import { computeDriftFrom } from "../../scripts/lib/drift.mjs";
import { resolveRef } from "../../scripts/lib/graph.mjs";
import { loadConfig } from "../../scripts/lib/config.mjs";
import { updateIndex, readIndex } from "../../scripts/lib/indexer.mjs";
import { readTasks } from "../../scripts/lib/tasksmd.mjs";
import { run as tasksCmd } from "../../scripts/cmd/tasks.mjs";
import { makeProject, write } from "./_project.mjs";
import py from "../../scripts/lib/adapters/py.mjs";

const NOW = "2026-12-15T00:00:00.000Z";
const SRC = "app/status.py";
const STATUS_PY = `"""Order status values."""
from enum import Enum
from typing import Final


class OrderStatus(Enum):
    """Lifecycle of an order.

    @task FXOR-T1 @impl agent @status skeleton
    """
    NEW = "new"
    PAID = "paid"


class OrderBook:
    """Open orders.

    @task FXOR-T3 @impl agent @status skeleton
    """

    def total(self) -> int:
        return 0


# Orders above this total need a manual check.
# @task FXOR-T2 @impl agent @status skeleton
REVIEW_LIMIT = 500

MAX_ITEMS: Final = 50
"""Largest number of items in one order.

@task FXOR-T2 @impl agent @status skeleton
"""

timeout_s: Final[float] = 2.5
retry_count = 3
_SECRET_SALT = "x"
`;
const TEST_PY = `import unittest

from app.status import OrderStatus


class TestOrderStatus(unittest.TestCase):
    def test_paid_value(self):
        """@covers OrderStatus @ac FXOR-T1.AC1 @kind example @origin test-author"""
        self.assertEqual(OrderStatus.PAID.value, "paid")
`;
// a function of FXOR-T1 that uses the enum (the shape a 0.28.x task needed to pass its skeleton approval)
const SVC_PY = `from app.status import OrderStatus


def mark_paid(order):
    """Marks an order paid.

    @task FXOR-T1 @impl agent @status skeleton
    """
    return OrderStatus.PAID
`;
const SVC_TEST_PY = `import unittest

from app.svc import mark_paid


class TestOrderStatus(unittest.TestCase):
    def test_paid_value(self):
        """@covers mark_paid @ac FXOR-T1.AC1 @kind example @origin test-author"""
        self.assertEqual(mark_paid(None).value, "paid")
`;
const TASKS_MD = `# Orders Tasks

← Change: none | key: FXOR

> status: approved

## FXOR-T1 Order status values
- prio: P1 | risk: low | impl: agent | blocked-by: none | status: todo

### Acceptance criteria
- [ ] FXOR-T1.AC1 Given a paid order When its status is read Then the value is "paid"

### Symbols
1. [ ] \`OrderStatus\` | new | \`app/status.py\` | impl: agent | order lifecycle values

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | new: a wrong status value | example | spec | OrderStatus | test-author |

## FXOR-T2 Order limits
- prio: P2 | risk: low | impl: agent | blocked-by: none | status: todo

### Acceptance criteria
- [ ] FXOR-T2.AC1 Given the limits When an order is checked Then 500 and 50 apply

### Symbols
1. [ ] \`REVIEW_LIMIT\` | new | \`app/status.py\` | impl: agent | review threshold
2. [ ] \`MAX_ITEMS\` | new | \`app/status.py\` | impl: agent | item cap

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | none: constants only, read by FXOR-T4 | — | — | — | — |

## FXOR-T3 Order book
- prio: P3 | risk: low | impl: agent | blocked-by: none | status: todo

### Acceptance criteria
- [ ] FXOR-T3.AC1 Given orders When listed Then all are shown

### Symbols
1. [ ] \`OrderBook\` | modify | \`app/status.py\` | impl: agent | the book

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | none: wiring | — | — | — | — |

## FXOR-T5 Retry count
- prio: P3 | risk: low | impl: agent | blocked-by: none | status: todo

### Acceptance criteria
- [ ] FXOR-T5.AC1 Given a failure When retried Then 3 tries

### Symbols
1. [ ] \`retry_count\` | modify | \`app/status.py\` | impl: agent | tries

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | none: wiring | — | — | — | — |
`;

const hasPy = await py.available();
const skip = hasPy ? false : "python3 not available";

async function project(extra = {}) {
  const root = makeProject({ [SRC]: STATUS_PY, "app/__init__.py": "", "tests/test_status.py": TEST_PY, ".hitl/tasks/quick-fx-orders.md": TASKS_MD, ...extra });
  const config = await loadConfig(root);
  await updateIndex(root, null, { config });
  return { root, config, index: await readIndex(root), tasks: await readTasks(root) };
}
const id = (name) => `${SRC}#${name}`;
const plan = (ctx, taskId, o = {}) => planApproval({ taskId, by: "human", index: ctx.index, lock: emptyLock(), state: emptyState(), config: ctx.config,
  task: ctx.tasks.find((t) => t.id === taskId), tasks: ctx.tasks, now: NOW, ...o });
const testOf = (index) => Object.values(index.symbols).find((s) => s.kind === "test" && s.file === "tests/test_status.py").id;

test("py-ast@3: UPPER_CASE and Final module constants are indexed as const with tags and intent; lower-case ones are not", { skip }, async () => {
  const { index } = await project();
  const S = index.symbols;
  assert.equal(index.adapters.py, "py-ast@3");
  const rl = S[id("REVIEW_LIMIT")], mx = S[id("MAX_ITEMS")], to = S[id("timeout_s")], salt = S[id("_SECRET_SALT")];
  assert.equal(rl.kind, "const");
  assert.deepEqual(rl.tags.task, ["FXOR-T2"]);
  assert.equal(rl.tags.impl, "agent");
  assert.match(rl.intent, /^Orders above this total need a manual check\./, "comment block above = doc");
  assert.equal(rl.signature, "REVIEW_LIMIT");
  assert.equal(mx.kind, "const");
  assert.deepEqual(mx.tags.task, ["FXOR-T2"], "attribute docstring after the assignment = doc");
  assert.match(mx.intent, /^Largest number of items in one order\./);
  assert.equal(mx.signature, "MAX_ITEMS: Final");
  assert.equal(to?.kind, "const", "a lower-case name annotated Final is a constant");
  assert.equal(salt?.kind, "const", "leading underscore allowed");
  assert.equal(salt.exported, false);
  assert.equal(S[id("retry_count")], undefined, "lower-case module variable: not indexed");
  // the body is the value: a changed value changes the body hash only
  const before = { sig: rl.sigHash, intent: rl.intentHash, body: rl.bodyHash };
  const ctx2 = await project({ [SRC]: STATUS_PY.replace("REVIEW_LIMIT = 500", "REVIEW_LIMIT = 750") });
  const rl2 = ctx2.index.symbols[id("REVIEW_LIMIT")];
  assert.equal(rl2.sigHash, before.sig); assert.equal(rl2.intentHash, before.intent); assert.notEqual(rl2.bodyHash, before.body);
  // constants are data, never call targets; a ref resolves to them only when nothing else answers
  assert.ok(isDataSymbol(index, id("REVIEW_LIMIT")) && countsAsCode(index, id("REVIEW_LIMIT")));
  assert.equal(resolveRef(index, "REVIEW_LIMIT", SRC)?.id, id("REVIEW_LIMIT"));
  assert.deepEqual(rl.callers, []);
  // data classes: an enum is data, a class with methods is not
  assert.ok(isDataSymbol(index, id("OrderStatus")));
  assert.equal(isDataSymbol(index, id("OrderBook")), false);
  assert.equal(countsAsCode(index, id("OrderBook")), false);
});

test("enum-only task: skeleton → tests (a passing test of data is allowed) → done; the enum body is locked and recorded", { skip }, async () => {
  const ctx = await project();
  const T = "FXOR-T1", E = id("OrderStatus");
  const sk = plan(ctx, T);
  assert.equal(sk.ok, true, sk.reasons.join("; "));
  assert.equal(sk.lock.tasks[T].skeletonBodyHashes[E], ctx.index.symbols[E].bodyHash, "the skeleton approval locks the enum body");
  assert.ok(sk.lock.symbols[E], "the enum is in the lock");
  let st = computeStatuses(ctx.index, sk.lock, emptyState(), ctx.config, ctx.tasks);
  assert.deepEqual(st.tasks[T].symbols, [E]);
  assert.equal(st.tasks[T].status, "approved");
  assert.equal(st.tasks[T].next, `/hitl:test ${T}`);
  // tests: the test of the enum passes at once (its data is final in the skeleton) — not vacuous
  const testId = testOf(ctx.index);
  const state = applyRuns(emptyState(), buildRunRecords(ctx.index, [{ testId, outcome: "pass", message: "" }]));
  const vac = plan(ctx, T, { lock: sk.lock, state, stage: "tests" });
  assert.equal(vac.ok, true, vac.reasons.join("; "));
  const tl = vac;
  assert.equal(tl.dataOnly, true);
  assert.deepEqual(tl.red.map((r) => r.result), ["passes (data)"]);
  assert.ok(selectTests(ctx.index, { task: T }, { tasks: ctx.tasks }).testIds.includes(testId), "the task's test run selects the enum's tests");
  st = computeStatuses(ctx.index, tl.lock, state, ctx.config, ctx.tasks);
  assert.equal(st.tasks[T].symbolStatus[E].status, "green");
  assert.equal(st.tasks[T].status, "green");
  assert.match(st.tasks[T].next, /review/);
  // review PASS → verified (no mutation testing for data) → done records the enum body
  state.reviews[T] = { verdict: "PASS", at: NOW, bodyHashes: { [E]: ctx.index.symbols[E].bodyHash } };
  st = computeStatuses(ctx.index, tl.lock, state, ctx.config, ctx.tasks);
  assert.equal(st.tasks[T].status, "verified");
  const dn = plan(ctx, T, { lock: tl.lock, state, statuses: st, stage: "done" });
  assert.equal(dn.ok, true, dn.reasons.join("; "));
  assert.equal(dn.lock.tasks[T].doneBodyHashes[E], ctx.index.symbols[E].bodyHash);
  assert.equal(computeStatuses(ctx.index, dn.lock, state, ctx.config, ctx.tasks).tasks[T].status, "done");
});

test("constant-only task (test plan none): skeleton → tests → done; status and next", { skip }, async () => {
  const ctx = await project();
  const T = "FXOR-T2", A = id("REVIEW_LIMIT"), B = id("MAX_ITEMS");
  const sk = plan(ctx, T);
  assert.equal(sk.ok, true, sk.reasons.join("; "));
  assert.deepEqual(Object.keys(sk.lock.tasks[T].skeletonBodyHashes).sort(), [B, A].sort());
  const tl = plan(ctx, T, { lock: sk.lock, stage: "tests" });
  assert.equal(tl.ok, true, tl.reasons.join("; "));
  const state = emptyState();
  let st = computeStatuses(ctx.index, tl.lock, state, ctx.config, ctx.tasks);
  assert.deepEqual(st.tasks[T].symbols, [B, A].sort());
  assert.equal(st.tasks[T].status, "green");
  state.reviews[T] = { verdict: "PASS", at: NOW, bodyHashes: {} };
  st = computeStatuses(ctx.index, tl.lock, state, ctx.config, ctx.tasks);
  const dn = plan(ctx, T, { lock: tl.lock, state, statuses: st, stage: "done" });
  assert.equal(dn.ok, true, dn.reasons.join("; "));
  assert.deepEqual(Object.keys(dn.lock.tasks[T].doneBodyHashes).sort(), [A, B].sort());
});

test("a changed enum member after the skeleton approval is DATA_CHANGED drift (warn); restored → clean; after done → BODY_CHANGED", { skip }, async () => {
  const ctx = await project();
  const T = "FXOR-T1", E = id("OrderStatus");
  const lock = plan(ctx, T).lock;
  const drift = async (c, l, state = emptyState()) => (await computeDriftFrom(c.root, c.index, { config: c.config, lock: l, state, tasks: c.tasks })).items;
  assert.equal((await drift(ctx, lock)).filter((i) => i.symbol === E).length, 0, "no drift right after the approval");
  write(ctx.root, SRC, STATUS_PY.replace('PAID = "paid"', 'PAID = "settled"'));
  await updateIndex(ctx.root, [SRC], { config: ctx.config });
  const changed = { ...ctx, index: await readIndex(ctx.root) };
  const it = (await drift(changed, lock)).find((i) => i.code === "DATA_CHANGED");
  assert.ok(it, "DATA_CHANGED reported");
  assert.equal(it.level, "warn"); assert.equal(it.symbol, E); assert.equal(it.task, T);
  assert.match(it.message, /\/hitl:approve FXOR-T1 skeleton OrderStatus/);
  // the status of the data shows it is not locked as approved: the task is not "approved" with a changed enum? It is
  // still approved (drift asks for the re-approval); re-approving records the new body
  const re = plan(changed, T, { lock, stage: "skeleton" });
  assert.equal(re.ok, true, re.reasons.join("; "));
  assert.deepEqual(re.changes.symbols.changed, [{ id: E, what: ["data"] }]);
  assert.equal((await drift(changed, re.lock)).filter((i) => i.code === "DATA_CHANGED").length, 0);
  // after done: the done record is the baseline (BODY_CHANGED info, as for functions)
  const done = structuredClone(re.lock);
  done.tasks[T] = { ...done.tasks[T], testsAt: NOW, doneAt: NOW, doneBodyHashes: { [E]: changed.index.symbols[E].bodyHash } };
  write(ctx.root, SRC, STATUS_PY.replace('PAID = "paid"', 'PAID = "cleared"'));
  await updateIndex(ctx.root, [SRC], { config: ctx.config });
  const after = { ...ctx, index: await readIndex(ctx.root) };
  const items = (await drift(after, done)).filter((i) => i.symbol === E);
  assert.deepEqual(items.filter((i) => i.code !== "STATUS_TAG_STALE").map((i) => [i.code, i.level]), [["BODY_CHANGED", "info"]]);
  assert.equal(bodyBaseline(done, E, [T]).hash, changed.index.symbols[E].bodyHash);
});

test("TASK_NO_SYMBOL: approve names what is tagged and why it does not count; drift and tasks --check warn before the approval", { skip }, async () => {
  const ctx = await project();
  // only a class with methods is tagged (its method is not)
  const r = plan(ctx, "FXOR-T3");
  assert.equal(r.ok, false);
  assert.equal(r.code, "TASK_NO_SYMBOL");
  const msg = r.reasons.find((x) => x.startsWith("TASK_NO_SYMBOL:"));
  assert.ok(msg, r.reasons.join("; "));
  assert.match(msg, /class OrderBook \(app\/status\.py\) is tagged, but it has methods \(OrderBook\.total\)/);
  assert.match(msg, /tag each method this task writes @task FXOR-T3/);
  assert.match(msg, /module constant \(Python: UPPER_CASE or annotated Final\)/);
  assert.equal(noSymbolReason(ctx.index, "FXOR-T1", ctx.tasks.find((t) => t.id === "FXOR-T1")), null, "an enum counts");
  // done says the same
  const d = plan(ctx, "FXOR-T3", { stage: "done", statuses: computeStatuses(ctx.index, emptyLock(), emptyState(), ctx.config, ctx.tasks) });
  assert.ok(d.reasons.some((x) => x.startsWith("TASK_NO_SYMBOL:")));
  // a lower-case module variable: the row is not found, with the reason
  const lc = plan(ctx, "FXOR-T5");
  assert.ok(lc.reasons.some((x) => /symbol retry_count not found in index .*UPPER_CASE or it is annotated Final/.test(x)), lc.reasons.join("; "));
  assert.ok(lc.reasons.some((x) => /retry_count \(app\/status\.py\) is a lower-case module variable/.test(x)), lc.reasons.join("; "));
  // early warnings: drift (the skeleton's own check) and tasks --check
  const items = (await computeDriftFrom(ctx.root, ctx.index, { config: ctx.config, lock: emptyLock(), state: emptyState(), tasks: ctx.tasks, task: "FXOR-T3" })).items;
  const w = items.find((i) => i.code === "TASK_NO_SYMBOL");
  assert.ok(w); assert.equal(w.level, "warn"); assert.equal(w.task, "FXOR-T3");
  assert.equal(items.filter((i) => i.code === "TASK_NO_SYMBOL" && i.task !== "FXOR-T3").length, 0);
  const all = (await computeDriftFrom(ctx.root, ctx.index, { config: ctx.config, lock: emptyLock(), state: emptyState(), tasks: ctx.tasks })).items;
  assert.deepEqual(all.filter((i) => i.code === "TASK_NO_SYMBOL").map((i) => i.task), ["FXOR-T3"], "nothing tagged yet (FXOR-T5): silent; data tasks: silent");
  const out = []; const log = console.log;
  console.log = (...a) => out.push(a.join(" "));
  try { await tasksCmd(["--check"], { root: ctx.root, config: ctx.config, json: true }); } finally { console.log = log; }
  const res = JSON.parse(out.join("\n"));
  assert.deepEqual(res.warnings.filter((x) => x.code === "TASK_NO_SYMBOL").map((x) => x.task), ["FXOR-T3"]);
});

test("0.28.x lock: a task with a function and a tagged enum keeps its status, done gate and drift (no data lock record)", { skip }, async () => {
  const ctx = await project({ "app/svc.py": SVC_PY, "tests/test_status.py": SVC_TEST_PY });
  const T = "FXOR-T1", E = id("OrderStatus"), F = "app/svc.py#mark_paid";
  // a 0.28 approval: the same lock shape without skeletonBodyHashes
  const sk = plan(ctx, T).lock; delete sk.tasks[T].skeletonBodyHashes;
  const testId = testOf(ctx.index);
  const red = applyRuns(emptyState(), buildRunRecords(ctx.index, [{ testId, outcome: "fail", message: "x" }]));
  const tl = plan(ctx, T, { lock: sk, state: red, stage: "tests" });
  assert.equal(tl.ok, true, tl.reasons.join("; "));
  assert.equal(tl.dataOnly, undefined, "a task with a function is not data-only");
  const lock = tl.lock;
  const state = applyRuns(emptyState(), buildRunRecords(ctx.index, [{ testId, outcome: "pass", message: "" }]));
  state.reviews[T] = { verdict: "PASS", at: NOW, bodyHashes: { [F]: ctx.index.symbols[F].bodyHash } };
  const st = computeStatuses(ctx.index, lock, state, ctx.config, ctx.tasks);
  assert.deepEqual(st.tasks[T].symbols, [F], "the legacy enum does not drive the task");
  assert.equal(st.tasks[T].symbolStatus[E].legacyData, true);
  assert.equal(st.tasks[T].status, "verified");
  const dn = plan(ctx, T, { lock, state, statuses: st, stage: "done" });
  assert.equal(dn.ok, true, dn.reasons.join("; "));
  // an enum edit after a 0.28 approval: no new drift (no data record), as before
  write(ctx.root, SRC, STATUS_PY.replace('PAID = "paid"', 'PAID = "settled"'));
  await updateIndex(ctx.root, [SRC], { config: ctx.config });
  const index = await readIndex(ctx.root);
  const items = (await computeDriftFrom(ctx.root, index, { config: ctx.config, lock, state, tasks: ctx.tasks })).items;
  assert.deepEqual(items.filter((i) => i.symbol === E && i.level !== "info").map((i) => i.code), []);
  assert.equal(items.some((i) => i.task === T && ["DATA_CHANGED", "TASK_NO_SYMBOL"].includes(i.code)), false);
});

test("legacy fixture lock (0.28.x, tests/fixtures/lock-0.28.json) reads, validates and adds no drift after the py-ast@3 upgrade", { skip }, async () => {
  const ctx = await project({ "app/svc.py": SVC_PY, "tests/test_status.py": SVC_TEST_PY });
  write(ctx.root, ".hitl/index/skeleton.lock.json", readFileSync(new URL("../fixtures/lock-0.28.json", import.meta.url), "utf8"));
  const lock = await readLock(ctx.root);
  assert.equal(lock.tasks["FXOR-T1"].skeletonBodyHashes, undefined, "no normalization needed: the record is optional");
  const state = applyRuns(emptyState(), buildRunRecords(ctx.index, [{ testId: testOf(ctx.index), outcome: "pass", message: "" }]));
  // drift with py-ast@3 vs the same index without constants (what py-ast@2 produced): identical
  const drift = async (index) => (await computeDriftFrom(ctx.root, index, { config: ctx.config, lock, state, tasks: ctx.tasks })).items
    .map((i) => `${i.level} ${i.code} ${i.symbol} ${i.task}`).sort();
  const old = structuredClone(ctx.index);
  for (const [k, v] of Object.entries(old.symbols)) if (v.kind === "const") delete old.symbols[k];
  const now = await drift(ctx.index);
  assert.deepEqual(now.filter((x) => !/ FXOR-T2$/.test(x)), await drift(old), "constants add no drift (FXOR-T2 is a new task that tags them)");
  const consts = Object.values(ctx.index.symbols).filter((x) => x.kind === "const").map((x) => x.id);
  assert.equal(now.some((x) => / DATA_CHANGED /.test(x) || consts.some((c) => x.includes(` ${c} `) && !/ FXOR-T2$/.test(x))), false, now.join("\n"));
  const st = computeStatuses(ctx.index, lock, state, ctx.config, ctx.tasks);
  assert.equal(st.symbols[id("timeout_s")], undefined, "untagged constant: no status");
  assert.equal(st.symbols[id("_SECRET_SALT")], undefined);
  assert.equal(st.tasks["FXOR-T1"].status, "done", "the 0.28 done task stays done (its done record has no enum body)");
  assert.equal(st.tasks["FXOR-T1"].symbolStatus[id("OrderStatus")].legacyData, true);
  // the done task's gate still passes (re-approval of done), and a skeleton re-approval of the function keeps working
  const re = plan(ctx, "FXOR-T1", { lock, state, statuses: st, stage: "done", force: false });
  assert.equal(re.ok, true, re.reasons.join("; "));
});

test("contract pack: a data symbol's members are shown in full (the test-author needs them)", { skip }, async () => {
  const ctx = await project();
  const { buildContext } = await import("../../scripts/lib/context.mjs");
  const out = await buildContext(ctx.root, "FXOR-T1", { contract: true });
  const text = out.markdown;
  assert.match(text, /NEW = "new"/);
  assert.match(text, /PAID = "paid"/);
  const c2 = await buildContext(ctx.root, "FXOR-T2", { contract: true });
  assert.match(c2.markdown, /REVIEW_LIMIT = 500/);
});

test("TS: a tagged enum / interface is data (counts, locked at the skeleton, DATA_CHANGED on a member edit)", async () => {
  const TS = `/**
 * Lifecycle of an order.
 * @task FXOR-T1 @impl agent @status skeleton
 */
export enum OrderStatus { New = "new", Paid = "paid" }

/**
 * One order line.
 * @task FXOR-T1 @impl agent @status skeleton
 */
export interface OrderLine { sku: string; qty: number }
`;
  const md = TASKS_MD.replace("`OrderStatus` | new | `app/status.py`", "`OrderStatus` | new | `src/order.ts`");
  const root = makeProject({ "src/order.ts": TS, ".hitl/tasks/quick-fx-orders.md": md });
  const config = await loadConfig(root);
  await updateIndex(root, null, { config });
  const index = await readIndex(root); const tasks = await readTasks(root);
  const E = "src/order.ts#OrderStatus", I = "src/order.ts#OrderLine";
  assert.equal(index.symbols[E].kind, "type"); assert.equal(index.symbols[I].kind, "type");
  assert.ok(isDataSymbol(index, E) && isDataSymbol(index, I));
  const r = planApproval({ taskId: "FXOR-T1", by: "human", index, lock: emptyLock(), state: emptyState(), config, task: tasks.find((t) => t.id === "FXOR-T1"), tasks, now: NOW, force: true });
  assert.deepEqual(Object.keys(r.lock.tasks["FXOR-T1"].skeletonBodyHashes).sort(), [I, E].sort());
  write(root, "src/order.ts", TS.replace('Paid = "paid"', 'Paid = "settled"'));
  await updateIndex(root, ["src/order.ts"], { config });
  const items = (await computeDriftFrom(root, await readIndex(root), { config, lock: r.lock, state: emptyState(), tasks })).items;
  assert.deepEqual(items.filter((i) => i.code === "DATA_CHANGED").map((i) => i.symbol), [E]);
});

test("unfinished data (an open TODO(impl) line) is implement work: approved but not locked, then green once completed", { skip }, async () => {
  const dc = `from dataclasses import dataclass


@dataclass(frozen=True)
class DiscountInput:
    """Discount request.

    @task FXOR-T1 @impl agent @status skeleton
    """
    order_id: str
    # TODO(impl): define reason/audit fields
`;
  const md = TASKS_MD.replace("`OrderStatus` | new | `app/status.py`", "`DiscountInput` | new | `app/dc.py`");
  const ctx = await project({ "app/dc.py": dc, ".hitl/tasks/quick-fx-orders.md": md, "tests/test_status.py": TEST_PY.replace("@covers OrderStatus", "@covers DiscountInput") });
  const T = "FXOR-T1", D = "app/dc.py#DiscountInput", E = id("OrderStatus");
  assert.equal(ctx.index.symbols[D].dataTodo, true);
  assert.equal(ctx.index.symbols[E].dataTodo, undefined);
  const sk = plan(ctx, T);
  assert.equal(sk.ok, true, sk.reasons.join("; "));
  assert.equal(sk.lock.tasks[T].skeletonBodyHashes[D], null, "approved, body not locked");
  assert.ok(sk.warnings.some((w) => /DiscountInput: data with an open TODO\(impl\) line/.test(w)));
  const testId = testOf(ctx.index);
  const state = applyRuns(emptyState(), buildRunRecords(ctx.index, [{ testId, outcome: "fail", message: "x" }]));
  const tl = plan(ctx, T, { lock: sk.lock, state, stage: "tests" });
  assert.equal(tl.ok, true, tl.reasons.join("; "));
  let st = computeStatuses(ctx.index, tl.lock, state, ctx.config, ctx.tasks);
  assert.equal(st.tasks[T].symbolStatus[D].status, "skeleton");
  assert.equal(st.tasks[T].symbolStatus[D].todo, true);
  assert.deepEqual(st.tasks[T].data, [E], "unfinished data stays in the work order; the finished enum (also tagged) does not");
  assert.equal(st.tasks[T].next, `/hitl:implement ${T}`);
  // the implementer completes it: no DATA_CHANGED (nothing was locked), then the body follows the tests
  write(ctx.root, "app/dc.py", dc.replace("    # TODO(impl): define reason/audit fields\n", "    reason: str\n"));
  await updateIndex(ctx.root, ["app/dc.py"], { config: ctx.config });
  const index = await readIndex(ctx.root);
  assert.equal(index.symbols[D].dataTodo, undefined);
  const items = (await computeDriftFrom(ctx.root, index, { config: ctx.config, lock: tl.lock, state, tasks: ctx.tasks })).items;
  assert.equal(items.some((i) => i.code === "DATA_CHANGED"), false);
  const pass = applyRuns(emptyState(), buildRunRecords(index, [{ testId, outcome: "pass", message: "" }]));
  st = computeStatuses(index, tl.lock, pass, ctx.config, ctx.tasks);
  assert.equal(st.tasks[T].symbolStatus[D].status, "green");
  assert.deepEqual(st.tasks[T].data, [D, E]);
});
