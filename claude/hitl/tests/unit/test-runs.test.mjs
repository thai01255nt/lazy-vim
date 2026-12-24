// 0.32: `hitl-index test` over several tasks runs one test command, and the prompts ask for no run twice on the same code.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HITL = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(HITL, p), "utf8");
let dir;
// without it the project's own `node --test` would think it is a child of this one and write no report
const { NODE_TEST_CONTEXT: _, ...env } = process.env;
const cli = (...a) => { const r = spawnSync("node", [join(HITL, "scripts/hitl-index.mjs"), ...a], { cwd: dir, encoding: "utf8", env }); return { code: r.status, out: r.stdout, err: r.stderr }; };
const runs = () => (existsSync(join(dir, "runs.log")) ? readFileSync(join(dir, "runs.log"), "utf8").trim().split("\n") : []);
const reset = () => rmSync(join(dir, "runs.log"), { force: true });

before(() => {
  dir = mkdtempSync(join(tmpdir(), "hitl-runs-"));
  cpSync(join(HITL, "evals/fixtures/churn-app"), dir, { recursive: true });
  cpSync(join(HITL, "evals/fixtures/churn-impl"), dir, { recursive: true });
  const settle = join(dir, "src/settle.ts"); // FEE-T1 implemented, FEE-T2 still stubs
  writeFileSync(settle, readFileSync(settle, "utf8").replace("  // TODO(impl): 1. add the fee", "  // 1. add the fee").replace('  throw new Error("TODO(impl): settle");', "  return amount + 1;"));
  assert.equal(cli("init", "--json").code, 0);
  const cfg = JSON.parse(readFileSync(join(dir, ".hitl/hitl.config.json"), "utf8"));
  assert.equal(cli("init", "--set", `commands.test.ts=echo {files} >> runs.log; ${cfg.commands.test.ts}`).code, 0);
  assert.equal(cli("index", "--all").code, 0);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("two tasks: one command, each file once, a result per task", () => {
  for (const args of [["FEE-T1,FEE-T2"], ["FEE-T1,", "FEE-T2"], ["FEE-T1", "FEE-T2"], ["FEE-T1", "--task", "FEE-T2"], ["FEE-T1,FEE-T1,FEE-T2"]]) {
    reset();
    const r = cli("test", "--task", ...args, "--json");
    assert.equal(r.code, 0, r.err);
    const d = JSON.parse(r.out);
    assert.equal(runs().length, 1, `${args}: one command`);
    const files = runs()[0].replaceAll("'", "").split(/\s+/);
    assert.equal(new Set(files).size, files.length);
    assert.deepEqual(Object.keys(d.perTask), ["FEE-T1", "FEE-T2"]);
    assert.ok(d.perTask["FEE-T1"].pass >= 1 && d.perTask["FEE-T1"].fail === 0, "FEE-T1 passes");
    assert.ok(d.perTask["FEE-T2"].fail >= 2, "the stubs of FEE-T2 fail under FEE-T2");
    assert.equal(d.perTask["FEE-T2"].notRun, 0);
    assert.ok(Object.keys(d.perTask["FEE-T2"].perSymbol).some((id) => id.endsWith("#buildReceipt")));
    assert.ok(!Object.keys(d.perTask["FEE-T1"].perSymbol).some((id) => id.endsWith("#buildReceipt")));
  }
});

test("each task gets the result it gets alone", () => {
  const both = JSON.parse(cli("test", "--task", "FEE-T1,FEE-T2", "--json").out);
  for (const T of ["FEE-T1", "FEE-T2"]) {
    const one = JSON.parse(cli("test", "--task", T, "--json").out);
    assert.equal(one.perTask, undefined, "one task: the output shape is unchanged");
    assert.deepEqual(both.perTask[T].perSymbol, one.perSymbol);
    assert.equal(both.perTask[T].pass, one.runs.filter((r) => r.outcome === "pass").length);
  }
});

test("an unknown id among several is an error and runs nothing; no id is a usage error", () => {
  reset();
  const r = cli("test", "--task", "FEE-T1,FEE-T99", "--json");
  assert.equal(r.code, 1);
  assert.match(JSON.parse(r.out).error, /FEE-T99 not found/);
  assert.equal(runs().length, 0);
  assert.equal(cli("test", "--task", ",").code, 2);
  assert.equal(cli("test", "--task").code, 2);
});

test("text output lists the tasks", () => assert.match(cli("test", "--task", "FEE-T1,FEE-T2").out, /\| task \| pass \|[\s\S]*\| FEE-T2 \|/));

test("prompts: own tests after one function, the whole task once at the end, no loop over tasks", () => {
  const impl = read("skills/implement/SKILL.md"), agent = read("agents/implementer.md");
  assert.match(impl, /--symbol <ref> --json` while other agent symbols/);
  assert.match(impl, /never a loop over tasks/);
  assert.doesNotMatch(agent, /test --task/);
  assert.match(read("scripts/hooks/stop.mjs"), /tasks\.join\(","\)/);
});
