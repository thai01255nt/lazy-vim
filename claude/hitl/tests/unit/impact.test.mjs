// 0.9 — impact of an amendment on locked work (computeImpact) and `hitl-index note apply`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { computeImpact, parseImpact, classErrors, impactLine, hasLockedWork, decisionSuccessors, supersedeMap } from "../../scripts/lib/impact.mjs";
import { amendAffected } from "../../scripts/lib/amend.mjs";
import { parseNotes } from "../../scripts/lib/notes.mjs";
import { cli, specProject } from "./notes.test.mjs";

const F = "src/reset.ts";
const REQ = `${F}#ResetService.request`, HASH = `${F}#hashToken`, MAIL = `${F}#sendMail`;
const TT = (n) => `tests/reset.test.ts#reset > ${n}`;
const index = { symbols: {
  [REQ]: { id: REQ, name: "ResetService.request", file: F, kind: "method", tags: { task: ["QT-T14"], dec: [] } },
  [HASH]: { id: HASH, name: "hashToken", file: F, kind: "function", tags: { task: ["QT-T14"], dec: ["PWR-D1"] } },
  [MAIL]: { id: MAIL, name: "sendMail", file: F, kind: "function", tags: { task: ["PWR-T1"], dec: [] } },
} };
const tasks = [
  { id: "PWR-T1", acs: [{ id: "PWR-T1.AC1", reqs: ["PWR-R1.S1"] }, { id: "PWR-T1.AC2", reqs: ["PWR-R1.S2"] }], decisions: [], symbols: [] },
  { id: "PWR-T2", acs: [{ id: "PWR-T2.AC1", reqs: ["PWR-R2.S1"] }], decisions: [], symbols: [] },
  { id: "QT-T14", acs: [{ id: "QT-T14.AC1", reqs: ["PWR-R1.S2"] }, { id: "QT-T14.AC2", reqs: ["PWR-BR1"] }], decisions: ["PWR-D1"], symbols: [] },
];
const lt = (o) => ({ test: { task: o.task, ac: o.ac, covers: o.covers || [], stage: o.stage || "locked" } }).test;
const lock = {
  symbols: { [REQ]: { task: "QT-T14" }, [HASH]: { task: "QT-T14" }, [MAIL]: { task: "PWR-T1" } },
  tests: { [TT("a1")]: lt({ task: "PWR-T1", ac: ["PWR-T1.AC1"], covers: [MAIL] }), [TT("a2")]: lt({ task: "PWR-T1", ac: ["PWR-T1.AC2"], covers: [MAIL] }),
    [TT("b1")]: lt({ task: "QT-T14", ac: ["QT-T14.AC1"], covers: [REQ] }), [TT("b2")]: lt({ task: "QT-T14", ac: ["QT-T14.AC2"], covers: [HASH] }), [TT("stub")]: lt({ task: "PWR-T2", ac: ["PWR-T2.AC1"], stage: "stub" }) },
  tasks: { "PWR-T1": { skeletonAt: "x", testsAt: "x", doneAt: "x" }, "QT-T14": { skeletonAt: "x", testsAt: "x" } },
};
const imp = (entries) => computeImpact({ entries, tasks, index, lock, resolve: (r) => (r === "hashToken" ? { id: HASH } : null) });
const by = (r, T) => r.tasks.find((x) => x.task === T);

test("parseImpact / classErrors / hasLockedWork", () => {
  assert.deepEqual(parseImpact("PWR-R1.S2=behaviour, PWR-D1=contract").entries, [{ ref: "PWR-R1.S2", class: "behaviour" }, { ref: "PWR-D1", class: "contract" }]);
  assert.match(parseImpact("PWR-R1.S2=big").errors[0], /class must be one of wording\|behaviour\|contract\|scenario\|requirement/);
  assert.match(parseImpact("PWR-R1.S2").errors[0], /not <ref>=<class>/);
  assert.match(classErrors([{ ref: "PWR-D1", class: "behaviour" }])[0], /use contract/);
  assert.match(classErrors([{ ref: "PWR-R1.S2", class: "requirement" }])[0], /new requirement id/);
  assert.deepEqual(classErrors([{ ref: "PWR-R1.S3", class: "scenario" }, { ref: "ACC-R9", class: "requirement" }]), []);
  assert.ok(hasLockedWork(lock, "PWR-T1") && hasLockedWork(lock, "QT-T14") && !hasLockedWork(lock, "PWR-T2"));
});

test("wording: nothing reopens, but locked tasks it touches need a recheck", () => {
  const r = imp([{ ref: "PWR-R1.S2", class: "wording" }]);
  assert.deepEqual(r.tasks.map((x) => [x.task, x.locked, x.reopen]), [["PWR-T1", true, null], ["QT-T14", true, null]]);
  assert.deepEqual(r.counts, { tests: 0, skeletons: 0, tasks: 0 });
  assert.equal(r.recheck, true);
  assert.equal(imp([{ ref: "PWR-R2.S1", class: "wording" }]).recheck, false, "PWR-T2 is not locked: no recheck");
});

test("behaviour: only the locked tests whose AC maps to the scenario (per AC); requirement refs cover their scenarios", () => {
  const r = imp([{ ref: "PWR-R1.S2", class: "behaviour" }]);
  assert.deepEqual([by(r, "PWR-T1").reopen, by(r, "PWR-T1").acs, by(r, "PWR-T1").tests], ["tests", ["PWR-T1.AC2"], [TT("a2")]]);
  assert.deepEqual([by(r, "QT-T14").reopen, by(r, "QT-T14").tests], ["tests", [TT("b1")]]);
  assert.deepEqual(r.counts, { tests: 2, skeletons: 0, tasks: 2 });
  assert.equal(r.suggestFollowUp, false);
  const req = imp([{ ref: "PWR-R1", class: "behaviour" }]);
  assert.deepEqual(by(req, "PWR-T1").tests, [TT("a1"), TT("a2")]);
  const un = imp([{ ref: "PWR-R2.S1", class: "behaviour" }]);
  assert.deepEqual(un.tasks.map((x) => [x.task, x.locked, x.reopen, x.tests]), [["PWR-T2", false, null, []]], "not locked yet: nothing to reopen");
  assert.match(impactLine(un), /PWR-T2 not locked yet/);
});

test("contract: @dec symbols (or the symbol ref, or covers of the hit ACs' tests) reopen the skeleton plus their tests; follow-up suggested", () => {
  const d = imp([{ ref: "PWR-D1", class: "contract" }]);
  assert.deepEqual([by(d, "QT-T14").reopen, by(d, "QT-T14").symbols, by(d, "QT-T14").tests], ["skeleton", [HASH], [TT("b2")]]);
  assert.equal(by(d, "PWR-T1"), undefined);
  assert.equal(d.suggestFollowUp, true);
  const s = imp([{ ref: "hashToken", class: "contract" }]);
  assert.deepEqual(by(s, "QT-T14").symbols, [HASH]);
  const sc = imp([{ ref: "PWR-R1.S2", class: "contract" }]);
  assert.deepEqual([by(sc, "PWR-T1").symbols, by(sc, "PWR-T1").tests], [[MAIL], [TT("a1"), TT("a2")]], "covers of the AC's tests, plus every locked test covering them");
  assert.deepEqual(by(sc, "QT-T14").symbols, [REQ]);
});

// 0.30.1: the amend edits @dec (step 1) and the Why (step 2) before `note apply` (step 4): a superseded decision ref
// still hits through the decisions that supersede it
const moved = { symbols: { ...index.symbols, [HASH]: { ...index.symbols[HASH], tags: { task: ["QT-T14"], dec: ["PWR-D15"] } } } };
const movedTasks = tasks.map((t) => (t.id === "QT-T14" ? { ...t, decisions: ["PWR-D15"] } : t));

test("contract on a superseded decision: @dec / Why naming a successor (chain, cycle-safe) still reopen; without supersede info nothing does", () => {
  const run = (supersededBy) => computeImpact({ entries: [{ ref: "PWR-D5", class: "contract" }], tasks: movedTasks, index: moved, lock, ...(supersededBy ? { supersededBy } : {}) });
  for (const sup of [{ "PWR-D5": "PWR-D15" }, { "PWR-D5": "PWR-D9", "PWR-D9": "PWR-D15" }]) {
    const r = run(sup);
    assert.deepEqual([by(r, "QT-T14").reopen, by(r, "QT-T14").symbols, by(r, "QT-T14").tests, by(r, "QT-T14").via], ["skeleton", [HASH], [TT("b2")], ["PWR-D5"]],
      `only the locked symbol whose @dec names the successor; via keeps the given ref (${JSON.stringify(sup)})`);
    assert.equal(by(r, "PWR-T1"), undefined);
    assert.deepEqual(r.counts, { tests: 1, skeletons: 1, tasks: 1 });
    assert.equal(r.recheck, true);
  }
  for (const r of [run(), run({}), run({ "PWR-D5": "PWR-D9", "PWR-D9": "PWR-D5" })]) assert.deepEqual([r.tasks, r.recheck], [[], false], "old behaviour; a cycle ends");
  // the ref itself still matches when the successor is also named
  assert.deepEqual(by(computeImpact({ entries: [{ ref: "PWR-D1", class: "contract" }], tasks, index, lock, supersededBy: { "PWR-D1": "PWR-D15" } }), "QT-T14").symbols, [HASH]);
  assert.deepEqual(decisionSuccessors("PWR-D5", { "PWR-D5": "PWR-D9", "PWR-D9": "PWR-D15", "PWR-D15": "PWR-D5" }), ["PWR-D9", "PWR-D15"]);
  assert.deepEqual(decisionSuccessors("PWR-D5"), []);
  assert.deepEqual(supersedeMap([{ id: "PWR-D5", supersededBy: "PWR-D15" }, { id: "PWR-D15", supersededBy: null }]), { "PWR-D5": "PWR-D15" });
  assert.deepEqual(supersedeMap(undefined), {});
});

test("amendAffected: a superseded decision reaches the @dec symbols and Why tasks of its successors (and seeds the call pass)", () => {
  const design = { decisions: [{ id: "PWR-D5", status: "superseded", supersededBy: "PWR-D15" }, { id: "PWR-D15", status: "accepted", supersededBy: null }] };
  const all = movedTasks.map((t) => ({ ...t, change: "feat-x" }));
  const ctx = { refs: ["PWR-D5"], tasks: all, change: "feat-x", index: moved, lock, impact: [{ ref: "PWR-D5", class: "contract" }] };
  const a = amendAffected({ ...ctx, design });
  assert.deepEqual(a.tasks, [{ id: "QT-T14", via: ["PWR-D5"] }]);
  assert.deepEqual(a.symbols.map((x) => [x.id, x.via]), [[HASH, ["@dec PWR-D15 (supersedes PWR-D5)"]]]);
  assert.deepEqual(a.tests.map((x) => x.id), [TT("b2")]);
  assert.deepEqual(a.calls.seeds.map((x) => x.id), [HASH]);
  const old = amendAffected(ctx);
  assert.deepEqual([old.tasks, old.symbols, old.calls.seeds], [[], [], []], "no design: only the ref itself matches");
});

test("scenario: a new scenario on a covered requirement → new AC + tests on locked tasks; requirement → tasks update only", () => {
  const r = imp([{ ref: "PWR-R1.S3", class: "scenario" }]);
  assert.deepEqual(r.tasks.map((x) => [x.task, x.reopen, x.newAc]), [["PWR-T1", "tests", ["PWR-R1.S3"]], ["QT-T14", "tests", ["PWR-R1.S3"]]]);
  assert.equal(r.tasksUpdate, true);
  const q = imp([{ ref: "ACC-R9", class: "requirement" }]);
  assert.deepEqual([q.tasks.length, q.recheck, q.tasksUpdate], [0, false, true]);
  const many = computeImpact({ entries: [{ ref: "QT-T1", class: "wording" }], index: { symbols: {} }, lock: { symbols: {}, tests: {}, tasks: Object.fromEntries(["QT-T1", "QT-T2", "QT-T3", "QT-T4"].map((t) => [t, { skeletonAt: "x" }])) },
    tasks: ["QT-T1", "QT-T2", "QT-T3", "QT-T4"].map((id) => ({ id, acs: [], decisions: [] })) });
  assert.equal(many.suggestFollowUp, false, "one task hit");
});

test("note apply: guard, dry run, applied + recheck (also for wording on locked work), no recheck when nothing is locked", () => {
  const root = specProject();
  const lf = path.join(root, ".hitl/index/skeleton.lock.json");
  const L = JSON.parse(fs.readFileSync(lf, "utf8"));
  L.tests = { [TT("a2")]: { task: "PWR-T1", ac: ["PWR-T1.AC2"], covers: [], stage: "locked", bodyHash: "b", intentHash: "i", kind: "example", origin: "test-author" } };
  fs.writeFileSync(lf, JSON.stringify(L));
  const spec = path.join(root, ".hitl/changes/feat-password-reset/specs/accounts/spec.md");
  const notesFile = path.join(root, ".hitl/changes/feat-password-reset/notes.md");
  const C = ["--change", "feat-password-reset"];
  assert.equal(cli(root, "note", "add", ...C, "--kind", "spec", "--refs", "PWR-R1.S2", "--text", "Log the attempt.").code, 0);
  let r = cli(root, "note", "apply", ...C, "N-1", "--impact", "PWR-R1.S2=behaviour", "--json");
  assert.equal(r.code, 1); assert.match(r.json().errors[0], /none of its refs \(PWR-R1\.S2\) changed since it was noted/);
  fs.writeFileSync(spec, fs.readFileSync(spec, "utf8").replace("- AND no email is sent", "- AND no email is sent\n- AND the attempt is logged"));
  const before = fs.readFileSync(notesFile, "utf8");
  r = cli(root, "note", "apply", ...C, "N-1", "--impact", "PWR-R1.S2=behaviour", "--dry-run", "--json");
  assert.equal(r.code, 0, r.out); assert.equal(fs.readFileSync(notesFile, "utf8"), before);
  assert.deepEqual([r.json().counts.tests, r.json().tasks[0].tests], [1, [TT("a2")]]);
  assert.equal(cli(root, "note", "apply", ...C, "N-1", "--impact", "PWR-D1=behaviour").code, 1, "class/ref mismatch");
  assert.equal(cli(root, "note", "apply", ...C, "N-1").code, 1, "--impact required");
  assert.equal(cli(root, "note", "apply", ...C, "N-1", "--impact", "PWR-R1.S2=nope").code, 2);
  r = cli(root, "note", "apply", ...C, "N-1", "--impact", "PWR-R1.S2=behaviour", "--json");
  assert.equal(r.code, 0, r.out); assert.equal(r.json().recheck, "N-2");
  let ns = parseNotes(fs.readFileSync(notesFile, "utf8")).notes;
  assert.deepEqual(ns.map((n) => [n.id, n.kind, n.status]), [["N-1", "spec", "applied"], ["N-2", "recheck", "reopen pending"]]);
  assert.deepEqual(ns[1].meta.reopen, [{ task: "PWR-T1", stage: "tests", acs: ["PWR-T1.AC2"], symbols: [] }]);
  assert.equal(cli(root, "note", "apply", ...C, "N-1", "--impact", "PWR-R1.S2=behaviour").code, 1, "already applied");
  assert.equal(cli(root, "note", "apply", ...C, "N-2", "--impact", "PWR-R1.S2=behaviour").code, 1, "a recheck is confirmed by the human, never applied");
  // the recheck blocks PWR-T1 only
  const s = cli(root, "status", "--json").json();
  assert.deepEqual(s.tasks["PWR-T1"].notes.map((n) => n.id), ["N-2"]); assert.deepEqual(s.tasks["PWR-T2"].notes, []);
  assert.match(cli(root, "status", "--brief").out, /_Note_ feat-password-reset 1 reopen pending → \/hitl:approve feat-password-reset reopen N-2/);
  // wording on locked work still writes a recheck (nothing to unlock); without a note id (amend from review)
  r = cli(root, "note", "apply", ...C, "--impact", "PWR-R1.S1=wording", "--from", "/hitl:review PWR-T1 amend F-2", "--json");
  assert.equal(r.code, 0, r.out); assert.equal(r.json().recheck, "N-3");
  ns = parseNotes(fs.readFileSync(notesFile, "utf8")).notes;
  assert.match(ns[2].text, /Wording only on locked work: nothing to unlock/);
  assert.equal(ns[2].from, "/hitl:review PWR-T1 amend F-2");
  assert.deepEqual(ns[2].meta.reopen, [{ task: "PWR-T1", stage: null, acs: [], symbols: [] }]);
  // PWR-T2 is not locked: no recheck
  r = cli(root, "note", "apply", ...C, "--impact", "PWR-R2.S1=behaviour", "--json");
  assert.equal(r.json().recheck, null);
});

test("note apply after the @dec / Why edit: a superseded decision ref still reopens the locked skeleton and writes the recheck", () => {
  const root = specProject();
  const dir = path.join(root, ".hitl/changes/feat-password-reset");
  // amend steps 1–2 already ran: PWR-D1 superseded by PWR-D3, @dec and the Why moved to PWR-D3
  const df = path.join(dir, "design.md");
  fs.writeFileSync(df, fs.readFileSync(df, "utf8").replace("| PWR-R1, PWR-BR1 | accepted |", "| PWR-R1, PWR-BR1 | superseded by PWR-D3 |")
    .replace(/(\| PWR-D2 .*\n)/, "$1| PWR-D3 | Store a salted hash of the reset token | leak-safe, no rainbow tables | plain hash | account takeover | PWR-R1 | accepted |\n"));
  const tf = path.join(dir, "tasks.md");
  fs.writeFileSync(tf, fs.readFileSync(tf, "utf8").replace("hashed token (PWR-D1)", "hashed token (PWR-D3)"));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/reset.ts"), "/**\n * Hash the reset token.\n * @task PWR-T1 @dec PWR-D3\n */\nexport function hashToken(t: string): string {\n  return t;\n}\n\n"
    + "/**\n * Send the reset mail.\n * @task PWR-T1\n */\nexport function sendMail(to: string): void {\n  void to;\n}\n");
  assert.equal(cli(root, "index").code, 0);
  const H = "src/reset.ts#hashToken", M = "src/reset.ts#sendMail";
  const lf = path.join(root, ".hitl/index/skeleton.lock.json");
  const L = JSON.parse(fs.readFileSync(lf, "utf8"));
  L.symbols = { [H]: { task: "PWR-T1" }, [M]: { task: "PWR-T1" } };
  L.tests = { [TT("h")]: { task: "PWR-T1", ac: ["PWR-T1.AC1"], covers: [H], stage: "locked", bodyHash: "b", intentHash: "i", kind: "example", origin: "test-author" },
    [TT("m")]: { task: "PWR-T1", ac: ["PWR-T1.AC2"], covers: [M], stage: "locked", bodyHash: "b", intentHash: "i", kind: "example", origin: "test-author" } };
  fs.writeFileSync(lf, JSON.stringify(L));
  const r = cli(root, "note", "apply", "--change", "feat-password-reset", "--impact", "PWR-D1=contract", "--json");
  assert.equal(r.code, 0, r.out + r.err);
  const j = r.json();
  assert.deepEqual([j.tasks[0].task, j.tasks[0].reopen, j.tasks[0].symbols, j.tasks[0].tests, j.tasks[0].via], ["PWR-T1", "skeleton", [H], [TT("h")], ["PWR-D1"]]);
  assert.equal(j.recheck, "N-1");
  const ns = parseNotes(fs.readFileSync(path.join(dir, "notes.md"), "utf8")).notes;
  assert.deepEqual([ns[0].kind, ns[0].status, ns[0].refs], ["recheck", "reopen pending", ["PWR-D1"]]);
  assert.deepEqual(ns[0].meta.reopen, [{ task: "PWR-T1", stage: "skeleton", acs: [], symbols: [H] }]);
});
