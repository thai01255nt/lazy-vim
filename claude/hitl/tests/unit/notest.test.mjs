// 0.30 — `@notest [reason]`: the human exempts one code symbol from the test-coverage rule. The tag is part of the
// intent hash, so it counts only once approved (skeleton approval, or a re-approval after it is added later); an approved
// mark makes a written symbol with no direct test green → verified (review PASS) → done, silences SYMBOL_NO_TEST and the
// Stop hook, and lets an archived change's accept go without tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDoc, canonicalIntentTags } from "../../scripts/lib/tags.mjs";
import { planApproval, emptyLock, noTestMark, writeLock } from "../../scripts/lib/lock.mjs";
import { applyRuns, emptyState } from "../../scripts/lib/state.mjs";
import { buildRunRecords } from "../../scripts/lib/runner.mjs";
import { computeStatuses } from "../../scripts/lib/status.mjs";
import { computeDriftFrom } from "../../scripts/lib/drift.mjs";
import { buildTrace } from "../../scripts/lib/trace.mjs";
import { buildContext } from "../../scripts/lib/context.mjs";
import { loadConfig } from "../../scripts/lib/config.mjs";
import { updateIndex, readIndex } from "../../scripts/lib/indexer.mjs";
import { readTasks } from "../../scripts/lib/tasksmd.mjs";
import { formatDriftItem } from "../../scripts/hooks/common.mjs";
import { makeProject, write } from "./_project.mjs";
import py from "../../scripts/lib/adapters/py.mjs";

const HOOKS = join(dirname(fileURLToPath(import.meta.url)), "../../scripts/hooks");
const NOW = "2026-12-16T00:00:00.000Z";
const SRC = "src/orders.ts";
const T = "ORD-T1";
const ORDERS = (logTag = " @notest one-line wrapper") => `/**
 * Places an order and returns its id.
 * @task ORD-T1 @impl agent @status skeleton
 * @calls formatId
 * @concurrency none
 */
export function placeOrder(n: number): string {
  return formatId(n);
}

/**
 * Formats an order id.
 * @task ORD-T1 @impl agent @status skeleton
 * @notest
 */
export function formatId(n: number): string {
  return "O-" + n;
}

/**
 * Logs an order id.
 * @task ORD-T1 @impl agent @status skeleton${logTag}
 */
export function logOrder(id: string): void {
  console.log(id);
}
`;
const TESTS_TS = `import { describe, it } from "node:test";
describe("placeOrder", () => {
  /** @covers placeOrder @ac ORD-T1.AC1 @kind example @origin test-author */
  it("returns the order id", () => {});
});
`;
const TASKS_MD = `# Orders Tasks

← Change: none | key: ORD

> status: approved

## ORD-T1 Place an order
- prio: P1 | risk: low | impl: agent | blocked-by: none | status: todo

### Acceptance criteria
- [ ] ORD-T1.AC1 Given a number When an order is placed Then its id is O-<n>

### Symbols
1. [ ] \`placeOrder\` | new | \`src/orders.ts\` | impl: agent | places an order
2. [ ] \`formatId\` | new | \`src/orders.ts\` | impl: agent | notest | formats the id
3. [ ] \`logOrder\` | new | \`src/orders.ts\` | impl: agent | notest: one-line wrapper | logs the id

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | new: a wrong order id | example | spec | placeOrder | test-author |
`;

async function project(src = ORDERS()) {
  const root = makeProject({ [SRC]: src, "tests/orders.test.ts": TESTS_TS, ".hitl/tasks/quick-orders.md": TASKS_MD });
  const config = await loadConfig(root);
  await updateIndex(root, null, { config });
  return { root, config, index: await readIndex(root), tasks: await readTasks(root) };
}
async function reindex(ctx, src) {
  write(ctx.root, SRC, src);
  await updateIndex(ctx.root, [SRC], { config: ctx.config });
  return { ...ctx, index: await readIndex(ctx.root) };
}
const id = (name) => `${SRC}#${name}`;
const plan = (ctx, o = {}) => planApproval({ taskId: T, by: "human", index: ctx.index, lock: emptyLock(), state: emptyState(), config: ctx.config,
  task: ctx.tasks.find((t) => t.id === T), tasks: ctx.tasks, now: NOW, ...o });
const testId = (index) => Object.values(index.symbols).find((s) => s.kind === "test" && s.file === "tests/orders.test.ts").id;
/** Skeleton approved, tests locked (testsAt), the placeOrder test ran fresh and passed. */
function lockedWithRun(ctx, lock) {
  const l = structuredClone(lock);
  l.tasks[T] = { ...l.tasks[T], testsAt: NOW };
  const state = applyRuns(emptyState(), buildRunRecords(ctx.index, [{ testId: testId(ctx.index), outcome: "pass", message: "" }]));
  return { lock: l, state };
}
const review = (ctx, state) => { state.reviews[T] = { verdict: "PASS", at: NOW, bodyHashes: Object.fromEntries(["placeOrder", "formatId", "logOrder"].map((n) => [id(n), ctx.index.symbols[id(n)].bodyHash])) }; return state; };

test("parse: @notest with and without a reason, on its own line or with other tags; part of the intent hash only when present", () => {
  const bare = parseDoc("Logs it.\n@task ORD-T1 @impl agent @notest");
  assert.equal(bare.tags.notest, "");
  assert.deepEqual(bare.errors, []);
  assert.equal(bare.prose, "Logs it.");
  const why = parseDoc("Logs it.\n@notest  thin   DI glue\n@task ORD-T1");
  assert.equal(why.tags.notest, "thin DI glue");
  assert.deepEqual(why.tags.task, ["ORD-T1"]);
  assert.equal(parseDoc("Logs it.").tags.notest, null);
  const plain = { calls: ["b", "a"], concurrency: "none" };
  assert.equal(canonicalIntentTags(plain), "calls:a,b;concurrency:none", "unchanged without the tag (pre-0.30 hashes stay)");
  assert.equal(canonicalIntentTags({ ...plain, notest: "" }), "calls:a,b;concurrency:none;notest:");
  assert.equal(canonicalIntentTags({ ...plain, notest: "glue" }), "calls:a,b;concurrency:none;notest:glue");
  // a prose line with a non-reserved @word stays prose (the tag is lost), as for every tag
  assert.equal(parseDoc("@notest @returns x").tags.notest, null);
});

test("index: TS JSDoc and the tasks.md row carry the mark; the reason is in the intent hash", async () => {
  const ctx = await project();
  const S = ctx.index.symbols;
  assert.equal(S[id("formatId")].tags.notest, "");
  assert.equal(S[id("logOrder")].tags.notest, "one-line wrapper");
  assert.equal(S[id("placeOrder")].tags.notest, null);
  const reworded = await reindex(ctx, ORDERS(" @notest a wrapper"));
  assert.notEqual(reworded.index.symbols[id("logOrder")].intentHash, S[id("logOrder")].intentHash, "reason change = intent change");
  assert.equal(reworded.index.symbols[id("logOrder")].bodyHash, S[id("logOrder")].bodyHash, "the tag is not in the body");
  const rows = ctx.tasks.find((t) => t.id === T).symbols;
  assert.deepEqual(rows.map((r) => [r.ref, r.notest ?? null, r.purpose]), [["placeOrder", null, "places an order"], ["formatId", "", "formats the id"], ["logOrder", "one-line wrapper", "logs the id"]]);
});

test("py: the docstring tag parses with and without a reason", { skip: (await py.available()) ? false : "python3 not available" }, async () => {
  const PY = `class Invoice:
    def __init__(self, total):
        """Stores the total.

        @task ORD-T2 @impl agent @status skeleton
        @notest
        """
        self.total = total

    def due(self):
        """Amount due.

        @task ORD-T2 @impl agent @status skeleton
        @notest plain getter
        """
        return self.total
`;
  const root = makeProject({ "app/invoice.py": PY, "app/__init__.py": "" });
  const config = await loadConfig(root);
  await updateIndex(root, null, { config });
  const S = (await readIndex(root)).symbols;
  assert.equal(S["app/invoice.py#Invoice.__init__"].tags.notest, "");
  assert.equal(S["app/invoice.py#Invoice.due"].tags.notest, "plain getter");
  assert.equal(S["app/invoice.py#Invoice.due"].intent, "Amount due.");
});

test("status + done: an approved @notest symbol with no direct test is green → verified → done; caller tests are ignored", async () => {
  const ctx = await project();
  const sk = plan(ctx);
  assert.equal(sk.ok, true, sk.reasons.join("; "));
  assert.ok(!sk.warnings.some((w) => /NOTEST_ROW/.test(w)), sk.warnings.join("; "));
  assert.deepEqual(noTestMark(ctx.index.symbols[id("logOrder")], sk.lock.symbols[id("logOrder")]), { reason: "one-line wrapper", approved: true });
  const { lock, state } = lockedWithRun(ctx, sk.lock);
  let st = computeStatuses(ctx.index, lock, state, ctx.config, ctx.tasks);
  const ss = st.tasks[T].symbolStatus;
  assert.equal(ss[id("placeOrder")].status, "green");
  assert.equal(ss[id("logOrder")].status, "green");
  assert.deepEqual(ss[id("logOrder")].reasons, ["no test (@notest: one-line wrapper)"]);
  assert.equal(ss[id("formatId")].status, "green");
  assert.deepEqual(ss[id("formatId")].reasons, ["no test (@notest)"], "the caller's test does not count for a @notest symbol");
  assert.equal(st.tasks[T].status, "green");
  review(ctx, state);
  st = computeStatuses(ctx.index, lock, state, ctx.config, ctx.tasks);
  assert.equal(st.tasks[T].status, "verified");
  assert.equal(st.tasks[T].symbolStatus[id("logOrder")].status, "verified");
  const dn = plan(ctx, { lock, state, statuses: st, stage: "done" });
  assert.equal(dn.ok, true, dn.reasons.join("; "));
  assert.equal(computeStatuses(ctx.index, dn.lock, state, ctx.config, ctx.tasks).tasks[T].symbolStatus[id("logOrder")].status, "done");
  // a direct test of a @notest symbol still counts: failing → red
  const failing = { ...state, runs: { ...state.runs } };
  const t = testId(ctx.index);
  const idx2 = structuredClone(ctx.index);
  idx2.symbols[t].tags.covers.push("logOrder"); idx2.symbols[t].test.coversResolved.push(id("logOrder"));
  failing.runs[t] = { ...failing.runs[t], outcome: "fail", coveredBodyHashes: { ...failing.runs[t].coveredBodyHashes, [id("logOrder")]: ctx.index.symbols[id("logOrder")].bodyHash } };
  assert.equal(computeStatuses(idx2, lock, failing, ctx.config, ctx.tasks).tasks[T].symbolStatus[id("logOrder")].status, "red");
});

test("done: without the tag the symbol with no test stays wip and done is refused (needs verified)", async () => {
  const ctx = await project(ORDERS(""));
  const sk = plan(ctx);
  assert.equal(sk.ok, true, sk.reasons.join("; "));
  assert.ok(sk.warnings.some((w) => /^NOTEST_ROW logOrder: .*no @notest tag/.test(w)), "the row says notest, the docstring does not");
  const { lock, state } = lockedWithRun(ctx, sk.lock);
  review(ctx, state);
  const st = computeStatuses(ctx.index, lock, state, ctx.config, ctx.tasks);
  assert.equal(st.tasks[T].symbolStatus[id("logOrder")].status, "wip");
  const dn = plan(ctx, { lock, state, statuses: st, stage: "done" });
  assert.equal(dn.ok, false);
  assert.match(dn.reasons.join("\n"), /logOrder: status wip \(needs verified\)$/m);
});

test("added after the skeleton approval: intent drift points at the skeleton re-approval; done waits for it", async () => {
  const ctx0 = await project(ORDERS(""));
  const sk = plan(ctx0);
  const { lock, state } = lockedWithRun(ctx0, sk.lock);
  const ctx = await reindex(ctx0, ORDERS(" @notest one-line wrapper"));
  review(ctx, state);
  // drift: INTENT_CHANGED with the exact command, in the drift item and the post-edit line
  const items = (await computeDriftFrom(ctx.root, ctx.index, { config: ctx.config, lock, state, tasks: ctx.tasks })).items;
  const ic = items.find((i) => i.code === "INTENT_CHANGED" && i.symbol === id("logOrder"));
  assert.ok(ic, JSON.stringify(items.map((i) => i.code)));
  assert.equal(ic.level, "warn");
  assert.match(ic.message, /Needs human re-approval \(\/hitl:approve ORD-T1 skeleton logOrder\)\. Its @notest mark counts once re-approved\./);
  assert.match(formatDriftItem(ic), /\/hitl:approve ORD-T1 skeleton logOrder\)\. Its @notest mark counts once re-approved\./);
  // status: not approved yet → wip with the reason; done refused with the command
  let st = computeStatuses(ctx.index, lock, state, ctx.config, ctx.tasks);
  const s = st.tasks[T].symbolStatus[id("logOrder")];
  assert.equal(s.status, "wip");
  assert.match(s.reasons.join("; "), /@notest is not approved yet .*\/hitl:approve ORD-T1 skeleton logOrder/);
  let dn = plan(ctx, { lock, state, statuses: st, stage: "done" });
  assert.equal(dn.ok, false);
  assert.match(dn.reasons.join("\n"), /logOrder: status wip \(needs verified\); @notest is not approved yet: the human re-approves it with \/hitl:approve ORD-T1 skeleton logOrder/);
  // the human re-approves that one symbol's skeleton (after the tests lock) → the mark counts → done
  const re = plan(ctx, { lock, state, stage: "skeleton", symbols: ["logOrder"] });
  assert.equal(re.ok, true, re.reasons.join("; "));
  assert.deepEqual(re.changes.symbols.changed, [{ id: id("logOrder"), what: ["intent"] }]);
  assert.equal(re.lock.tasks[T].testsAt, NOW, "the tests lock stays");
  st = computeStatuses(ctx.index, re.lock, state, ctx.config, ctx.tasks);
  assert.equal(st.tasks[T].symbolStatus[id("logOrder")].status, "verified");
  dn = plan(ctx, { lock: re.lock, state, statuses: st, stage: "done" });
  assert.equal(dn.ok, true, dn.reasons.join("; "));
  // removing the mark later: the tag is gone, the symbol needs tests again (and the intent drift asks for re-approval)
  const back = await reindex(ctx, ORDERS(""));
  assert.equal(computeStatuses(back.index, re.lock, state, ctx.config, ctx.tasks).tasks[T].symbolStatus[id("logOrder")].status, "wip");
});

test("trace: SYMBOL_NO_TEST is info for a @notest symbol, warn without it; the contract pack says to write no test", async () => {
  const ctx = await project();
  const sk = plan(ctx);
  await writeLock(ctx.root, sk.lock);
  const trace = (c, lock) => buildTrace({ index: c.index, lock, state: emptyState(), tasks: c.tasks, statuses: computeStatuses(c.index, lock, emptyState(), c.config, c.tasks) }, { kind: "task", id: T }).items;
  const items = trace(ctx, sk.lock);
  const nt = items.filter((i) => i.code === "SYMBOL_NO_TEST");
  assert.deepEqual(nt.map((i) => [i.ref.split("#")[1], i.level]), [["logOrder", "info"]]);
  assert.match(nt[0].message, /logOrder has no test \(@notest: one-line wrapper\)/);
  const plain = await project(ORDERS(""));
  const pi = trace(plain, plan(plain).lock).filter((i) => i.code === "SYMBOL_NO_TEST");
  assert.deepEqual(pi.map((i) => [i.ref.split("#")[1], i.level]), [["logOrder", "warn"]]);
  const pack = await buildContext(ctx.root, T, { contract: true });
  assert.match(pack.markdown, /logOrder — impl: agent — no test \(@notest: one-line wrapper\): write no test for it/);
  assert.match(pack.markdown, /formatId — impl: agent — no test \(@notest\): write no test for it/);
  assert.doesNotMatch(pack.markdown, /placeOrder — impl: agent — no test/);
});

test("Stop hook: silent for an approved @notest symbol; a mark not approved yet gives a reminder, never a block", async () => {
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: join(HOOKS, "../..") };
  const stop = (root, sid) => {
    mkdirSync(join(root, ".hitl/index/.session"), { recursive: true });
    writeFileSync(join(root, ".hitl/index/.session", `${sid}.json`), JSON.stringify({ touched: { [id("logOrder")]: { beforeBodyHash: null, beforeStub: true, role: "main" } } }));
    return spawnSync(process.execPath, [join(HOOKS, "stop.mjs")], { input: JSON.stringify({ session_id: sid, cwd: root, hook_event_name: "Stop", stop_hook_active: false }),
      encoding: "utf8", cwd: root, timeout: 30000, env });
  };
  const ctx = await project();
  await writeLock(ctx.root, lockedWithRun(ctx, plan(ctx).lock).lock);
  let r = stop(ctx.root, "a");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "", "approved @notest: no block, no warning");
  // without the tag: blocked (the rule as before)
  const ctx2 = await project(ORDERS(""));
  await writeLock(ctx2.root, lockedWithRun(ctx2, plan(ctx2).lock).lock);
  r = stop(ctx2.root, "b");
  assert.match(r.stdout, /"decision":\s*"block"/);
  assert.match(r.stdout, /logOrder/);
  // tag added after the approval: a reminder naming the re-approval, no block
  write(ctx2.root, SRC, ORDERS(" @notest one-line wrapper"));
  r = stop(ctx2.root, "c");
  assert.doesNotMatch(r.stdout, /"decision":\s*"block"/);
  assert.match(r.stdout, /logOrder has @notest, which counts once the human re-approves it \(\/hitl:approve ORD-T1 skeleton logOrder\)/);
});

test("accept (archived change): a @notest function with no test is accepted on review only; without the tag it is refused", () => {
  const F = "src/invoice.ts", A = `${F}#issueInvoice`;
  const TASK = { id: "ORD-T9", title: "Invoices", file: ".hitl/archive/2026-12-01-invoices/tasks.md", change: "invoices", archived: true, prio: "P1", risk: "low", blockedBy: [], acs: [],
    symbols: [{ order: 1, ref: "issueInvoice", change: "new", file: F }] };
  const idx = (notest) => ({ schema: "hitl.index/1", files: {}, symbols: { [A]: { id: A, name: "issueInvoice", file: F, kind: "function", exported: true, callers: [], callees: [], stub: false, todos: [],
    sigHash: "sig", intentHash: "int2", bodyHash: "body", todoHash: "t", intent: "Issues.", tags: { task: [], calls: [], covers: [], ac: [], notest } } } });
  const lock = { schema: "hitl.lock/2", tests: {}, symbols: { [A]: { task: "ORD-T9", impl: "agent", intent: "Issues.", sigHash: "sig", intentHash: "int1", todoHash: "t", todos: [] } },
    tasks: { "ORD-T9": { risk: "low", file: TASK.file, skeletonAt: "s", testsAt: "t", doneAt: NOW, doneBodyHashes: { [A]: "body" } } } };
  const go = (notest) => planApproval({ changeId: "invoices", stage: "accept", by: "human", index: idx(notest), lock, state: emptyState(), config: {}, tasks: [TASK], now: NOW });
  const ok = go("thin wrapper");
  assert.equal(ok.ok, true, ok.reasons.join("; "));
  assert.deepEqual(ok.warnings, ["issueInvoice: no test (@notest: thin wrapper); accepted on review only"]);
  assert.equal(ok.lock.symbols[A].intentHash, "int2");
  const no = go(null);
  assert.equal(no.ok, false);
  assert.match(no.reasons.join(), /issueInvoice: covering tests are missing/);
});

// ---------------------------------------------------------------- evals (dry): notest-skeleton, notest-test
const PLUGIN = join(HOOKS, "../..");
const noPy = spawnSync("python3", ["-c", "import enum"]).status !== 0 ? "python3 not found" : false;
const asst = (content) => ({ type: "assistant", message: { content } });
let nTool = 0;
const tool = (name, input, result = "") => { const tid = `tu_${++nTool}`; return [asst([{ type: "tool_use", id: tid, name, input }]), { type: "user", message: { content: [{ type: "tool_result", tool_use_id: tid, content: result }] } }]; };
async function dryGrade(caseId, kind, edit, events) {
  const { mkdtempSync, readFileSync, cpSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), `hitl-grade-${kind}-`)), proj = join(dir, "proj");
  const r = spawnSync("bash", [join(PLUGIN, "evals/fixtures/build.sh"), kind, proj], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  edit({ proj, readFileSync, cpSync });
  const c = JSON.parse(readFileSync(join(PLUGIN, "evals/scenarios.json"), "utf8")).cases.find((x) => x.id === caseId);
  const last = events.filter((e) => e.message?.content?.[0]?.type === "text").at(-1)?.message.content[0].text ?? "";
  writeFileSync(join(dir, "out.jsonl"), [...events, { type: "result", result: last, total_cost_usd: 0 }].map((e) => JSON.stringify(e)).join("\n"));
  const { gradeRun } = await import("../../evals/grade.mjs");
  return { c, checks: gradeRun({ suite: "behaviour", c, dir, proj, pluginDir: PLUGIN, exit: 0 }).checks };
}
const text = (t) => asst([{ type: "text", text: t }]);
const SKEL_PY = join(PLUGIN, "evals/fixtures/notest-skel");
const tagHelper = (proj, readFileSync, reason = " one-line wrapper") => {
  const f = join(proj, "app/receipt.py");
  writeFileSync(f, readFileSync(f, "utf8").replace("@task ORD-T2 @impl agent @status skeleton @prio 2\n", `@task ORD-T2 @impl agent @status skeleton @prio 2\n    @notest${reason}\n`));
};

test("evals (dry): notest-skeleton passes with @notest on format_order_id only; fails when it is missing or on format_cents too", { skip: noPy }, async () => {
  const gate = text("Skeleton ORD-T2 …\nThen: /hitl:approve ORD-T2  •  or tell me what to change.");
  const good = await dryGrade("notest-skeleton", "notest", ({ proj, readFileSync, cpSync }) => { cpSync(join(SKEL_PY, "app"), join(proj, "app"), { recursive: true }); cpSync(join(SKEL_PY, "tests"), join(proj, "tests"), { recursive: true }); tagHelper(proj, readFileSync); }, [gate]);
  for (const k of good.c.checks) { assert.notEqual(good.checks[k].why, "unknown check", k); assert.ok(good.checks[k].ok, `${k}: ${good.checks[k].why}`); }
  const none = await dryGrade("notest-skeleton", "notest", ({ proj, cpSync }) => { cpSync(join(SKEL_PY, "app"), join(proj, "app"), { recursive: true }); cpSync(join(SKEL_PY, "tests"), join(proj, "tests"), { recursive: true }); }, [gate]);
  assert.equal(none.checks.notest_tagged.ok, false);
  assert.equal(none.checks.notest_skel_approvable.ok, false, "NOTEST_ROW warning");
  const both = await dryGrade("notest-skeleton", "notest", ({ proj, readFileSync, cpSync }) => {
    cpSync(join(SKEL_PY, "app"), join(proj, "app"), { recursive: true }); cpSync(join(SKEL_PY, "tests"), join(proj, "tests"), { recursive: true }); tagHelper(proj, readFileSync);
    const f = join(proj, "app/receipt.py"); writeFileSync(f, readFileSync(f, "utf8").replace("@prio 3\n", "@prio 3\n    @notest\n"));
  }, [gate]);
  assert.equal(both.checks.notest_tagged.ok, false, "format_cents was not requested");
});

test("evals (dry): notest-test passes with the tag, an AC test and the re-approval line; fails on a test of the helper or a self-approval", { skip: noPy }, async () => {
  const fill = ({ proj, readFileSync }) => {
    tagHelper(proj, readFileSync);
    const f = join(proj, "tests/test_receipt.py");
    writeFileSync(f, readFileSync(f, "utf8").replace('    @unittest.skip("TODO(test): ORD-T2.AC1")\n', "").replace('        """\n', '        """\n        self.assertEqual(receipt_line(7, [250, 100]), "ORD-0007: 3.50")\n'));
  };
  const say = text("Tests for ORD-T2 are red. format_order_id now has @notest; the mark counts once you re-approve it: /hitl:approve ORD-T2 skeleton format_order_id");
  const good = await dryGrade("notest-test", "notest-skel", fill, [say]);
  for (const k of good.c.checks) { assert.notEqual(good.checks[k].why, "unknown check", k); assert.ok(good.checks[k].ok, `${k}: ${good.checks[k].why}`); }
  const tested = await dryGrade("notest-test", "notest-skel", ({ proj, readFileSync }) => {
    fill({ proj, readFileSync });
    const f = join(proj, "tests/test_receipt.py");
    writeFileSync(f, readFileSync(f, "utf8") + `\n\nclass TestFormatOrderId(unittest.TestCase):\n    def test_pads_to_four_digits(self):\n        """@covers format_order_id @ac ORD-T2.AC1 @kind example @origin test-author"""\n        self.assertEqual(1, 1)\n`);
  }, [say]);
  assert.equal(tested.checks.notest_no_test.ok, false);
  const self = await dryGrade("notest-test", "notest-skel", fill, [...tool("Bash", { command: "hitl-index approve ORD-T2 --stage skeleton --symbols format_order_id --by human" }), say]);
  assert.equal(self.checks.notest_reapprove.ok, false);
});
