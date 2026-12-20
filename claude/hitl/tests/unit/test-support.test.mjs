// 0.25 — test support (`@impl test-author`): fixtures, fakes, builders and test helpers the test-author writes in
// /hitl:test; locked with the tests; never implement work. Tag grammar, tasks rows, approve stages, status/next step,
// drift and trace on hand-built fixtures (the hook rules are in hooks.test.mjs, the flow in tests/e2e.d/99f-support.sh).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDoc } from "../../scripts/lib/tags.mjs";
import { parseTasksMd } from "../../scripts/lib/tasksmd.mjs";
import { planApproval, emptyLock, isTestSupport } from "../../scripts/lib/lock.mjs";
import { computeStatuses } from "../../scripts/lib/status.mjs";
import { computeNext } from "../../scripts/lib/nextstep.mjs";
import { computeDriftFrom } from "../../scripts/lib/drift.mjs";
import { buildTrace } from "../../scripts/lib/trace.mjs";
import { applyRuns, emptyState } from "../../scripts/lib/state.mjs";
import { buildRunRecords } from "../../scripts/lib/runner.mjs";
import { fixtureIndex, TASKS, IDS } from "./status.test.mjs";
import { isTestFile, testGlobsOf, DEFAULTS } from "../../scripts/lib/config.mjs";

const { CU, FE, T1, T2 } = IDS;
const SUP_FILE = "tests/support.ts";
const SUP = `${SUP_FILE}#fakeMailer`;
const NOW = "2026-12-08T00:00:00.000Z";

/** The status fixture plus one test-support symbol (a fake) in a test file. */
function supportIndex({ written = false, implemented = false, mode = "todo", file = SUP_FILE, body } = {}) {
  const idx = fixtureIndex({ implemented, mode });
  const id = `${file}#fakeMailer`;
  idx.symbols[id] = { id, name: "fakeMailer", file, kind: "function", exported: true, async: false, features: [], callers: [], callees: [],
    stub: !written, signature: "fakeMailer(): Mailer", intent: "A mailer that records every message it is asked to send.",
    tags: { task: ["QT-T1"], impl: "test-author", status: "skeleton", prio: 3, calls: [], concurrency: "none", covers: [], ac: [] },
    todos: written ? [] : ["1. record each message"], flowSteps: written ? ["1. record each message"] : [],
    sigHash: "sigSUP", intentHash: "intSUP", todoHash: "todoSUP", bodyHash: body || (written ? "bodySUP2" : "bodySUP1"), span: { start: 1, end: 5 }, docSpan: null };
  return idx;
}
const TASK = { ...TASKS[0], symbols: [...TASKS[0].symbols, { order: 3, ref: "fakeMailer", change: "new", file: SUP_FILE, impl: "test-author", purpose: "records sent mail" }] };
const base = (o) => ({ taskId: "QT-T1", index: supportIndex(), lock: emptyLock(), state: emptyState(), config: {}, task: TASK, tasks: [TASK], now: NOW, by: "human", ...o });
const runs = (index, outcome, message) => applyRuns(emptyState(), buildRunRecords(index, [T1, T2].map((testId) => ({ testId, outcome, message }))));
const skeletonLock = () => planApproval(base({ stage: "skeleton" })).lock;

test("tag grammar and tasks rows accept the test-author owner", () => {
  const p = parseDoc("A fake mailer.\n@task QT-T1 @impl test-author @status skeleton @prio 3");
  assert.equal(p.tags.impl, "test-author");
  assert.deepEqual(p.errors, []);
  assert.match(parseDoc("@impl tester").errors[0].message, /expected agent\|manual\|test-author/);
  const md = "# X\n> status: draft\n\n## QT-T1 Register\n- prio: P1 | risk: low | impl: agent | blocked-by: none | status: todo\n\n### Symbols\n"
    + "1. [ ] `createUser` | new | `src/svc.ts` | impl: agent | creates\n2. [ ] `fakeMailer` | new | `tests/support.ts` | impl: test-author | records sent mail\n";
  const doc = parseTasksMd(md, ".hitl/tasks/x.md");
  const t = (doc.tasks || doc)[0];
  assert.deepEqual(t.symbols.map((s) => s.impl), ["agent", "test-author"]);
  assert.equal(isTestSupport({ tags: { impl: "test-author" } }), true);
  assert.equal(isTestSupport({ tags: { impl: null } }, { impl: "test-author" }), true, "the lock entry decides when the tag is gone");
  assert.equal(isTestSupport({ tags: { impl: "agent" } }, { impl: "test-author" }), false, "the current tag wins");
});

test("skeleton approval: the tag decides the owner; a file outside the test globs is only a warning", () => {
  const ok = planApproval(base({ stage: "skeleton" }));
  assert.equal(ok.ok, true, ok.reasons.join("; "));
  assert.equal(ok.lock.symbols[SUP].impl, "test-author");
  assert.equal(ok.lock.symbols[SUP].support, undefined, "the body is not locked at the skeleton");
  assert.ok(!ok.warnings.some((w) => /IMPL_OWNER_FILE/.test(w)), ok.warnings.join("; "));
  // e.g. a Rust #[cfg(test)] module inside src/lib.rs, or a helper in a folder the globs miss: approvable, with a warning
  const SRC = "src/support.ts#fakeMailer";
  const out = planApproval(base({ stage: "skeleton", index: supportIndex({ file: "src/support.ts" }), task: { ...TASK, symbols: TASK.symbols.map((s) => (s.ref === "fakeMailer" ? { ...s, file: "src/support.ts" } : s)) } }));
  assert.equal(out.ok, true, out.reasons.join("; "));
  assert.equal(out.lock.symbols[SRC].impl, "test-author");
  assert.ok(out.warnings.some((w) => /^IMPL_OWNER_FILE fakeMailer: @impl test-author \(test support\) in src\/support\.ts, which is not a test file \(config testGlobs \+ extraTestGlobs\)\..*you write its body before the tests lock.*add its path to extraTestGlobs$/.test(w)), out.warnings.join("; "));
  // status tells who writes it; extraTestGlobs turns the file into a test file and the warning goes away
  const st = computeStatuses(supportIndex({ file: "src/support.ts" }), out.lock, null, {}, [TASK]);
  assert.match(st.symbols[SRC].reasons[0], /src\/support\.ts is not a test file, so you write it before the tests lock/);
  const extra = planApproval(base({ stage: "skeleton", config: { testGlobs: ["tests/**"], extraTestGlobs: ["src/support.ts"] }, index: supportIndex({ file: "src/support.ts" }), task: { ...TASK, symbols: TASK.symbols.map((s) => (s.ref === "fakeMailer" ? { ...s, file: "src/support.ts" } : s)) } }));
  assert.ok(!extra.warnings.some((w) => /IMPL_OWNER_FILE/.test(w)), extra.warnings.join("; "));
  const idx = supportIndex(); idx.symbols[SUP].tags.impl = "agent";
  const w = planApproval(base({ stage: "skeleton", index: idx }));
  assert.equal(w.ok, true);
  assert.ok(w.warnings.some((x) => /IMPL_OWNER_FILE fakeMailer: @impl agent in the test file tests\/support\.ts/.test(x)), w.warnings.join("; "));
});

test("tests stage: refused while the test support is a stub; locks its body with the tests", () => {
  const lock = skeletonLock();
  const stubIdx = supportIndex({ mode: "active" });
  const r1 = planApproval(base({ stage: "tests", index: stubIdx, lock, state: runs(stubIdx, "error", "TODO(impl): fakeMailer") }));
  assert.equal(r1.ok, false);
  assert.match(r1.reasons.join("\n"), /fakeMailer: test support \(@impl test-author\) still has the TODO\(impl\) sentinel: the test-author writes it in \/hitl:test QT-T1/);
  const idx = supportIndex({ written: true, mode: "active" });
  const r2 = planApproval(base({ stage: "tests", index: idx, lock, state: runs(idx, "error", "TODO(impl): createUser") }));
  assert.equal(r2.ok, true, r2.reasons.join("; "));
  assert.deepEqual(r2.lock.symbols[SUP].support, { task: "QT-T1", bodyHash: "bodySUP2", lockedAt: NOW, lockedBy: "human" });
  assert.deepEqual(r2.support, [SUP]);
  assert.deepEqual(r2.changes.symbols.changed, [{ id: SUP, what: ["support"] }]);
  // a skeleton re-approval keeps the body lock (like a locked test)
  const re = planApproval(base({ stage: "skeleton", index: idx, lock: r2.lock }));
  assert.equal(re.ok, true, re.reasons.join("; "));
  assert.equal(re.lock.symbols[SUP].support.bodyHash, "bodySUP2");
});

test("status per stage: skeleton → written → locked (done, not implement work) → task green; changed after the lock asks for a re-lock", () => {
  // skeleton approved, stub: the support symbol holds the task at approved (next /hitl:test)
  let lock = skeletonLock();
  let r = computeStatuses(supportIndex(), lock, null, {}, [TASK]);
  assert.equal(r.tasks["QT-T1"].symbolStatus[SUP].status, "skeleton");
  assert.match(r.tasks["QT-T1"].symbolStatus[SUP].reasons[0], /test support \(@impl test-author\): the test-author writes it in \/hitl:test QT-T1/);
  assert.equal(r.tasks["QT-T1"].status, "approved");
  assert.equal(r.tasks["QT-T1"].next, "/hitl:test QT-T1");
  assert.deepEqual(r.tasks["QT-T1"].testSupport, [SUP]);
  // written by the test-author, tests red, not locked yet: wip, task red → approve tests
  let idx = supportIndex({ written: true, mode: "active" });
  const st = runs(idx, "error", "TODO(impl): createUser");
  r = computeStatuses(idx, lock, st, {}, [TASK]);
  assert.equal(r.tasks["QT-T1"].symbolStatus[SUP].status, "wip");
  assert.match(r.tasks["QT-T1"].symbolStatus[SUP].reasons[0], /locked with the tests \(\/hitl:approve QT-T1 tests\)/);
  assert.equal(r.tasks["QT-T1"].status, "red");
  assert.equal(r.tasks["QT-T1"].next, "/hitl:approve QT-T1 tests");
  // tests locked: the support symbol is done, never in the implement work; next /hitl:implement
  lock = planApproval(base({ stage: "tests", index: idx, lock, state: st })).lock;
  r = computeStatuses(idx, lock, st, {}, [TASK]);
  assert.equal(r.tasks["QT-T1"].symbolStatus[SUP].status, "done");
  assert.equal(r.symbols[SUP].status, "done");
  assert.equal(r.tasks["QT-T1"].status, "red");
  assert.equal(r.tasks["QT-T1"].next, "/hitl:implement QT-T1");
  assert.equal(r.tasks["QT-T1"].supportChanged, undefined);
  // implemented, tests pass: green (the support symbol never holds the task back)
  idx = supportIndex({ written: true, implemented: true, mode: "active" });
  const pass = runs(idx, "pass", "");
  r = computeStatuses(idx, lock, pass, {}, [TASK]);
  assert.equal(r.tasks["QT-T1"].symbolStatus[SUP].status, "done");
  assert.equal(r.tasks["QT-T1"].status, "green");
  assert.equal(r.tasks["QT-T1"].next, "/hitl:review QT-T1");
  // the support body changed after the lock: wip with a re-lock reason, the task's next is the tests re-lock
  const changed = supportIndex({ written: true, implemented: true, mode: "active", body: "bodySUP3" });
  r = computeStatuses(changed, lock, runs(changed, "pass", ""), {}, [TASK]);
  assert.equal(r.tasks["QT-T1"].symbolStatus[SUP].status, "wip");
  assert.match(r.tasks["QT-T1"].symbolStatus[SUP].reasons[0], /changed since the tests lock of QT-T1: re-lock it with \/hitl:approve QT-T1 tests/);
  assert.equal(r.tasks["QT-T1"].status, "green", "the code side decides the task status after the lock");
  assert.deepEqual(r.tasks["QT-T1"].supportChanged, [SUP]);
  assert.equal(r.tasks["QT-T1"].next, "/hitl:approve QT-T1 tests");
  // the overall next step follows the task's next
  assert.equal(computeNext({ tasks: [TASK], statuses: r }).command, "/hitl:approve QT-T1 tests");
});

test("done approval: test support counts as done once locked; a body changed since the lock is refused", () => {
  const idx = supportIndex({ written: true, implemented: true, mode: "active" });
  const red = supportIndex({ written: true, mode: "active" });
  const lock = planApproval(base({ stage: "tests", index: red, lock: skeletonLock(), state: runs(red, "error", "TODO(impl): createUser") })).lock;
  const state = { ...runs(idx, "pass", ""), reviews: { "QT-T1": { verdict: "PASS", at: NOW, bodyHashes: { [CU]: "bodyCU2", [FE]: "bodyFE2" } } } };
  const statuses = computeStatuses(idx, lock, state, {}, [TASK]);
  const done = planApproval(base({ stage: "done", index: idx, lock, state, statuses }));
  assert.equal(done.ok, true, done.reasons.join("; "));
  assert.equal(done.lock.tasks["QT-T1"].doneBodyHashes[SUP], "bodySUP2");
  const changed = supportIndex({ written: true, implemented: true, mode: "active", body: "bodySUP3" });
  const st2 = { ...runs(changed, "pass", ""), reviews: state.reviews };
  const refused = planApproval(base({ stage: "done", index: changed, lock, state: st2, statuses: computeStatuses(changed, lock, st2, {}, [TASK]) }));
  assert.equal(refused.ok, false);
  assert.match(refused.reasons.join("\n"), /fakeMailer: test support is wip \(test support changed since the tests lock/);
});

// 0.30.1: a support class (a fake server) is a data symbol at the skeleton (no methods, only TODO(impl) steps) and
// a method host once the test-author writes it: it no longer counts as code, but it is still the task's test support
const FS = `${SUP_FILE}#FakeServer`;
function supportClassIndex({ withMethods = false, todos = !withMethods, mode = "todo", body } = {}) {
  const idx = fixtureIndex({ mode });
  idx.symbols[FS] = { id: FS, name: "FakeServer", file: SUP_FILE, kind: "class", exported: true, async: false, features: [], callers: [], callees: [],
    stub: false, signature: "class FakeServer", intent: "A model server that answers with canned replies.",
    tags: { task: ["QT-T1"], impl: "test-author", status: "skeleton", prio: 3, calls: [], concurrency: "none", covers: [], ac: [] },
    todos: todos ? ["1. answer each request with the next canned reply"] : [], flowSteps: [], ...(todos ? { dataTodo: true } : {}),
    sigHash: "sigFS", intentHash: "intFS", todoHash: "todoFS", bodyHash: body || (withMethods ? "bodyFS2" : "bodyFS1"), span: { start: 1, end: 9 }, docSpan: null };
  if (withMethods) idx.symbols[`${FS}.reply`] = { id: `${FS}.reply`, name: "reply", file: SUP_FILE, kind: "method", parent: FS, exported: false, async: false,
    features: [], callers: [], callees: [], stub: false, tags: {}, todos: [], sigHash: "sigR", intentHash: "intR", bodyHash: "bodyR", span: { start: 3, end: 8 } };
  return idx;
}
const CLASS_TASK = { ...TASKS[0], symbols: [...TASKS[0].symbols, { order: 3, ref: "FakeServer", change: "new", file: SUP_FILE, impl: "test-author", purpose: "canned model replies" }] };

test("a support class that gains methods in /hitl:test is locked with the tests, shows no re-lock and gates done", () => {
  const b = (o) => base({ task: CLASS_TASK, tasks: [CLASS_TASK], ...o });
  const sk = planApproval(b({ stage: "skeleton", index: supportClassIndex() }));
  assert.equal(sk.ok, true, sk.reasons.join("; "));
  assert.equal(sk.lock.symbols[FS].impl, "test-author");
  // methods written, steps still open: refused like a support function with open steps
  const open = supportClassIndex({ withMethods: true, todos: true, mode: "active" });
  const r0 = planApproval(b({ stage: "tests", index: open, lock: sk.lock, state: runs(open, "error", "TODO(impl): createUser") }));
  assert.equal(r0.ok, false);
  assert.match(r0.reasons.join("\n"), /FakeServer: test support \(@impl test-author\) still has open TODO\(impl\) steps/);
  // written: the tests lock locks its body
  const idx = supportClassIndex({ withMethods: true, mode: "active" });
  const st = runs(idx, "error", "TODO(impl): createUser");
  const r = planApproval(b({ stage: "tests", index: idx, lock: sk.lock, state: st }));
  assert.equal(r.ok, true, r.reasons.join("; "));
  assert.deepEqual(r.lock.symbols[FS].support, { task: "QT-T1", bodyHash: "bodyFS2", lockedAt: NOW, lockedBy: "human" });
  assert.deepEqual(r.support, [FS]);
  // status: done test support, no re-lock asked; next is the implement work
  const s = computeStatuses(idx, r.lock, st, {}, [CLASS_TASK]);
  assert.equal(s.tasks["QT-T1"].symbolStatus[FS].status, "done");
  assert.equal(s.tasks["QT-T1"].supportChanged, undefined);
  assert.equal(s.tasks["QT-T1"].next, "/hitl:implement QT-T1");
  // done: needs the support lock; a lock without it (the pre-0.30.1 tests lock) is refused
  const impl = supportClassIndex({ withMethods: true, mode: "active" });
  for (const id of [CU, FE]) { impl.symbols[id] = { ...impl.symbols[id], stub: false, todos: [], bodyHash: id === CU ? "bodyCU2" : "bodyFE2" }; }
  const state = { ...runs(impl, "pass", ""), reviews: { "QT-T1": { verdict: "PASS", at: NOW, bodyHashes: { [CU]: "bodyCU2", [FE]: "bodyFE2" } } } };
  const done = planApproval(b({ stage: "done", index: impl, lock: r.lock, state, statuses: computeStatuses(impl, r.lock, state, {}, [CLASS_TASK]) }));
  assert.equal(done.ok, true, done.reasons.join("; "));
  assert.equal(done.lock.tasks["QT-T1"].doneBodyHashes[FS], "bodyFS2");
  const unlocked = structuredClone(r.lock); delete unlocked.symbols[FS].support;
  const refused = planApproval(b({ stage: "done", index: impl, lock: unlocked, state, statuses: computeStatuses(impl, unlocked, state, {}, [CLASS_TASK]) }));
  assert.equal(refused.ok, false);
  assert.match(refused.reasons.join("\n"), /FakeServer: test support is wip \(test support written; it is locked with the tests \(\/hitl:approve QT-T1 tests\)\)/);
});

test("drift: SUPPORT_CHANGED on a locked support body; IMPL_OWNER_FILE on a misplaced owner; no ORPHAN in test files", async () => {
  const root = mkdtempSync(join(tmpdir(), "hitl-support-"));
  const red = supportIndex({ written: true, mode: "active" });
  const lock = planApproval(base({ stage: "tests", index: red, lock: skeletonLock(), state: runs(red, "error", "TODO(impl): createUser") })).lock;
  const opts = () => ({ config: { testGlobs: ["tests/**"], orphanScope: "tracked-files", intent: { idRefs: "off", history: "off" } }, lock, state: emptyState(), tasks: [TASK] });
  const clean = await computeDriftFrom(root, red, opts());
  assert.ok(!clean.items.some((i) => ["SUPPORT_CHANGED", "IMPL_OWNER_FILE"].includes(i.code)), JSON.stringify(clean.items.map((i) => i.code)));
  const changed = supportIndex({ written: true, mode: "active", body: "bodySUP3" });
  changed.symbols[`${SUP_FILE}#untaggedHelper`] = { ...changed.symbols[SUP], id: `${SUP_FILE}#untaggedHelper`, name: "untaggedHelper", tags: { task: [], calls: [] } };
  const d = await computeDriftFrom(root, changed, opts());
  const sc = d.items.find((i) => i.code === "SUPPORT_CHANGED");
  assert.equal(sc?.level, "warn");
  assert.match(sc.message, /test support fakeMailer \(locked with the tests of QT-T1\) changed since the tests lock\. Re-lock it with \/hitl:approve QT-T1 tests/);
  assert.ok(!d.items.some((i) => i.code === "ORPHAN" && i.symbol.endsWith("#untaggedHelper")), "untagged code in a test file is test code");
  assert.ok(!d.items.some((i) => i.code === "BODY_CHANGED" && i.symbol === SUP));
  // a draft (unlocked) test-support symbol outside a test file, and a draft agent symbol inside one: warn
  const mis = supportIndex({ file: "src/support.ts" });
  mis.symbols[`${SUP_FILE}#agentHelper`] = { ...mis.symbols["src/support.ts#fakeMailer"], id: `${SUP_FILE}#agentHelper`, name: "agentHelper", file: SUP_FILE, tags: { task: ["QT-T1"], impl: "agent", calls: [] } };
  const d2 = await computeDriftFrom(root, mis, { ...opts(), lock: emptyLock() });
  const own = d2.items.filter((i) => i.code === "IMPL_OWNER_FILE");
  assert.deepEqual(own.map((i) => [i.level, i.symbol]).sort(), [["warn", "src/support.ts#fakeMailer"], ["warn", `${SUP_FILE}#agentHelper`]].sort());
});

test("trace: test support is test code (no SYMBOL_NO_TEST); status tag done after the lock is not forged", async () => {
  const red = supportIndex({ written: true, mode: "active" });
  const st = runs(red, "error", "TODO(impl): createUser");
  const lock = planApproval(base({ stage: "tests", index: red, lock: skeletonLock(), state: st })).lock;
  const tr = buildTrace({ index: red, lock, state: st, tasks: [TASK], statuses: computeStatuses(red, lock, st, {}, [TASK]) }, { kind: "task", id: "QT-T1" });
  assert.ok(!tr.items.some((i) => i.code === "SYMBOL_NO_TEST" && i.ref === SUP), JSON.stringify(tr.items.filter((i) => i.code === "SYMBOL_NO_TEST")));
  const changed = supportIndex({ written: true, mode: "active", body: "bodySUP3" });
  changed.symbols[SUP].tags.status = "done";
  const root = mkdtempSync(join(tmpdir(), "hitl-support-"));
  const d = await computeDriftFrom(root, changed, { config: { testGlobs: ["tests/**"], intent: { idRefs: "off", history: "off" } }, lock, state: emptyState(), tasks: [TASK] });
  assert.ok(!d.items.some((i) => i.code === "STATUS_FORGED"), "a support lock is a recorded done");
  assert.ok(d.items.some((i) => i.code === "STATUS_TAG_STALE" && i.symbol === SUP && i.level === "warn"));
});

test("test globs: extraTestGlobs is appended to testGlobs; the 0.25 defaults cover common test-only paths", () => {
  const cfg = { testGlobs: ["tests/**"], extraTestGlobs: ["internal/fixtures/**", "src/mocks/**"] };
  assert.deepEqual(testGlobsOf(cfg), ["tests/**", "internal/fixtures/**", "src/mocks/**"]);
  assert.equal(isTestFile("tests/a.py", cfg), true);
  assert.equal(isTestFile("internal/fixtures/db.go", cfg), true);
  assert.equal(isTestFile("src/mocks/x.ts", cfg), true);
  assert.equal(isTestFile("src/app.ts", cfg), false);
  assert.equal(isTestFile("internal/fixtures/db.go", { testGlobs: ["tests/**"] }), false, "no extraTestGlobs key: testGlobs only");
  assert.deepEqual(DEFAULTS.extraTestGlobs, []);
  for (const f of ["spec/models/user_spec.rb", "spec/support/factories.rb", "e2e/login.ts", "cypress/support/commands.ts",
    "app/src/testFixtures/kotlin/Builders.kt", "app/src/integrationTest/java/RepoIT.java", "internal/testutil/db.go",
    "pkg/testutil/clock.go", "jest.setup.ts", "web/vitest.setup.mjs", "src/setupTests.js", "Billing.Tests/FakeClock.cs",
    "tests/conftest.py", "conftest.py"]) assert.equal(isTestFile(f), true, f);
  for (const f of ["src/mocks/x.ts", "src/testing/helpers.ts", "src/helpers/db.ts", "lib/specification.rb", "src/e2e.ts",
    "src/lib.rs", "src/Billing/Invoice.cs", "setup.py", "internal/util/db.go"]) assert.equal(isTestFile(f), false, f);
});
