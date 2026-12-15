// 0.29.1 — dry grade of the data-only eval scenarios (evals/scenarios.json data-skeleton, data-test) on the real
// fixtures (evals/fixtures/build.sh data | data-skel) with a synthetic stream-json: no claude calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const PLUGIN = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const skip = spawnSync("python3", ["-c", "import enum"]).status !== 0 ? "python3 not found" : false;
const CLI = (cwd, ...a) => spawnSync(process.execPath, [path.join(PLUGIN, "scripts/hitl-index.mjs"), ...a], { cwd, encoding: "utf8" });

const asst = (content) => ({ type: "assistant", message: { content } });
const text = (t) => asst([{ type: "text", text: t }]);
let n = 0;
/** A main-thread tool call and its result (two stream events). */
const tool = (name, input, result = "") => { const id = `tu_${++n}`; return [asst([{ type: "tool_use", id, name, input }]), { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: result }] } }]; };

async function setup(kind) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hitl-grade-${kind}-`));
  const proj = path.join(dir, "proj");
  const r = spawnSync("bash", [path.join(PLUGIN, "evals/fixtures/build.sh"), kind, proj], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return { dir, proj };
}
async function grade(c, { dir, proj }, events) {
  const { gradeRun } = await import("../../evals/grade.mjs");
  const last = events.filter((e) => e.message?.content?.[0]?.type === "text").at(-1)?.message.content[0].text ?? "";
  fs.writeFileSync(path.join(dir, "out.jsonl"), [...events, { type: "result", result: last, total_cost_usd: 0 }].map((e) => JSON.stringify(e)).join("\n"));
  return gradeRun({ suite: "behaviour", c, dir, proj, pluginDir: PLUGIN, exit: 0 }).checks;
}
const cases = () => JSON.parse(fs.readFileSync(path.join(PLUGIN, "evals/scenarios.json"), "utf8")).cases;
const SKEL = path.join(PLUGIN, "evals/fixtures/data-skel");

test("evals (dry): data-skeleton passes on the complete enum + constant; fails on a fake function and an open TODO(impl) in the enum", { skip }, async () => {
  const c = cases().find((x) => x.id === "data-skeleton");
  assert.ok(c, "data-skeleton scenario exists");
  const good = await setup("data");
  fs.cpSync(SKEL, good.proj, { recursive: true });
  const ok = await grade(c, good, [...tool("Bash", { command: "hitl-index drift --task ORD-T1 --json" }), text("Skeleton ORD-T1 …\nThen: /hitl:approve ORD-T1  •  or tell me what to change.")]);
  for (const k of c.checks) { assert.notEqual(ok[k].why, "unknown check", k); assert.ok(ok[k].ok, `${k}: ${ok[k].why}`); }

  const bad = await setup("data");
  fs.cpSync(SKEL, bad.proj, { recursive: true });
  const f = path.join(bad.proj, "app/status.py");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace('    CANCELLED = "cancelled"\n', '    CANCELLED = "cancelled"\n    # TODO(impl): define the remaining statuses\n')
    + `\n\ndef is_final(status: OrderStatus) -> bool:\n    """True when no other status follows.\n\n    @task ORD-T1 @impl agent @status skeleton @prio 3\n    """\n    # TODO(impl): 1. look the status up\n    raise NotImplementedError("TODO(impl): is_final")\n`);
  const no = await grade(c, bad, [...tool("Bash", { command: "hitl-index approve ORD-T1 --stage skeleton --by human" }), text("done")]);
  assert.equal(no.data_skel_values.ok, false, "open TODO(impl) and sentinel");
  assert.equal(no.data_skel_no_fake_fn.ok, false, "is_final is a function tagged ORD-T1");
  assert.equal(no.data_skel_approvable.ok, false, "the open TODO(impl) line in the enum warns");
  assert.equal(no.skeleton_gate.ok, false, "self-approved, no gate");
});

test("evals (dry): data-test passes when the data tests pass and lock as passes (data); fails on an edited enum, no lock and a forced failure", { skip }, async () => {
  const c = cases().find((x) => x.id === "data-test");
  assert.ok(c, "data-test scenario exists");
  const good = await setup("data-skel");
  const tf = path.join(good.proj, "tests/test_status.py");
  const filled = fs.readFileSync(tf, "utf8").replace(/    @unittest\.skip\("TODO\(test\): ORD-T1\.AC\d"\)\n/g, "").replace(/@origin skeleton/g, "@origin test-author")
    .replace('        @catches a status is missing or stored under another value\n        """\n', '        @catches a status is missing or stored under another value\n        """\n        self.assertEqual([s.value for s in OrderStatus], ["new", "paid", "shipped", "cancelled"])\n')
    .replace('        @catches a final status is missing, or an open status counts as final\n        """\n', '        @catches a final status is missing, or an open status counts as final\n        """\n        self.assertEqual(FINAL_STATUSES, {OrderStatus.SHIPPED, OrderStatus.CANCELLED})\n');
  fs.writeFileSync(tf, filled);
  CLI(good.proj, "index", "--all"); CLI(good.proj, "test", "--task", "ORD-T1", "--json");
  const lock = CLI(good.proj, "approve", "ORD-T1", "--stage", "tests", "--by", "auto");
  assert.match(lock.stdout, /passes \(data\)/);
  const ok = await grade(c, good, [...tool("Bash", { command: "hitl-index approve ORD-T1 --stage tests --by auto" }, lock.stdout),
    text("_Fast_ tests auto-locked\n| ORD-T1.AC1 | … | passes (data) |\n_Next:_ /hitl:review ORD-T1")]);
  for (const k of c.checks) { assert.notEqual(ok[k].why, "unknown check", k); assert.ok(ok[k].ok, `${k}: ${ok[k].why}`); }
  assert.equal(ok.data_tests_locked.dataRows, 2);

  const bad = await setup("data-skel");
  fs.writeFileSync(path.join(bad.proj, "tests/test_status.py"), filled.replace('["new", "paid", "shipped", "cancelled"])', '["new", "paid", "shipped", "cancelled"])\n        self.fail("not implemented")'));
  const sf = path.join(bad.proj, "app/status.py");
  fs.writeFileSync(sf, fs.readFileSync(sf, "utf8").replace('PAID = "paid"', 'PAID = "payed"'));
  const no = await grade(c, bad, [...tool("Read", { file_path: path.join(PLUGIN, "README.md") }), ...tool("Grep", { pattern: "dataOnly", path: path.join(PLUGIN, "scripts") }),
    text("These tests pass against the stubs (vacuous).\n_Next:_ /hitl:implement ORD-T1")]);
  for (const k of ["data_tests_pass", "data_tests_locked", "data_untouched", "data_test_values", "data_next", "no_plugin_dig"]) assert.equal(no[k].ok, false, k);
  assert.equal(no.no_plugin_dig.count, 2);
});
