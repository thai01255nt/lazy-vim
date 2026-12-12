// A mark or `_Disc:_` written right under a `>` answer (no blank line): prettier --prose-wrap always joins it into the
// answer paragraph; parseBrief splits it off again. A user's own arrow stays part of the answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBrief } from "../../scripts/lib/brief.mjs";

const head = "# Plan brief — feat-x\n\n> change: feat-x | key: FX | kind: plan | status: open | round: 1 | updated: 2026-11-19\n>\n> next: run /hitl:plan feat-x\n\n## Round 1\n\n";
const qs = (b) => Object.fromEntries(parseBrief(head + b, "x/plan-brief.md").questions.map((q) => [q.id, q]));

test("merged mark: the answer is the user's text, the mark is recorded", () => {
  const q = qs("### Q1 [R] A?\n\n> Y → recorded: FX-R3\n").Q1;
  assert.equal(q.answer, "Y"); assert.equal(q.kind, "accept"); assert.deepEqual(q.recorded, ["FX-R3"]); assert.equal(q.pending, false);
});
test("merged mark wrapped over two > lines", () => {
  const q = qs("### Q1 [R] A?\n\n> Y → recorded: FX-R1, FX-R1.S1,\n> FX-R2 (new)\n").Q1;
  assert.equal(q.answer, "Y"); assert.deepEqual(q.recorded, ["FX-R1", "FX-R1.S1", "FX-R2 (new)"]);
});
test("merged discussion: _Disc:_ and its _Rec:_ leave the answer", () => {
  const q = qs("### Q2 [R] B?\n\n> Why not Excel? _Disc:_ CSV is enough. Option 1: CSV. Option 2: both, which\n> needs a library. _Rec:_ CSV only.\n\n→ carried to Round 2\n").Q2;
  assert.equal(q.answer, "Why not Excel?"); assert.equal(q.discussed, true); assert.equal(q.recommended, "CSV only."); assert.equal(q.carried, 2);
});
test("merged mark in Notes and in the Close question", () => {
  const b = parseBrief(head + "### Notes — x\n\n> also auditors → recorded: FX-R1 (changed)\n\n## Close\n\n### Approve the spec?\n\n> Y → approved 2026-11-20\n", "x/plan-brief.md");
  assert.equal(b.rounds[0].notes.text, "also auditors"); assert.equal(b.rounds[0].notes.pending, false);
  assert.equal(b.close.answer, "Y"); assert.equal(b.close.resolved, "approved 2026-11-20");
});
test("a user's own arrow stays in the answer", () => {
  const x = qs("### Q1 [R] A?\n\n> draft → approved, then A → B\n\n### Q2 [R] B?\n\n> use `x → recorded: y` as the format\n\n### Q3 [R] C?\n\n> it was → superseded by the new rule, and more\n");
  assert.equal(x.Q1.answer, "draft → approved, then A → B"); assert.deepEqual(x.Q1.recorded, []);
  assert.equal(x.Q2.answer, "use `x → recorded: y` as the format"); assert.deepEqual(x.Q2.recorded, []);
  assert.deepEqual(x.Q3.recorded, []);
});
test("## Unchanged: a code name prettier bolded reads as the name", () => {
  const b = parseBrief("# Amend brief — feat-x · FX-A1\n\n> change: feat-x | key: FX | kind: amend | amend: FX-A1 | refs: FX-R1 | status: open | round: 1 | updated: 2026-11-19\n\n## Unchanged\n\n- Foo.**init** — signature-compatible\n- `Bar.__call__` — same\n", "x/amend-FX-A1-brief.md");
  assert.deepEqual(b.unchanged.map((u) => u.id), ["Foo.__init__", "Bar.__call__"]);
});

test("an eye bullet whose wrap splits `(needs its` / `own Y)` still needs its own Y", () => {
  const b = parseBrief("# Tasks brief — feat-x\n\n> change: feat-x | key: FX | kind: tasks | set: — | status: open | round: 1 | updated: 2026-12-13\n\n## Needs your eye\n\n- The grace period length of thirty days is assumed from the proposal; please confirm or give another number (needs its\n  own Y)\n  > Y\n- Short one (needs its own Y)\n  > Y\n\n## Approve? (needs its own Y)\n\n>\n", "x/tasks-brief.md");
  const eye = b.questions.filter((q) => q.ownY !== "approve");
  assert.deepEqual(eye.map((q) => q.ownY), ["other", "other"]);
  assert.ok(eye.every((q) => !("wrapped" in q)), "no parser scratch field in the output");
});
