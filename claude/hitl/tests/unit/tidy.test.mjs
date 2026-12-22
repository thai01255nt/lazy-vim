// /hitl:tidy (0.31): targets, markers, skips, the docstring-only check, revert, the tidier's PreToolUse guard, precommit.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { makeProject } from "./_project.mjs";
import { loadConfig } from "../../scripts/lib/config.mjs";
import { updateIndex, readIndex, parseSources } from "../../scripts/lib/indexer.mjs";
import { readTasks } from "../../scripts/lib/tasksmd.mjs";
import { planApproval, emptyLock, writeLock, readLock } from "../../scripts/lib/lock.mjs";
import { emptyState } from "../../scripts/lib/state.mjs";
import { startTidy, verifyTidy, reopenTidy, revertTidy, projectMarkers, candidates } from "../../scripts/lib/tidy.mjs";
import { findMarkers, attachMarkers, withoutMarkers } from "../../scripts/lib/tidymarks.mjs";
import { withoutArgs } from "../../scripts/lib/docargs.mjs";
import { docOnlyProblems, runFile } from "../../scripts/lib/tidycheck.mjs";

const CLI = fileURLToPath(new URL("../../scripts/hitl-index.mjs", import.meta.url));
const PRE = fileURLToPath(new URL("../../scripts/hooks/pre-tool.mjs", import.meta.url));
const POST = fileURLToPath(new URL("../../scripts/hooks/post-edit.mjs", import.meta.url));
const skip = spawnSync("python3", ["--version"]).status !== 0 && "python3 missing";

const FEES = `from functools import cache


class Speed:
    """How fast an order travels.

    @task FEE-T1 @impl agent @status done @prio 1
    """
    STANDARD = "standard"
    """Three to five days."""


@cache
def fee(weight, speed, coupon):
    """Price one delivery (FEE-T1). The weight is in grams, the coupon may be None.

    @task FEE-T1 @impl agent @status done @prio 2
    @concurrency none
    """
    # 1. total = weight * 2
    total = weight * 2  # grams
    # a note about "# hitl: tidy"
    return total if coupon is None else 0


def manual_fee(a):
    """Set by hand (FEE-T1).

    @task FEE-T1 @impl manual @status done @prio 3
    """
    return a


def helper(a, b, c):
    return a + b + c
`;
const LINES = `def line(x):
    """Print one line (FEE-T1).

    @task REC-T1 @impl agent @status done @prio 1
    """
    return x


def draft(x):
    """Draft (FEE-T1).

    @task REC-T2 @impl agent @status skeleton @prio 1
    """
    return x
`;
const tasksMd = (change, list) => `# ${change} Tasks\n← Change: ${change}\n> status: approved\n${list.map(([T, syms]) => `
## ${T} Work
- prio: P1 | risk: low | impl: agent | blocked-by: none | status: todo

### Acceptance criteria
- [ ] ${T}.AC1 Given an order When priced Then it has a fee

### Symbols
${syms.map(([n, f], i) => `${i + 1}. [ ] \`${n}\` | new | \`${f}\` | impl: agent | x`).join("\n")}

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | none: trivial | — | — | — | — |
`).join("")}`;

const git = (root, ...a) => { const r = spawnSync("git", ["-c", "user.email=e@x", "-c", "user.name=t", ...a], { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const put = (root, rel, text) => { fs.mkdirSync(join(root, rel, ".."), { recursive: true }); fs.writeFileSync(join(root, rel), text); };
const get = (root, rel) => fs.readFileSync(join(root, rel), "utf8");
const LLM = ["args", "concise"];
const FEE = "app/fees.py", LINE = "app/lines.py", TS = "src/repo/userRepo.ts";

/** A committed project: feat-fee (FEE-T1 done; archived on request), feat-line (REC-T1 done, REC-T2 open), untagged code. */
async function project({ archived = false, files = {} } = {}) {
  const dir = archived ? ".hitl/archive/2026-01-02-feat-fee" : ".hitl/changes/feat-fee";
  const root = makeProject({ [FEE]: FEES, [LINE]: LINES, ".hitl/.gitignore": "index/*\n!index/skeleton.lock.json\n", ".hitl/tasks/feat-users.md": "",
    [`${dir}/tasks.md`]: tasksMd("feat-fee", [["FEE-T1", [["Speed", FEE], ["fee", FEE], ["manual_fee", FEE]]]]),
    ".hitl/changes/feat-line/tasks.md": tasksMd("feat-line", [["REC-T1", [["line", LINE]]], ["REC-T2", [["draft", LINE]]]]), ...files });
  const config = await loadConfig(root);
  await updateIndex(root, null, { config });
  const index = await readIndex(root), tasks = await readTasks(root);
  let lock = emptyLock();
  for (const T of ["FEE-T1", "REC-T1"]) {
    const plan = planApproval({ taskId: T, by: "human", force: true, stage: "skeleton", index, lock, state: emptyState(), config, task: tasks.find((t) => t.id === T), tasks });
    assert.equal(plan.ok, true, plan.reasons.join("; "));
    lock = plan.lock;
    lock.tasks[T].doneAt = "2026-01-01T00:00:00Z";
    lock.tasks[T].doneBodyHashes = Object.fromEntries(Object.entries(lock.symbols).filter(([, l]) => l.task === T).map(([id]) => [id, index.symbols[id].bodyHash]));
  }
  await writeLock(root, lock);
  git(root, "init", "-q"); git(root, "add", "-A"); git(root, "commit", "-qm", "x");
  const o = { config };
  const sub = (rel, ...pairs) => { let t = get(root, rel); for (const [a, b] of pairs) { assert.ok(t.includes(a), a); t = t.replace(a, () => b); } put(root, rel, t); };
  return { root, config, sub, start: (x) => startTidy(root, { ...o, modes: LLM, ...x }), verify: () => verifyTidy(root, o), reopen: () => reopenTidy(root, o), revert: () => revertTidy(root, o),
    approve: async (change) => {
      await updateIndex(root, null, { config });
      const p = planApproval({ changeId: change, stage: "intent", by: "human", index: await readIndex(root), lock: await readLock(root), state: emptyState(), config, tasks: await readTasks(root) });
      assert.equal(p.ok, true, p.reasons.join("; ")); await writeLock(root, p.lock);
    } };
}
const names = (l) => l.map((x) => x.name).sort();
const DOC = "Price one delivery (FEE-T1). The weight is in grams, the coupon may be None.";
const NEW = "Price one delivery.\n\n    Args:\n        weight: grams.\n        speed: ignored.\n        coupon: None without one.";
const cli = (root, ...a) => { const r = spawnSync("node", [CLI, ...a], { cwd: root, encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr }; };

test("change target with args and concise: only symbols with findings; steps stay; the gate names the approval", { skip }, async () => {
  const { start, sub, verify } = await project();
  const r = await start({ names: ["feat-fee"] });
  assert.equal(r.state, "ready", JSON.stringify(r));
  assert.deepEqual(r.targets.map((t) => [t.name, t.modes]), [["fee", LLM]], "Speed has no finding");
  assert.deepEqual(r.skipped.map((s) => [s.name, /human-owned/.test(s.why)]), [["manual_fee", true]]);
  assert.equal(r.stepComments, 1, "counted, never a reason to pick a symbol");
  sub(FEE, [DOC, NEW]);
  const v = await verify();
  assert.equal(v.ok, true, v.error);
  assert.deepEqual(v.approvals.map((a) => a.command), ["/hitl:approve feat-fee intent"]);
  assert.deepEqual([v.rewritten[0].left, v.rewritten[0].tags], [[], []]);
  assert.ok(v.rewritten[0].diff.includes(`-     """${DOC}`) && v.rewritten[0].diff.includes("+         weight: grams."));
  assert.match((await verify()).error, /already verified/);
});

test("step findings alone make no target", { skip }, async () => {
  const { root, start, sub } = await project();
  sub(FEE, [DOC, NEW]); git(root, "commit", "-qam", "x");
  assert.deepEqual(names((await start({ names: ["feat-fee"] })).targets), []);
});

test("an archived change works, and its intents stay approvable", { skip }, async () => {
  const { start, sub, verify, approve } = await project({ archived: true });
  assert.deepEqual(names((await start({ names: ["feat-fee"] })).targets), ["fee"]);
  sub(FEE, [DOC, NEW]);
  const v = await verify();
  assert.equal(v.ok, true, v.error);
  assert.deepEqual(v.approvals.map((a) => a.command), ["/hitl:approve feat-fee intent"]);
  await approve("feat-fee");
});

test("named symbols: no finding needed, untagged allowed, ambiguity and unknown names stop, kinds never mix", { skip }, async () => {
  const { root, start, sub, verify } = await project();
  let r = await start({ names: ["helper", "Speed"] });
  assert.deepEqual(names(r.targets), ["Speed", "helper"]);
  assert.equal(r.targets.find((t) => t.name === "helper").locked, false);
  sub(FEE, ["def helper(a, b, c):\n", 'def helper(a, b, c):\n    """Add three numbers."""\n']);
  let v = await verify();
  assert.equal(v.ok, true, v.error);
  assert.deepEqual([names(v.rewritten), names(v.unchanged), v.approvals], [["helper"], ["Speed"], []]);
  git(root, "commit", "-qam", "y");

  put(root, "app/other.py", "class A:\n    def fee(self):\n        return 1\n"); git(root, "add", "-A"); git(root, "commit", "-qm", "z");
  r = await start({ names: ["fee"] });
  assert.equal(r.ok, false);
  assert.deepEqual(r.ambiguous, [{ name: "fee", candidates: ["app/fees.py#fee", "app/other.py#A.fee"] }]);
  assert.deepEqual(names((await start({ names: ["app/fees.py#fee"] })).targets), ["fee"]);
  assert.match((await start({ names: ["nope"] })).error, /no indexed symbol is named nope/);
  for (const x of [{ names: ["feat-fee", "helper"] }, { names: ["helper"], all: true }, { marked: true, all: true }, {}, { names: ["feat-fee", "feat-line"] }]) assert.equal((await start(x)).usage, true, JSON.stringify(x));
  assert.match((await start({ names: ["draft"] })).skipped[0].why, /REC-T2 is not done/);
  assert.match((await start({ names: ["UserService.createUser"], dryRun: true })).skipped[0]?.why ?? "", /QT-T1 is not done/);
});

test("a named locked symbol of a change with another pending intent: the approve command lists the symbol", { skip }, async () => {
  const { root, start, sub, verify } = await project();
  sub(FEE, ["How fast an order travels.", "The speed of an order."]); git(root, "commit", "-qam", "drifted");
  await start({ names: ["fee"] });
  sub(FEE, [DOC, NEW]);
  const v = await verify();
  assert.deepEqual(v.approvals.map((a) => a.command), ["/hitl:approve feat-fee intent fee"], v.error);
});

test("a locked symbol whose signature or body already drifted is skipped before any rewrite", { skip }, async () => {
  const { root, start, sub } = await project();
  sub(FEE, ["total = weight * 2  #", "total = weight * 3  #"]); git(root, "commit", "-qam", "drifted");
  const r = await start({ names: ["fee"] });
  assert.equal(r.state, "none"); assert.match(r.skipped[0].why, /could not be approved: owning task FEE-T1 is green/);
});

test("a changed step comment reverts the run", { skip }, async () => {
  const { root, start, sub, verify } = await project();
  await start({ names: ["fee"] });
  sub(FEE, [DOC, NEW], ["# 1. total = weight * 2", "# 1. price by weight"]);
  assert.match((await verify()).error, /tidy reverted: .*a comment in fee changed: `1\. price by weight`/);
  assert.equal(get(root, FEE), FEES);
});

test("the default mode is clean-tags: no agent, no approval; open tasks, tests and row-less symbols keep their tags", { skip }, async () => {
  const { root, start, reopen, revert } = await project({ archived: true });
  let r = await start({ names: ["feat-fee"], modes: [] });
  assert.deepEqual([r.ok, r.state, r.approvals], [true, "done", []], r.error);
  assert.deepEqual(names(r.rewritten), ["Speed", "fee", "manual_fee"], "every symbol with a removable tag, finding or not");
  assert.deepEqual(r.rewritten.map((x) => x.proseChanged), [false, false, false]);
  const text = get(root, FEE);
  assert.doesNotMatch(text, /@task|@impl|@status|@prio/); assert.match(text, /@concurrency none/); assert.ok(text.includes(DOC) && text.includes("# 1. total = weight * 2"));
  assert.match((await reopen()).error, /no docstring was rewritten/);
  assert.equal((await start({ names: ["feat-fee"], modes: [], dryRun: true })).state, "clean", "nothing left");
  assert.equal((await revert()).ok, true); assert.equal(get(root, FEE), FEES);
  // stripped and committed, the symbols still belong to the change through the lock and the task rows
  await start({ names: ["feat-fee"], modes: ["clean-tags"] }); git(root, "commit", "-qam", "clean");
  assert.deepEqual(names((await start({ names: ["feat-fee"] })).targets), ["fee"]);
  const all = await start({ all: true, dryRun: true });
  assert.deepEqual([all.label, all.queue], ["feat-line", [{ change: "feat-fee", symbols: 1 }]], "archived changes come after the active ones");
  await revert();
  // named symbols
  r = await start({ names: ["line", "draft"], modes: [] });
  assert.deepEqual([names(r.rewritten), r.skipped.map((s) => s.why)], [["line"], ["@task REC-T2 (green): only tags of done tasks go"]], JSON.stringify(r));
  assert.match(get(root, LINE), /@task REC-T2/);
  r = await start({ names: ["helper"], modes: [] });
  assert.deepEqual([r.state, r.skipped[0].why], ["none", "no hitl bookkeeping tag"]);
});

test("--all with the default mode goes change by change and asks for no approval", { skip }, async () => {
  const { root, start } = await project();
  let r = await start({ all: true, modes: [] });
  assert.deepEqual([r.state, r.label, r.rewritten.length, r.all.queue], ["done", "feat-fee", 3, [{ change: "feat-line", symbols: 1 }]]);
  git(root, "commit", "-qam", "a");
  r = await start({ all: true, modes: [] });
  assert.deepEqual([r.state, r.label, names(r.rewritten)], ["done", "feat-line", ["line"]]);
  git(root, "commit", "-qam", "b");
  assert.equal((await start({ all: true, modes: [] })).state, "none", "only REC-T2, which is open");
});

const ARGD = FEES.replace("The weight is in grams, the coupon may be None.\n", "Free with a coupon.\n\n    Args:\n        weight: grams,\n            packed.\n        speed: ignored.\n        coupon: None without one.\n\n    Returns:\n        Cents.\n");
test("--non-args: the CLI removes the Args block, prose byte for byte; needs approval; combined with clean-tags and concise", { skip }, async () => {
  const { root, start, sub, verify, revert } = await project({ files: { [FEE]: ARGD } });
  let r = await start({ names: ["feat-fee"], modes: ["non-args"] });
  assert.equal(r.state, "done", r.error);
  assert.deepEqual(names(r.rewritten), ["fee"]);
  assert.equal(get(root, FEE), ARGD.replace(/\n    Args:\n[^]*?without one\.\n/, ""));
  assert.deepEqual([r.approvals[0].command, r.rewritten[0].left], ["/hitl:approve feat-fee intent", ["INTENT_ARGS: 3 parameters, no Args: block"]]);
  await revert(); assert.equal(get(root, FEE), ARGD);
  r = await start({ names: ["fee"], modes: ["non-args", "clean-tags"] });
  assert.deepEqual(r.rewritten[0].tags, ["task", "impl", "status", "prio"]); assert.doesNotMatch(get(root, FEE).split("def manual_fee")[0].split("def fee")[1], /Args:|@task/);
  await revert();
  r = await start({ names: ["fee"], modes: ["non-args", "concise"] });
  assert.equal(r.state, "ready"); assert.doesNotMatch(get(root, FEE), /Args:/);
  assert.equal(JSON.parse(get(root, ".hitl/index/.tidy/targets.json")).targets[0].hasArgumentBlock, false);
  assert.match((await start({ names: ["helper"] })).error, /unchecked edits/);
  sub(FEE, ["Price one delivery (FEE-T1).", "Price one delivery."]);
  r = await verify();
  assert.equal(r.ok, true, r.error);
  await revert(); assert.equal(get(root, FEE), ARGD);
  // a failed rewrite takes the removal back too
  await start({ names: ["fee"], modes: ["non-args", "concise"] }); sub(FEE, ["return total if", "return -total if"]);
  assert.equal((await verify()).ok, false); assert.equal(get(root, FEE), ARGD);
  assert.equal((await start({ names: ["fee"], modes: ["args", "non-args"] })).usage, true);
  assert.match((await start({ names: ["helper"], modes: ["non-args"] })).skipped[0].why, /no docstring/);
});

test("--args --concise --clean-tags in one run: tags go after the rewrite, a second round keeps the gate complete", { skip }, async () => {
  const { root, start, sub, verify, reopen, approve } = await project();
  await start({ names: ["feat-fee"], modes: [...LLM, "clean-tags"] });
  sub(FEE, [DOC, NEW]);
  let v = await verify();
  assert.equal(v.ok, true, v.error);
  assert.deepEqual([names(v.rewritten), v.rewritten.find((x) => x.name === "fee").tags], [["Speed", "fee", "manual_fee"], ["task", "impl", "status", "prio"]]);
  assert.match(v.skipped.find((s) => s.name === "manual_fee").why, /concise: human-owned/);
  assert.equal((await reopen()).ok, true); sub(FEE, ["Price one delivery.", "Price a delivery."]); v = await verify();
  assert.equal(v.ok, true, v.error); assert.deepEqual(v.rewritten.find((x) => x.name === "fee").tags, ["task", "impl", "status", "prio"]);
  await approve("feat-fee");
});

test("withoutArgs per language: removes only what it can parse, else says why", async () => {
  const root = makeProject(), config = await loadConfig(root);
  const go = async (path, text, name = "go") => { const [f] = await parseSources(root, [{ path, content: text }], config); return withoutArgs(text, f.symbols.find((s) => s.name.endsWith(name)), f.lang); };
  const ts = "/**\n * Say it.\n *\n * @param a - the text\n *   on two lines\n * @param b - times\n * @returns the text\n */\nexport function go(a: string, b: number) { return a; }\n";
  assert.equal((await go("a.ts", ts)).text, "/**\n * Say it.\n *\n * @returns the text\n */\nexport function go(a: string, b: number) { return a; }\n");
  assert.equal((await go("a.java", "class A {\n  /**\n   * Say it.\n   *\n   * @param a the text\n   */\n  int go(int a) { return a; }\n}\n")).text, "class A {\n  /**\n   * Say it.\n   */\n  int go(int a) { return a; }\n}\n");
  for (const [path, text, re] of [
    ["a.js", "/**\n * Say.\n * @param {string} a - x\n */\nexport function go(a) { return a; }\n", /carry types/], ["a.ts", "/** Say. @returns x\n * @param a - x */\nexport function go(a: string) { return a; }\n", /delimiters/],
    ["a.ts", "/**\n * @param a - x\n */\nexport function go(a: string) { return a; }\n", /whole description/], ["a.lua", "-- Say.\n---@param a string\nfunction go(a)\n  return a\nend\n", /carry the types/],
    ["a.go", "// go says.\nfunc go(a int) int {\n\treturn a\n}\n", /cannot be removed safely/]]) assert.match((await go(path, text)).skip ?? "", re, path);
  assert.equal((await go("a.ts", "/** Say. */\nexport function go(a: string) { return a; }\n")).idle, "it has no argument block");
  if (skip) return;
  const py = (d) => `def go(a):\n    """${d}\n    return a\n`;
  assert.equal((await go("a.py", py('Say.\n\n    Args:\n        a: x\n\n    """'))).text, py('Say.\n\n    """'));
  for (const [d, re] of [['Say.\n\n    Args:\n        a: x"""', /delimiters/], ['Args:\n        a: x\n    """', /delimiters/], ['\n    Args:\n        a: x\n    """', /whole description/]]) assert.match((await go("a.py", py(d))).skip ?? "", re, d);
});

test("uncommitted changes stop the run; --marked allows added markers only, per file", { skip }, async () => {
  const { root, start, sub } = await project();
  sub(FEE, ["@cache\n", "# hitl: tidy: keep it short\n@cache\n"]);
  assert.match((await start({ names: ["fee"] })).error, /commit or stash the changes in app\/fees\.py/);
  assert.match((await start({ names: ["feat-fee"] })).error, /commit or stash/);
  sub(LINE, ["def line(x):", "# hitl: tidy concise\ndef line(x):"], ["return x\n", "return x  \n"]);
  const r = await start({ marked: true });
  assert.deepEqual(names(r.targets), ["fee"]);
  assert.equal(r.targets[0].instruction, "keep it short");
  assert.match(r.skipped.find((s) => s.name === "line").why, /uncommitted changes besides markers/);
  // untracked file
  put(root, "app/new.py", "# hitl: tidy\ndef fresh():\n    return 1\n");
  assert.match((await start({ marked: true })).skipped.find((s) => s.name === "fresh").why, /uncommitted/);
});

test("--marked: rewritten markers go, skipped and unattached ones stay; adding a marker moves no hash", { skip }, async () => {
  const { root, config, start, sub, verify } = await project();
  sub(FEE, ["@cache\n", "# HITL: Tidy args concise: keep it short\n@cache\n"], ["def manual_fee", "# hitl: tidy\ndef manual_fee"], ["\n\ndef helper", "# hitl: tidy clean-tags\n\n\ndef helper"], ["class Speed:", "# hitl: tidy\nclass Speed:"]);
  const was = (await readIndex(root)).symbols;
  await updateIndex(root, null, { config });
  for (const [id, s] of Object.entries((await readIndex(root)).symbols)) for (const k of ["sigHash", "bodyHash", "intentHash"]) assert.equal(s[k], was[id][k], `${id} ${k}`);
  const r = await start({ marked: true });
  assert.deepEqual(names(r.targets), ["Speed", "fee"], JSON.stringify(r.skipped));
  assert.deepEqual(r.unattached.map((u) => [u.file, u.line > 0, /nothing stands directly below/.test(u.why)]), [[FEE, true, true]]);
  sub(FEE, [DOC, NEW]);
  const v = await verify();
  assert.equal(v.ok, true, v.error);
  assert.deepEqual(names(v.unchanged), ["Speed"]);
  const text = get(root, FEE);
  assert.doesNotMatch(text, /keep it short/);
  assert.equal(text.match(/^# hitl: tidy/gm).length, 3, "manual_fee, helper (unattached) and the unchanged Speed keep theirs");
});

test("a failed check puts files back with their uncommitted markers and keeps the discarded text", { skip }, async () => {
  const { root, start, sub, verify, revert, reopen } = await project();
  sub(FEE, ["@cache\n", "# hitl: tidy\n@cache\n"]);
  const marked = get(root, FEE);
  await start({ marked: true });
  sub(FEE, [DOC, NEW], ["return total if", "return 2 * total if"]);
  let v = await verify();
  assert.equal(v.ok, false); assert.match(v.error, /code changed: `return total if coupon is None else 0`/);
  assert.equal(get(root, FEE), marked);
  assert.match(get(root, v.saved[0]), /return 2 \* total/);
  assert.match((await verify()).error, /no tidy run/);
  // revert after the gate restores the marker that verify deleted
  await start({ marked: true }); sub(FEE, [DOC, NEW]); v = await verify();
  assert.equal(v.ok, true, v.error); assert.doesNotMatch(get(root, FEE), /hitl: tidy\n@cache/);
  assert.equal((await revert()).ok, true);
  assert.equal(get(root, FEE), marked);
  // a change request: the human's own edit after the gate survives a failed second round
  await start({ marked: true }); sub(FEE, [DOC, NEW]); await verify();
  sub(FEE, ["weight: grams.", "weight: grams, packed."]);
  assert.equal((await reopen()).ok, true);
  sub(FEE, ["def helper(a, b, c)", "def helper(a, b, d)"]);
  assert.equal((await verify()).ok, false);
  assert.match(get(root, FEE), /weight: grams, packed\./); assert.match(get(root, FEE), /def helper\(a, b, c\)/);
});

test("verify covers the whole working tree: another changed file fails the run and is left as it is", { skip }, async () => {
  const { root, start, sub, verify } = await project();
  put(root, "notes.txt", "mine\n");
  await start({ names: ["fee"] });
  sub(FEE, [DOC, NEW]);
  put(root, "app/extra.txt", "x\n");
  const v = await verify();
  assert.match(v.error, /files outside this run changed: app\/extra\.txt/);
  assert.equal(get(root, FEE), FEES); assert.equal(get(root, "app/extra.txt"), "x\n");
  // a file that was dirty before and did not change since is no problem
  fs.rmSync(join(root, "app/extra.txt"));
  await start({ names: ["fee"] }); sub(FEE, [DOC, NEW]);
  assert.equal((await verify()).ok, true);
});

test("start refuses while an earlier run left unchecked edits", { skip }, async () => {
  const { start, sub, revert } = await project();
  await start({ names: ["fee"] }); sub(FEE, [DOC, NEW]);
  assert.match((await start({ names: ["helper"] })).error, /left unchecked edits in app\/fees\.py/);
  await revert();
  assert.equal((await start({ names: ["helper"] })).state, "ready");
});

test("--all: change by change; state from code and lock; untagged counted; --skip", { skip }, async () => {
  const { root, start, sub, verify, approve } = await project();
  let r = await start({ all: true });
  assert.deepEqual([r.label, names(r.targets), r.queue], ["feat-fee", ["fee"], [{ change: "feat-line", symbols: 1 }]]);
  assert.ok(r.untagged >= 1);
  sub(FEE, [DOC, NEW]);
  let v = await verify();
  assert.equal(v.ok, true, v.error);
  // not approved yet: the next run goes on with the next change and says what waits
  r = await start({ all: true });
  assert.deepEqual([r.label, names(r.targets), r.waiting], ["feat-line", ["line"], ["fee"]]);
  assert.match(r.skipped[0].why, /REC-T2 is not done/);
  await approve("feat-fee"); git(root, "commit", "-qam", "tidied");
  r = await start({ all: true });
  assert.deepEqual([r.label, r.waiting], ["feat-line", []]);
  assert.ok(r.blocked.some((b) => b.change === "feat-fee"), "only the human-owned symbol is left there");
  assert.equal((await start({ all: true, skip: ["feat-line"] })).state, "none");
  // a leftover the human approved after a tidy is not offered again
  await start({ names: ["line"] }); sub(LINE, ["Print one line (FEE-T1).", "Print a line for FEE-T1."]); v = await verify();
  assert.deepEqual(v.rewritten[0].left, ["id FEE-T1 in prose"], v.error);
  await approve("feat-line"); git(root, "commit", "-qam", "left");
  r = await start({ all: true });
  assert.deepEqual([r.state, r.left], ["none", [{ change: "feat-line", names: ["line"] }]]);
  assert.deepEqual(names((await start({ names: ["feat-line"], dryRun: true })).targets), ["line"], "the change itself still offers it");
});

test("markers: their modes win, a bare one takes the command's, an instruction needs args or concise, unknown modes are reported", { skip }, async () => {
  const { root, start, sub } = await project();
  sub(FEE, ["@cache\n", "# hitl: tidy\n@cache\n"], ["class Speed:", "# hitl: tidy concise\nclass Speed:"], ["def helper", "# hitl: tidy tags\ndef helper"], ["def manual_fee", "# hitl: tidy: in English\ndef manual_fee"]);
  let r = await start({ marked: true, modes: [], dryRun: true });
  assert.deepEqual(r.targets.map((t) => [t.name, t.modes]).sort(), [["Speed", ["concise"]], ["fee", ["clean-tags"]]]);
  assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [["manual_fee", "its instruction needs args or concise"]]);
  assert.match(r.unattached[0].why, /unknown mode "tags"/);
  r = await start({ marked: true, modes: ["args"], dryRun: true });
  assert.deepEqual(r.targets.map((t) => [t.name, t.modes]).sort(), [["Speed", ["concise"]], ["fee", ["args"]]]);
  // without the agent: the tag-only marker is done and goes, the others stay
  sub(FEE, ["# hitl: tidy concise\n", ""]);
  r = await start({ marked: true, modes: [] });
  assert.equal(r.state, "done", r.error); assert.doesNotMatch(get(root, FEE), /hitl: tidy\n/); assert.match(get(root, FEE), /# hitl: tidy: in English\ndef manual_fee/); assert.match(get(root, FEE), /# hitl: tidy tags/);
});

test("markers per language: line comments directly above the symbol or its doc; strings, trailing and near-miss forms", async () => {
  const root = makeProject(), config = await loadConfig(root);
  const at = async (path, content) => {
    const [f] = await parseSources(root, [{ path, content }], config);
    return attachMarkers(content, f.lang, f.symbols).map((m) => m.id?.split("#")[1] ?? `!${m.why}`);
  };
  const ok = {
    "a.ts": ["// hitl: tidy\nexport function go(a: string) { return a; }\n", "// hitl: tidy\n/** Doc. */\nexport const go = (a: string) => a;\n", "/** Doc. */\n// hitl: tidy\nexport class go { x = 1; }\n"],
    "a.lua": ["-- hitl: tidy\nlocal function go(a)\n  return a\nend\n", "-- hitl: tidy\n--- Doc.\n---@param a string\nfunction go(a)\n  return a\nend\n"],
    "a.go": ["// go does.\n// hitl: tidy\nfunc go(a int) int {\n\treturn a\n}\n"],
    "a.rs": ["// hitl: tidy\n/// Doc.\n#[inline]\nfn go(a: i32) -> i32 { a }\n"],
    "a.java": ["class A {}\n// hitl: tidy\n@Deprecated\nclass go { }\n"],
    "a.kt": ["// hitl: tidy\nfun go(a: Int): Int { return a }\n"], "a.scala": ["// hitl: tidy\ndef go(a: Int): Int = { a }\n"], "a.groovy": ["// hitl: tidy\ndef go(a) { return a }\n"],
    "a.c": ["// hitl: tidy\nint go(int a) { return a; }\n"], "a.cpp": ["// hitl: tidy\nint go(int a) { return a; }\n"], "a.cs": ["// hitl: tidy\npublic class go { }\n"],
    "a.swift": ["// hitl: tidy\nfunc go(a: Int) -> Int { return a }\n"], "a.php": ["<?php\n# hitl: tidy\nfunction go($a) { return $a; }\n", "<?php\n// hitl: tidy\nfunction go($a) { return $a; }\n"],
    "a.rb": ["# hitl: tidy\ndef go(a)\n  a\nend\n"], "a.dart": ["// hitl: tidy\nint go(int a) { return a; }\n"], "a.sh": ["# hitl: tidy\ngo() {\n  echo hi\n}\n"],
    "a.sql": ["-- hitl: tidy\nCREATE VIEW go AS SELECT 1;\n"], "a.nim": ["# hitl: tidy\nproc go(a: int): int =\n  a\n"],
  };
  for (const [path, list] of Object.entries(ok)) for (const text of list) assert.deepEqual(await at(path, text), ["go"], `${path}: ${text}`);
  assert.deepEqual(await at("a.ex", "defmodule M do\n  # hitl: tidy\n  @doc \"\"\"\n  Doc.\n  \"\"\"\n  def go(a) do\n    a\n  end\nend\n"), ["M.go"]);
  // a marker inside a line-comment doc is no part of the intent
  const intent = async (path, content) => (await parseSources(root, [{ path, content }], config))[0].symbols.find((s) => s.name === "go").intentHash;
  for (const [path, a, b] of [["a.go", "// go does.\n", "func go(a int) int {\n\treturn a\n}\n"], ["a.lua", "--- Doc.\n", "function go(a)\n  return a\nend\n"], ["a.c", "/* Doc. */\n", "int go(int a) { return a; }\n"]]) {
    const m = path === "a.lua" ? "-- hitl: tidy\n" : "// hitl: tidy\n";
    assert.equal(await intent(path, a + m + b), await intent(path, a + b), path); assert.equal(await intent(path, m + a + b), await intent(path, a + b), path);
  }
  if (!skip) {
    assert.deepEqual(await at("a.py", "# hitl: tidy\n@cache\ndef go():\n    pass\n"), ["go"]);
    assert.match((await at("a.py", "@cache\n# hitl: tidy\ndef go():\n    pass\n"))[0], /above the decorators of go/);
    assert.match((await at("a.py", "# hitl: tidy\nx = 1\n"))[0], /starts no indexed function/);
    assert.deepEqual(await at("a.py", 'X = """\n# hitl: tidy\n"""\n\n\ndef go():\n    """\n    # hitl: tidy\n    """\n'), [], "strings and docstrings");
    assert.deepEqual(await at("a.py", "class A:\n    # hitl: tidy\n    def go(self):\n        pass\n"), ["A.go"]);
  }
  assert.deepEqual(findMarkers("x = 1  # hitl: tidy\n# hitl: tidying up\n# we use hitl: tidy here\n", "py"), []);
  assert.deepEqual(findMarkers("# hitl: tidy-docs\n# hitl: tidy tags\n# hitl: tidy args non-args\n", "py").map((m) => !!m.bad), [true, true, true]);
  assert.deepEqual(findMarkers("#hitl:tidy: two lines\n# HITL: TIDY Args, clean-tags : explain: None\n", "py"), [{ line: 1, modes: [], instruction: "two lines" }, { line: 2, modes: ["args", "clean-tags"], instruction: "explain: None" }]);
  assert.equal(withoutMarkers("a\r\n# hitl: tidy\r\nb\r\n", "py"), "a\r\nb\r\n");
});

/** Problems of an edit of `path`: `fee`/`go` is the target. */
async function problems(path, before, after, modes = LLM, target = null) {
  const root = makeProject(), config = await loadConfig(root);
  const [x] = await parseSources(root, [{ path, content: before }], config), [y] = await parseSources(root, [{ path, content: after }], config);
  const id = target ? `${path}#${target}` : x.symbols.find((s) => ["fee", "go"].includes(s.name)).id;
  return docOnlyProblems({ lang: x.lang, targets: { [id]: { modes } }, before: { text: before, symbols: x.symbols, parseError: x.parseError }, after: { text: after, symbols: y.symbols, parseError: y.parseError } }).map((p) => p.what).join(" | ");
}

test("docOnlyProblems (Python): what may change and what may not", { skip }, async () => {
  const p = (a, b, modes, target) => { assert.ok(FEES.includes(a), a); return problems(FEE, FEES, FEES.replace(a, () => b), modes, target); };
  for (const [a, b, m] of [[DOC, NEW], [DOC, NEW, ["args"]], [DOC, "Price one delivery.", ["concise"]]]) assert.equal(await p(a, b, m), "", b);
  assert.equal(await p("def helper(a, b, c):\n", 'def helper(a, b, c):\n    """Add. A "#" is fine."""\n', LLM, "helper"), "", "a missing docstring is added");
  for (const [a, b, re, m] of [
    ["# 1. total = weight * 2", "# 1. price by weight", /a comment in fee changed/],
    ["    # 1. total = weight * 2\n", "", /a comment in fee changed/],
    [DOC, NEW, /argument block of fee changed/, ["concise"]],
    [DOC, NEW, /not to be rewritten in this run/, ["clean-tags", "non-args"]],
    ["@impl agent @status done @prio 2", "@impl agent @status done", /hitl tag line/],
    ["@impl agent @status done @prio 2", "@prio 2 @impl agent @status done", /hitl tag line/],
    ["def fee(weight,", "def fee(grams,", /code changed/],
    ["@cache\n", "", /code changed: `@cache`/],
    ["return total if", "return -total if", /code changed/],
    ['"standard"', '"Standard"', /code changed/],
    ['"""Three to five days."""', '"""Up to a week."""', /code changed: `"""Three/],
    ["@concurrency none", "@concurrency io", /hitl tag line of fee changed/],
    ["    @concurrency none\n", "", /hitl tag line of fee changed/],
    ["Set by hand (FEE-T1).", "Set by hand.", /docstring of manual_fee changed, which is not to be rewritten/],
    ["  # grams", "", /a comment in fee changed/],
    ["    return total if", "    # new\n    return total if", /a comment in fee changed: `new`/],
    ["    total = weight", "    # 2. more\n    total = weight", /a comment in fee changed/],
    ['    @concurrency none\n    """\n', "    @concurrency none\n", /no longer parses|code changed/],
    ['None.\n\n    @task FEE-T1 @impl agent @status done @prio 2\n    @concurrency none\n    """\n    # 1.', 'None.\n\n    @task FEE-T1 @impl agent @status done @prio 2\n    @concurrency none\n    # 1.', /no longer parses|code changed/],
    ["def helper(a, b, c):\n", "# x\ndef helper(a, b, c):\n", /comment in the file's top level changed/],
    ["def helper(a, b, c):\n", "# hitl: tidy\ndef helper(a, b, c):\n", /marker was added/],
  ]) assert.match(await p(a, b, m), re, b);
  // the closing quotes move below code: the code becomes docstring text
  const swallow = FEES.replace('@concurrency none\n    """\n    # 1. total = weight * 2\n    total = weight * 2  # grams\n', '@concurrency none\n    # 1. total = weight * 2\n    total = weight * 2  # grams\n    """\n');
  assert.notEqual(swallow, FEES); assert.match(await problems(FEE, FEES, swallow), /code changed/);
  // `#` and line breaks inside string literals are code
  const s = 'def go():\n    """Doc."""\n    a = """x\n    # y\n\n    z"""\n    return a + "#1"\n';
  assert.equal(await problems("a.py", s, s.replace("Doc.", "Other.")), "");
  for (const [a, b] of [["# y", "# w"], ["# y\n\n", "# y\n"], ["#1", "#2"]]) assert.match(await problems("a.py", s, s.replace(a, b)), /code changed/, b);
  // a target's marker may go, another's may not
  const m = FEES.replace("@cache\n", "# hitl: tidy\n@cache\n").replace("def helper", "# hitl: tidy\ndef helper");
  assert.equal(await problems(FEE, m, m.replace("# hitl: tidy\n@cache", "@cache")), "");
  assert.match(await problems(FEE, m, m.replace("# hitl: tidy\ndef helper", "def helper")), /marker of helper was removed/);
  // concise beside an existing block: the block stays byte for byte
  const id = 'def go(a, b, c):\n    """Say (FEE-T1).\n\n    Args:\n        a: x.\n        b: y.\n    """\n    return a\n';
  assert.equal(await problems("a.py", id, id.replace(" (FEE-T1)", ""), ["concise"]), "");
  for (const [a, b] of [["a: x.", "a: X."], ["        b: y.\n", ""], ["b: y.\n", "b: y.\n        c: z.\n"]]) { assert.match(await problems("a.py", id, id.replace(a, b), ["concise"]), /argument block of go changed/); assert.equal(await problems("a.py", id, id.replace(a, b), ["args"]), ""); }
  const c = 'class go:\n    """Doc."""\n    # 1. A = 1\n    # the first letter\n    A = 1\n';
  assert.match(await problems("a.py", c, c.replace("    # 1. A = 1\n", "")), /a comment in go changed/);
  assert.equal(await problems("a.py", c.replace(/\n/g, "\r\n"), c.replace("Doc.", "Other.")), "", "line endings are not code");
});

test("docOnlyProblems (TypeScript, Lua, Go): docs made of comments", async () => {
  const ts = '/**\n * Doc.\n * @param a - first\n * @task QT-T1 @impl agent\n */\nexport function go(a: string) {\n  // 1. x = a\n  // @ts-ignore\n  return `${a} // no\n * comment`;\n}\n/** Other. */\nexport function next() { return "/* 1 */"; }\n';
  const lua = '--- Doc.\n---@param a string\n---@return string\nfunction go(a)\n  -- 1. x = a\n  return a .. "-- 1"\nend\n';
  const go = "// go does.\n//go:noinline\nfunc go(a int) int {\n\treturn a\n}\n";
  const run = (path, t, a, b, modes) => { assert.ok(t.includes(a), a); return problems(path, t, t.replace(a, () => b), modes); };
  for (const [f, t, a, b] of [["a.ts", ts, "Doc.", "Say it."], ["a.ts", ts, "- first", "- the text"], ["a.lua", lua, "a string", "a string # the text"], ["a.lua", lua, "Doc.", "Say it.\n--- In two lines."], ["a.go", go, "go does.", "go returns a."]])
    assert.equal(await run(f, t, a, b), "", `${f} ${b}`);
  for (const [f, t, a, b, re, m] of [
    ["a.ts", ts, "a: string", "b: string", /code changed/], ["a.ts", ts, "// no", "// yes", /code changed/], ["a.ts", ts, "/* 1 */", "/* 2 */", /code changed/], ["a.ts", ts, "  // @ts-ignore\n", "", /a comment in go changed/],
    ["a.ts", ts, " */\nexport function go", "\nexport function go", /code changed|gone/], ["a.ts", ts, "Other.", "Another.", /not to be rewritten/], ["a.ts", ts, "@impl agent", "@impl manual", /hitl tag/], ["a.ts", ts, "1. x = a", "1. take", /a comment in go changed/], ["a.ts", ts, "- first", "- the text", /argument block/, ["concise"]], ["a.lua", lua, "a string", "a string # the text", /type annotation/, ["concise"]],
    ["a.lua", lua, "@param a string", "@param a number", /type annotation/], ["a.lua", lua, "--- Doc.", "Doc.", /code changed/], ["a.lua", lua, '"-- 1"', '"-- 2"', /code changed/], ["a.lua", lua, "return a", "return b", /code changed/],
    ["a.go", go, "//go:noinline\n", "", /directive/],
  ]) assert.match(await run(f, t, a, b, m), re, `${f} ${b}`);
});

const hook = (file, root, tool, input, agent = "hitl:tidier") => {
  const r = spawnSync("node", [file], { input: JSON.stringify({ tool_name: tool, tool_input: input, cwd: root, session_id: "s", ...(agent ? { agent_type: agent, agent_id: "a1" } : {}) }), encoding: "utf8", cwd: root });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason ?? "" : "";
};

test("PreToolUse guard: the tidier may Edit only docs of this run's targets, and it fails closed", { skip }, async () => {
  const { root, start, sub, verify } = await project();
  const edit = (a, b, x = {}, agent) => hook(PRE, root, "Edit", { file_path: join(root, x.file ?? FEE), old_string: a, new_string: b, ...(x.all ? { replace_all: true } : {}) }, agent);
  assert.match(edit(DOC, NEW), /no tidy run is open/);
  await start({ names: ["fee"] });
  assert.equal(edit(DOC, NEW), "");
  assert.equal(edit(DOC, NEW, {}, "tidier"), "", "the bare agent name is the same role");
  assert.match(edit("# 1. total = weight * 2", "# 1. price by weight"), /a comment in fee changed/);
  assert.match(edit("    @concurrency none\n", ""), /hitl tag line of fee/);
  assert.match(edit("def fee(weight, speed, coupon):", "def fee(grams, speed, coupon):"), /Not a tidy edit: code changed: `def fee\(weight, speed, coupon\):`/);
  assert.match(edit("weight", "grams", { all: true }), /code changed/);
  assert.match(edit("(FEE-T1)", "", { all: true }), /docstring of manual_fee changed, which is not to be rewritten/);
  assert.match(edit("Three to five days.", "Soon."), /code changed/);
  assert.match(edit('none\n    """\n', "none\n"), /no longer parses|code changed/);
  assert.match(edit("not in the file", "x"), /old_string must match/);
  assert.match(edit("Print one line", "Print", { file: LINE }), /holds no target of this tidy run/);
  assert.match(edit("x", "y", { file: ".hitl/hitl.config.json" }), /holds no target/);
  assert.match(edit("x", "y", { file: "app/none.py" }), /holds no target/);
  for (const [tool, input] of [["Write", { file_path: join(root, FEE), content: FEES }], ["MultiEdit", { file_path: join(root, FEE), edits: [] }], ["Bash", { command: "ls" }], ["NotebookEdit", { notebook_path: join(root, FEE) }]])
    assert.match(hook(PRE, root, tool, input), /only Read, Grep, Glob and Edit/, tool);
  assert.equal(hook(PRE, root, "Read", { file_path: join(root, FEE) }), "");
  assert.match(hook(PRE, "/", "Edit", { file_path: "/nowhere/a.py", old_string: "a", new_string: "b" }), /hitl project/);
  assert.match(hook(PRE, root, "Edit", {}), /Not a tidy edit|tidier edits only/);
  // other agents, the main session: untouched by the guard
  for (const agent of [null, "general-purpose"]) assert.equal(edit("return a + b + c", "return a", {}, agent), "");
  // concise only: no change to the argument block
  const run = JSON.parse(fs.readFileSync(runFile(root), "utf8"));
  fs.writeFileSync(runFile(root), JSON.stringify({ ...run, targets: { [`${FEE}#fee`]: { modes: ["concise"] } } }));
  assert.match(edit(DOC, NEW), /argument block of fee changed/); assert.equal(edit(DOC, "Price one delivery."), "");
  // a broken run file, and a crash inside the hook, are refusals
  fs.writeFileSync(runFile(root), "{");
  assert.match(edit(DOC, NEW), /no tidy run is open/);
  fs.writeFileSync(runFile(root), JSON.stringify(run));
  fs.writeFileSync(join(root, ".hitl/hitl.config.json"), '{"schema":"hitl.config/9"}');
  assert.match(edit(DOC, NEW), /the check failed: .*newer.*so it is refused/);
});

test("the post-edit formatter does not touch code of a file the tidier edits", { skip }, async () => {
  const { root, start, sub } = await project();
  fs.writeFileSync(join(root, ".hitl/hitl.config.json"), JSON.stringify({ schema: "hitl.config/1", commands: { format: { "**/*.py": "sed -i 's/a + b + c/(a + b + c)/' {file}" } } }));
  git(root, "commit", "-qam", "fmt");
  await start({ names: ["fee"] }); sub(FEE, [DOC, NEW]);
  const text = get(root, FEE);
  hook(POST, root, "Edit", { file_path: join(root, FEE) });
  assert.equal(get(root, FEE), text);
  hook(POST, root, "Edit", { file_path: join(root, FEE) }, null);
  assert.match(get(root, FEE), /\(a \+ b \+ c\)/, "the main session's edits are formatted as before");
});

test("CLI: usage, gate text, JSON; precommit warns about staged markers and never blocks", { skip }, async () => {
  const { root, sub } = await project();
  assert.equal(cli(root, "tidy").code, 2); assert.equal(cli(root, "tidy", "start").code, 2);
  assert.equal(cli(root, "tidy", "start", "--marked", "--all").code, 2); assert.equal(cli(root, "tidy", "start", "fee", "--what").code, 2); assert.equal(cli(root, "tidy", "start", "fee", "--tags").code, 2); assert.equal(cli(root, "tidy", "start", "fee", "--args", "--non-args").code, 2); assert.equal(cli(root, "tidy", "verify", "fee").code, 2);
  let r = cli(root, "tidy", "start", "--marked");
  assert.deepEqual([r.code, /no `hitl: tidy` marker/.test(r.out)], [0, true]);
  sub(FEE, ["@cache\n", "# hitl: tidy args concise: one line\n@cache\n"]);
  git(root, "add", "-A");
  r = cli(root, "precommit");
  assert.equal(r.code, 0, r.out); assert.match(r.out, /TIDY_MARKER .*app\/fees\.py:13 still has/);
  r = cli(root, "tidy", "start", "--marked");
  assert.match(r.out, /^Ready: marked symbols · 1 symbol\(s\)\n- fee .*instruction: one line\n/); assert.match(r.out, /Targets file: \.hitl\/index\/\.tidy\/targets\.json/);
  const t = JSON.parse(get(root, ".hitl/index/.tidy/targets.json")).targets[0];
  assert.deepEqual([t.name, t.instruction, t.modes, t.args[0].kind, t.hasArgumentBlock], ["fee", "one line", LLM, "no-block", false]);
  sub(FEE, [DOC, NEW]);
  r = cli(root, "tidy", "verify");
  assert.equal(r.code, 0, r.out); assert.match(r.out, /### fee — app\/fees\.py:\d+ \(args, concise\)\n```diff\n/); assert.match(r.out, /- \/hitl:approve feat-fee intent\n?$/); assert.match(r.out, /1 step comment\(s\)/);
  git(root, "add", "-A"); assert.doesNotMatch(cli(root, "precommit").out, /TIDY_MARKER/);
  assert.equal(JSON.parse(cli(root, "tidy", "revert", "--json").out).ok, true);
  assert.match(get(root, FEE), /# hitl: tidy args concise: one line/);
  r = cli(root, "tidy", "start", "Speed"); assert.equal(r.code, 1, "the file still has an uncommitted marker"); git(root, "commit", "-qam", "m");
  r = cli(root, "tidy", "start", "Speed"); assert.equal(r.code, 0, r.out); assert.match(r.out, /- Speed \(app\/fees\.py:\d+\): -@task -@impl -@status -@prio\n[^]*nothing to re-approve/);
});

test("candidates: exact id, full and last-segment names; tests only when no code matches", async () => {
  const S = Object.fromEntries([["a.ts#A.save", "method"], ["a.ts#save", "function"], ["t.ts#save", "test"], ["t.ts#only", "test"]].map(([id, kind]) => [id, { id, kind, name: id.split("#")[1] }]));
  assert.deepEqual(candidates({ symbols: S }, "save"), ["a.ts#A.save", "a.ts#save"]);
  assert.deepEqual(candidates({ symbols: S }, "A.save"), ["a.ts#A.save"]); assert.deepEqual(candidates({ symbols: S }, "a.ts#save"), ["a.ts#save"]);
  assert.deepEqual(candidates({ symbols: S }, "only"), ["t.ts#only"]); assert.deepEqual(candidates({ symbols: S }, "x.ts#save"), []);
});
