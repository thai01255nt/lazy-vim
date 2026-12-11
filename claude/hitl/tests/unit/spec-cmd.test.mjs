// v3 spec layer — `hitl-index spec …` and `hitl-index change`: exact JSON shapes (design v3 §6) and exit codes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../scripts/hitl-index.mjs");
const FIX = path.resolve(HERE, "../fixtures/spec-app");
const cli = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 30000 });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
};
const project = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-scmd-")); fs.cpSync(FIX, root, { recursive: true }); return root; };
const keys = (o) => Object.keys(o).sort();

test("spec validate --json: hitl.spec-validate/1 shape, exit 0 clean / 1 on error, --strict", () => {
  const root = project();
  const r = cli(root, "spec", "validate", "--json");
  assert.equal(r.code, 0, r.err);
  const d = r.json();
  assert.deepEqual(keys(d), ["counts", "items", "ok", "schema", "summary", "tally", "targets"]);
  assert.equal(d.schema, "hitl.spec-validate/1");
  assert.deepEqual(d.targets.map((t) => [t.kind, t.id]), [["living", "accounts"], ["living", "GLOSSARY"], ["change", "feat-password-reset"]]);
  assert.deepEqual(keys(d.targets[2]), ["files", "id", "kind"]);
  assert.deepEqual(d.summary, [{ change: "feat-password-reset", capability: "accounts", key: "PWR", new: false, added: ["PWR-R1", "PWR-R2", "PWR-BR1", "PWR-UC1"],
    modified: ["LACC-R1"], removed: ["LACC-R2"], terms: { added: ["Reset link"], modified: [], removed: [] } }]);
  // an error: item shape, exit 1
  const f = path.join(root, ".hitl/changes/feat-password-reset/specs/accounts/spec.md");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/#### Scenario: PWR-R2\.S1[\s\S]*?(?=\n## MODIFIED)/, ""));
  const bad = cli(root, "spec", "validate", "feat-password-reset", "--json");
  assert.equal(bad.code, 1);
  const item = bad.json().items.find((i) => i.code === "REQ_NO_SCENARIO");
  assert.deepEqual(keys(item), ["code", "file", "level", "line", "message", "ref"]);
  assert.deepEqual([item.level, item.file, item.ref], ["error", ".hitl/changes/feat-password-reset/specs/accounts/spec.md", "PWR-R2"]);
  // --strict turns a warning into a failure
  const root2 = project();
  fs.writeFileSync(path.join(root2, ".hitl/changes/feat-password-reset/contracts/extra.md"), "x\n");
  assert.equal(cli(root2, "spec", "validate", "--json").code, 0);
  assert.equal(cli(root2, "spec", "validate", "--strict", "--json").code, 1);
  assert.equal(cli(root2, "spec", "validate", "feat-nope").code, 1);
});

// 0.26: `tally` gives the counts the `✅ recorded: <counts>` chat line of /hitl:plan and /hitl:design prints
test("spec validate: tally counts a change's requirements, scenarios, rules, flows, removed blocks, terms and decisions", () => {
  const root = project();
  const d = cli(root, "spec", "validate", "feat-password-reset", "--json").json();
  // PWR-R1 (2 scenarios), PWR-R2 (1), MODIFIED LACC-R1 (3); PWR-BR1; PWR-UC1; REMOVED LACC-R2; Reset link; PWR-D1, PWR-D2
  assert.deepEqual(d.tally, [{ change: "feat-password-reset", requirements: 3, scenarios: 6, rules: 1, flows: 1, removed: 1, terms: 1, decisions: 2 }]);
  assert.match(cli(root, "spec", "validate", "feat-password-reset").out,
    /^_Counts:_ feat-password-reset: 3 requirements, 6 scenarios, 1 rule, 1 flow, 1 removed, 1 term, 2 decisions$/m);
  // a superseded decision and a REMOVED term do not count; one scenario more is counted
  const f = path.join(root, ".hitl/changes/feat-password-reset/specs/accounts/spec.md");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/(#### Scenario: PWR-R2\.S1)/, "#### Scenario: PWR-R2.S2 Extra\n- WHEN a\n- THEN b\n\n$1"));
  const dm = path.join(root, ".hitl/changes/feat-password-reset/design.md");
  fs.writeFileSync(dm, fs.readFileSync(dm, "utf8").replace(/(\| PWR-D2 \|.*\| )accepted \|/, "$1superseded by PWR-D1 |"));
  const t = cli(root, "spec", "validate", "feat-password-reset", "--json").json().tally[0];
  assert.deepEqual([t.scenarios, t.decisions], [7, 1]);
});

test("spec list --json: hitl.spec-list/1", () => {
  const d = cli(project(), "spec", "list", "--json").json();
  assert.deepEqual(keys(d), ["capabilities", "pending", "schema"]);
  assert.equal(d.schema, "hitl.spec-list/1");
  const c = d.capabilities[0];
  assert.deepEqual(keys(c), ["activeChanges", "capability", "file", "flows", "purpose", "requirements", "retired", "rules"]);
  assert.deepEqual(c.requirements[2], { id: "TFA-R1", title: "Two-factor code", priority: "must", quality: "security", scenarios: 1 });
  assert.deepEqual([c.retired, c.activeChanges, d.pending], [["LACC-R3"], ["feat-password-reset"], []]);
});

test("spec show: effective view per change; living view without --change; exit 1 when absent", () => {
  const root = project();
  const s = cli(root, "spec", "show", "PWR-R1.S2", "--change", "feat-password-reset", "--json");
  assert.equal(s.code, 0, s.err);
  const d = s.json();
  assert.deepEqual(keys(d), ["blocks", "change", "scenario", "schema", "view"]);
  assert.deepEqual([d.schema, d.change, d.view, d.blocks.length], ["hitl.spec-show/1", "feat-password-reset", "change", 1]);
  for (const k of ["kind", "id", "title", "text", "origin"]) assert.ok(k in d.blocks[0], k);
  assert.deepEqual([d.blocks[0].id, d.blocks[0].origin], ["PWR-R1", "added"]);
  assert.equal(cli(root, "spec", "show", "PWR-R1").code, 1);
  const lv = cli(root, "spec", "show", "accounts", "--json").json();
  assert.deepEqual([lv.view, lv.change, lv.blocks.map((b) => b.id)], ["living", null, ["LACC-R1", "LACC-R2", "TFA-R1"]]);
  const all = cli(root, "spec", "show", "--change", "feat-password-reset", "--json").json();
  assert.ok(all.blocks.some((b) => b.origin === "modified" && b.id === "LACC-R1") && !all.blocks.some((b) => b.id === "LACC-R2"));
  assert.match(cli(root, "spec", "show", "TFA-R1").out, /### Requirement: TFA-R1 Two-factor code/);
});

test("spec next-id: plain id, JSON list with --count/--json, scenarios, usage errors", () => {
  const root = project();
  // 0.13: next-id takes the change id; numbers are per change key (PWR)
  assert.equal(cli(root, "spec", "next-id", "feat-password-reset").out.trim(), "PWR-R3");
  assert.deepEqual(JSON.parse(cli(root, "spec", "next-id", "feat-password-reset", "--count", "2").out), ["PWR-R3", "PWR-R4"]);
  assert.deepEqual(JSON.parse(cli(root, "spec", "next-id", "feat-password-reset", "--kind", "BR", "--json").out), ["PWR-BR2"]);
  assert.equal(cli(root, "spec", "next-id", "feat-password-reset", "--kind", "D").out.trim(), "PWR-D3");
  assert.equal(cli(root, "spec", "next-id", "--scenario", "LACC-R1").out.trim(), "LACC-R1.S4");
  assert.equal(cli(root, "spec", "next-id").code, 2);
  assert.equal(cli(root, "spec", "next-id", "feat-password-reset", "--kind", "X").code, 2);
  const capArg = cli(root, "spec", "next-id", "accounts");
  assert.equal(capArg.code, 2);
  assert.match(capArg.err, /next-id takes the change id/);
  assert.equal(cli(root, "spec", "next-id", "feat-nope").code, 1);
  assert.equal(cli(root, "spec", "bogus").code, 2);
  assert.equal(cli(root, "spec", "validate", "--nope").code, 2);
});

test("spec key: suggests a free change key; --check refuses a taken one (CHANGE_KEY_TAKEN)", () => {
  const root = project();
  assert.equal(cli(root, "spec", "key", "feat-password-reset").out.trim(), "PWR", "an existing key is kept");
  const k = cli(root, "spec", "key", "feat-receipt-lines", "--title", "Receipt lines", "--json").json();
  assert.match(k.key, /^[A-Z]{2,5}$/);
  assert.equal(k.existing, false);
  assert.ok(!["PWR", "TFA", "LACC", "QT"].includes(k.key));
  assert.equal(cli(root, "spec", "key", "feat-receipt-print-job", "--title", "Ignored").out.trim(), "FRPJ");
  const taken = cli(root, "spec", "key", "--check", "TFA");
  assert.equal(taken.code, 1);
  assert.match(taken.out, /CHANGE_KEY_TAKEN key TFA is taken by archived change feat-2fa/);
  assert.equal(cli(root, "spec", "key", "--check", "QT").code, 1, "the quick-task key is reserved");
  assert.equal(cli(root, "spec", "key", "--check", "LACC").code, 1, "legacy keys in living ids are taken");
  assert.equal(cli(root, "spec", "key", "--check", "PWR", "--change", "feat-password-reset").code, 0, "a change's own key is free for it");
  assert.equal(cli(root, "spec", "key", "--check", "RCPT").code, 0);
  assert.match(cli(root, "spec", "key", "--check", "rc1").out, /CHANGE_KEY_BAD/);
});

test("spec conflicts --json: hitl.spec-conflicts/1, exit 1 when any", () => {
  const root = project();
  const ok = cli(root, "spec", "conflicts", "--json");
  assert.deepEqual([ok.code, ok.json()], [0, { schema: "hitl.spec-conflicts/1", conflicts: [], warnings: [] }]);
  const dir = path.join(root, ".hitl/changes/feat-2fa-recovery");
  fs.mkdirSync(path.join(dir, "specs/accounts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "specs/accounts/spec.md"), "# Delta: Accounts\n> capability: accounts | change: feat-2fa-recovery\n\n## REMOVED Requirements\n### Requirement: LACC-R1 Sign in\nReason: x\n");
  const bad = cli(root, "spec", "conflicts", "--json");
  assert.equal(bad.code, 1);
  assert.deepEqual(bad.json().conflicts, [{ code: "CROSS_CHANGE_CONFLICT", ref: "LACC-R1", capability: "accounts", changes: ["feat-2fa-recovery", "feat-password-reset"] }]);
});

test("spec merge --dry-run / archive: hitl.spec-merge/1 shape, preconditions, exit codes", () => {
  const root = project();
  const dry = cli(root, "spec", "merge", "feat-password-reset", "--dry-run", "--json");
  assert.equal(dry.code, 0, dry.err + dry.out);
  const d = dry.json();
  assert.deepEqual(keys(d), ["archive", "capabilities", "change", "conflicts", "dryRun", "glossary", "ok", "preconditions", "schema"]);
  assert.deepEqual([d.schema, d.dryRun, d.ok, d.archive, d.preconditions], ["hitl.spec-merge/1", true, true, null, { validate: "ok", tasks: null }]);
  assert.deepEqual(d.capabilities, [{ capability: "accounts", file: ".hitl/specs/accounts/spec.md", created: false, deleted: false,
    added: ["PWR-R1", "PWR-R2", "PWR-BR1", "PWR-UC1"], modified: ["LACC-R1"], removed: ["LACC-R2"], alreadyApplied: [], renumbered: {} }]);
  assert.deepEqual(d.glossary, { added: ["Reset link"], modified: [], removed: [] });
  assert.doesNotMatch(fs.readFileSync(path.join(root, ".hitl/specs/accounts/spec.md"), "utf8"), /PWR-R1/);

  const blocked = cli(root, "spec", "archive", "feat-password-reset", "--json");
  assert.equal(blocked.code, 1);
  const b = blocked.json();
  assert.equal(b.ok, false);
  assert.deepEqual(b.preconditions.tasks, { total: 2, done: 1, notDone: ["PWR-T2"] });
  assert.deepEqual(keys(b.archive), ["from", "moved", "to"]);
  assert.match(b.archive.to, /^\.hitl\/archive\/\d{4}-\d{2}-\d{2}-feat-password-reset$/);
  assert.equal(b.archive.moved, false);
  assert.ok(fs.existsSync(path.join(root, ".hitl/changes/feat-password-reset")));

  const done = cli(root, "spec", "archive", "feat-password-reset", "--force", "--json");
  assert.equal(done.code, 0, done.out);
  const a = done.json();
  assert.equal(a.archive.moved, true);
  assert.ok(fs.existsSync(path.join(root, a.archive.to, "tasks.md")));
  assert.match(fs.readFileSync(path.join(root, ".hitl/specs/accounts/spec.md"), "utf8"), /### Requirement: PWR-R1 Reset password by email/);
  assert.equal(cli(root, "spec", "archive", "feat-password-reset").code, 1);
  assert.equal(cli(root, "spec", "merge").code, 2);
});

test("change --json: hitl.change/1 shape; unknown id exit 1; not initialized exit 3", () => {
  const root = project();
  const d = cli(root, "change", "--json").json();
  assert.equal(d.schema, "hitl.change/1");
  assert.deepEqual(keys(d.changes[0]), ["archived", "before", "blocks", "capabilities", "contracts", "design", "dir", "id", "next", "notes", "phase", "proposal", "taskCounts", "tasks", "tasksFile", "title", "wait"]);
  assert.deepEqual(d.changes.map((c) => [c.id, c.phase]), [["feat-password-reset", "implement"], ["feat-2fa", "archived"]]);
  assert.deepEqual(cli(root, "change", "feat-2fa", "--json").json().changes.map((c) => c.dir), [".hitl/archive/2026-10-20-feat-2fa"]);
  assert.equal(cli(root, "change", "feat-nope").code, 1);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-none-"));
  assert.equal(cli(empty, "change").code, 3);
  assert.equal(cli(empty, "spec", "list").code, 3);
});
