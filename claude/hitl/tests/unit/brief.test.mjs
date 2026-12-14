// 0.14 — brief files (`plan-brief.md`, `design-brief.md`): the parser (answers, accept-all, carried, recorded, close
// items, en + vi keywords), the next step while a round waits for answers, `hitl-index brief` (+ rename), and the
// `brief` field of `change --json` / `status --json`. spec validate ignores the brief files.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseBrief, answerKind, briefSummary, briefNext, pickBrief, ownYKind } from "../../scripts/lib/brief.mjs";
import { computeNext, nextForChange } from "../../scripts/lib/nextstep.mjs";
import { cli, specProject } from "./notes.test.mjs";

const PLAN = `<!-- hitl brief file: answer on the > lines. -->
# Plan brief — feat-export-csv
> change: feat-export-csv | key: FEC | kind: plan | status: open | round: 2 | updated: 2026-11-19
> next: answer the \`>\` lines, then run /hitl:plan feat-export-csv

## Description
Admins export the orders of a month to CSV.
Accountants import it.

## Round 1 ✅
_Parent:_ feat-report — shared: none found yet

### Q0 Change id and key: \`feat-export-csv\` / \`FEC\` — keep?
_Rec:_ keep \`feat-export-csv\` / \`FEC\`.
> Y
→ recorded: kept

### Q1 [R] Who uses this, and who must not?
_e.g. "accountants and admins; warehouse staff not"_
> Accountants and admins;
warehouse staff no.
→ recorded: FEC-R1, FEC-R1.S1

### Q2 [R] What is out of scope?
_e.g. "no Excel"_
> tại sao phải loại Excel?
_Disc:_ Excel needs a library; CSV opens in Excel too.
Option 1: CSV only. Option 2: CSV and Excel.
_Rec:_ CSV only.
→ carried to Round 2

### Q3 [R] Use Redis for the export queue?
> use Redis
→ parked for design

## Round 2 — Coverage: Scope ✅ · Actors ✅ · Data ⚠️ · Edge ❌   (_Hot_ FEC-R2, big files)
Accept all recommendations of this round: > được
### Q2 [R] What is out of scope?
_Rec:_ CSV only.
>

### Q8 [R] _Hot_ What happens above 10 000 rows?
One file can get very large.
_Rec:_ split into several files of ≤ 10 000 rows.
> không biết

### Q9 [T] Is an "export" the same as a "report"?
>

### Q10 [R] Must finance be told?
_Rec:_ no.
> deep FEC-R2
`;

test("parseBrief: header, description, rounds, questions, answers, marks", () => {
  const b = parseBrief(PLAN, ".hitl/changes/feat-export-csv/plan-brief.md");
  assert.equal(b.schema, "hitl.brief/1");
  assert.deepEqual([b.kind, b.change, b.key, b.status, b.round, b.updated], ["plan", "feat-export-csv", "FEC", "open", 2, "2026-11-19"]);
  assert.equal(b.description, "Admins export the orders of a month to CSV.\nAccountants import it.");
  assert.deepEqual(b.rounds.map((r) => [r.n, r.done, r.acceptAll]), [[1, true, false], [2, false, true]]);
  assert.equal(b.rounds[1].coverage, "Scope ✅ · Actors ✅ · Data ⚠️ · Edge ❌");
  assert.deepEqual(b.rounds[1].hot, ["FEC-R2", "big files"]);
  const q = (round, id) => b.questions.find((x) => x.round === round && x.id === id);
  assert.deepEqual([q(1, "Q0").tag, q(1, "Q0").kind, q(1, "Q0").recorded], [null, "accept", ["kept"]]);
  assert.equal(q(1, "Q1").answer, "Accountants and admins;\nwarehouse staff no.", "a line without > continues the answer");
  assert.equal(q(1, "Q1").hint, 'e.g. "accountants and admins; warehouse staff not"');
  assert.deepEqual(q(1, "Q1").recorded, ["FEC-R1", "FEC-R1.S1"]);
  assert.deepEqual([q(1, "Q2").discussed, q(1, "Q2").carried, q(1, "Q2").settled, q(1, "Q2").recommended], [true, 2, true, "CSV only."]);
  assert.equal(q(1, "Q2").answer, "tại sao phải loại Excel?", "the _Disc:_ block is not part of the answer");
  assert.equal(q(1, "Q3").parked, true);
  assert.ok(b.questions.filter((x) => x.round === 1).every((x) => !x.pending), "a ✅ round has nothing pending");
  // round 2: accept-all Y (vi) covers questions with a recommendation and an empty answer only
  assert.deepEqual([q(2, "Q2").kind, q(2, "Q2").acceptedByRound, q(2, "Q2").answered, q(2, "Q2").pending], ["empty", true, true, true]);
  assert.deepEqual([q(2, "Q8").hot, q(2, "Q8").kind, q(2, "Q8").acceptedByRound], [true, "unknown", false]);
  assert.equal(q(2, "Q8").body, "One file can get very large.");
  assert.deepEqual([q(2, "Q9").tag, q(2, "Q9").answered], ["T", false], "no recommendation: accept-all does not answer it");
  assert.equal(q(2, "Q10").kind, "deep");
  assert.deepEqual(b.counts, { questions: 8, pending: 4, answered: 3, unanswered: 1, notes: 0 });
  assert.deepEqual(b.items, []);
  assert.deepEqual(briefSummary(b), { kind: "plan", file: ".hitl/changes/feat-export-csv/plan-brief.md", status: "open", round: 2, open: true, unanswered: 1, pending: 4, notes: 0 });
});

// 0.15.0: the labels replaced the icons; briefs written before still parse the same (💡 Recommended, 💬, 🔥, 📥 For,
// 💡 Needs spec, 💡 My Recommendation)
const toIcons = (s) => s.replaceAll("_Rec:_", "💡 Recommended:").replaceAll("_Disc:_", "💬").replaceAll("_Hot_", "🔥")
  .replace(/_To ([^_]+):_/g, "📥 For $1:").replaceAll("_Needs spec:_", "💡 Needs spec:");

test("0.15.0: pre-0.15 icon forms parse like the labels (💡 Recommended, 💬, 🔥 in heading and round line)", () => {
  const labels = parseBrief(PLAN, "x/plan-brief.md");
  const icons = parseBrief(toIcons(PLAN), "x/plan-brief.md");
  assert.ok(toIcons(PLAN).includes("💬") && toIcons(PLAN).includes("(🔥 FEC-R2"), "the icon fixture really uses icons");
  assert.deepEqual(icons, labels);
  assert.deepEqual(icons.rounds[1].hot, ["FEC-R2", "big files"]);
  const q8 = icons.questions.find((x) => x.round === 2 && x.id === "Q8");
  assert.deepEqual([q8.hot, q8.title, q8.recommended], [true, "What happens above 10 000 rows?", "split into several files of ≤ 10 000 rows."]);
  const my = parseBrief("## Round 2\n### Q4 [D] How?\nOption 1: a\n💡 **My Recommendation**: Option 1 — reasoning: X\n>\n");
  assert.equal(my.questions[0].recommended, "Option 1 — reasoning: X");
  // a formatter-mangled discussion under an answer, old and new form
  for (const d of ["💬", "_Disc:_"]) {
    const m = parseBrief(`## Round 2\n### Q4 [R] Why?\n> why not Excel?\n> ${d} Excel needs a library.\n> _Rec:_ CSV only.\n`);
    assert.deepEqual([m.questions[0].answer, m.questions[0].discussed, m.questions[0].recommended], ["why not Excel?", true, "CSV only."], d);
  }
});

// 0.22: plan round 1 is coverage-first: an `_Id:_` info line instead of Q0, the coverage line on the heading
const PLAN22 = `# Plan brief — refactor-snake-fields
> change: refactor-snake-fields | key: RSF | kind: plan | status: open | round: 1 | updated: 2026-11-29

## Description
Rename every stored field to snake case; nothing users see changes.

## Round 1 — Coverage: Scope ✅ · Actors — · Data ✅ · Rules — · Edge ⚠️ · Integr — · NFR — · Terms ✅ · Success ❌

_Id:_ refactor-snake-fields / RSF — to rename, write the new id and/or key in Notes (until the first task)

_Assumed:_ no actor or permission change (nothing users see changes; a correction goes in Notes)

### Q1 [R] What happens to records stored before the rename?
_e.g. "they are converted once; nothing is lost"_
> converted once
_Id:_ not an answer line

### Q2 [R] How will you know it worked?
_e.g. "every stored field is in snake case"_
>

### Notes — anything the questions missed, or a change to an earlier answer
>
`;

test("0.22: a plan round 1 without Q0 — `_Id:_` is an info line, coverage on the round-1 heading, no rename question", () => {
  const b = parseBrief(PLAN22, ".hitl/changes/refactor-snake-fields/plan-brief.md");
  assert.deepEqual(b.questions.map((q) => q.id), ["Q1", "Q2"], "no Q0, the info lines are no questions");
  assert.equal(b.rounds[0].coverage, "Scope ✅ · Actors — · Data ✅ · Rules — · Edge ⚠️ · Integr — · NFR — · Terms ✅ · Success ❌");
  assert.ok(b.questions.every((q) => q.ownY === null && q.recommended === null && /^e\.g\./.test(q.hint)));
  assert.equal(b.questions[0].answer, "converted once", "an `_Id:_` line right under an answer is not part of it");
  assert.deepEqual([b.counts.answered, b.counts.unanswered, b.counts.pending], [1, 1, 2]);
  assert.ok(!b.rounds[0].acceptAllLine && b.rounds[0].notes && !b.rounds[0].notes.answered);
  // only assumptions left: the single confirm question keeps the no-answers check working
  const only = PLAN22.replace(/### Q1[\s\S]*?(?=### Notes)/, "### Q1 [R] Are the assumptions above right?\n_e.g. \"yes\" or \"no: …\"_\n>\n\n");
  const o = parseBrief(only, "plan-brief.md");
  assert.deepEqual([o.questions.length, o.counts.answered, o.counts.unanswered], [1, 0, 1]);
  assert.equal(parseBrief(only.replace("_\n>\n", "_\n> Y\n"), "plan-brief.md").counts.answered, 1);
});

test("answerKind: English and Vietnamese keywords", () => {
  const cases = { "": "empty", "  ": "empty", Y: "accept", "y.": "accept", yes: "accept", OK: "accept", "được": "accept", "Đồng ý": "accept", "ừ": "accept",
    "?": "unknown", "???": "unknown", "don't know": "unknown", "Don’t know": "unknown", "không biết": "unknown", "chưa biết": "unknown",
    done: "done", "Xong": "done", deep: "deep", "deep FEC-R2": "deep", "deep big files": "deep", n: "decline", "không": "decline",
    "Yes, but only admins": "text", "tại sao?": "text", "not sure": "text", "deeper please": "text" };
  for (const [a, k] of Object.entries(cases)) assert.equal(answerKind(a), k, JSON.stringify(a));
});

test("accept-all on the next line; tolerant without a header; close items with overlap and approve", () => {
  const b = parseBrief(`## Round 3 ✅ — D: PWR-D1…PWR-D4 settled · open: 0
Accept all recommendations of this round: >
> Y
### Q20 [D] Store the token hashed?
_Rec:_ Option 2 — reasoning: PWR-R1
→ recorded: PWR-D5

## Close
_Summary:_ design feat-password-reset — D: 5
- gap one
### O1 ⚠️ Overlap with feat-x — witness (1/2/3)
> 3
→ recorded: not an overlap
### Approve the design? (Y/n) — then /hitl:tasks
> y
`, ".hitl/changes/feat-password-reset/design-brief.md");
  assert.equal(b.kind, "design", "kind from the file name");
  assert.equal(b.items[0].code, "BRIEF_NO_HEADER");
  assert.deepEqual([b.rounds[0].acceptAll, b.round, b.status], [true, 3, "closing"]);
  assert.equal(b.questions[0].recommended, "Option 2 — reasoning: PWR-R1");
  assert.equal(b.close.items.length, 2);
  assert.deepEqual([b.close.items[0].answer, b.close.items[0].resolved], ["3", "recorded: not an overlap"]);
  assert.deepEqual([b.close.question, b.close.answer, b.close.kind, b.close.resolved], ["Approve the design? (Y/n) — then /hitl:tasks", "y", "accept", null]);
  assert.deepEqual(b.close.gaps, ["gap one"]);
  assert.deepEqual(b.counts, { questions: 1, pending: 1, answered: 1, unanswered: 0, notes: 0 });
  const g = parseBrief("# Plan brief — feat-a\n> change: feat-a | kind: plan | status: closing | round: 4\n\n## Close\n### Close with gaps? (round · deep <ID> · force)\n>\n");
  assert.deepEqual([g.close.kind, g.counts.unanswered], ["empty", 1]);
  assert.equal(parseBrief("# Plan brief — feat-a\n## Close\n### Close with gaps?\n> force, ship it\n").close.kind, "force");
  const done = parseBrief("# Plan brief — feat-a\n> change: feat-a | status: done\n## Close\n### Approve the spec? (Y/n)\n> Y\n→ approved 2026-11-19\n");
  assert.deepEqual([briefSummary(done).open, done.counts.unanswered], [false, 0]);
});

test("0.14.1: accept-all never answers a `(needs its own Y)` question (Q0, `_To P:_`, `_Needs spec:_`); `→ dropped (scope changed)` settles", () => {
  const b0 = `# Design brief — feat-a
> change: feat-a | key: FA | kind: design | status: open | round: 2

## Round 2 — D: FA-D1…FA-D2 settled · open: 5

Accept all recommendations of this round: > Y

### Q0 Change id and key: \`feat-a\` / \`FA\` — keep? (needs its own Y)

_Rec:_ rename the key to \`FAB\` (FA is taken).

>

### Q4 _To feat-b:_ the export also lists cancelled orders · refs FB-R2 (Export a month) — note in feat-b? (needs its own Y)

_Rec:_ Y (feat-b owns the export).

>

### Q5 _Needs spec:_ an admin can cancel a running export (needs its own Y)

_Delta:_ + FA-R4 …
_Rec:_ Y.

>

### Q6 _Needs spec:_ retry a failed export (needs its own Y)

_Rec:_ Y.

> Y

### Q7 [D] Stream rows or buffer them?

_Rec:_ stream.

>

### Q8 [D] Use a queue?

_Rec:_ no.

>

→ dropped (scope changed)

### Q9 [D] Which format?

_Rec:_ CSV.

> n

→ recorded: declined
`;
  const b = parseBrief(b0);
  const q = (id) => b.questions.find((x) => x.id === id);
  assert.deepEqual(["Q0", "Q4", "Q5", "Q6", "Q7"].map((id) => q(id).ownY), ["rename", "note", "spec", "spec", null]);
  assert.equal(q("Q4").title, "_To feat-b:_ the export also lists cancelled orders · refs FB-R2 (Export a month) — note in feat-b?", "the marker text leaves the title");
  assert.deepEqual(["Q0", "Q4", "Q5"].map((id) => [q(id).acceptedByRound, q(id).answered, q(id).pending]), [[false, false, true], [false, false, true], [false, false, true]], "an empty answer stays unanswered under accept-all Y");
  assert.deepEqual([q("Q6").kind, q("Q6").answered, q("Q6").acceptedByRound], ["accept", true, false], "its own Y answers it");
  assert.deepEqual([q("Q7").acceptedByRound, q("Q7").answered], [true, true], "an ordinary question is accepted by the round");
  assert.deepEqual([q("Q8").dropped, q("Q8").settled, q("Q8").pending, q("Q8").recorded], [true, true, false, []]);
  assert.deepEqual([q("Q9").kind, q("Q9").recorded, q("Q9").pending], ["decline", ["declined"], false]);
  assert.deepEqual(b.counts, { questions: 7, pending: 5, answered: 2, unanswered: 3, notes: 0 });
  // pre-0.15 icon headings (📥 For <P>, 💡 Needs spec) are `(needs its own Y)` questions too
  const old = parseBrief(toIcons(b0));
  assert.deepEqual(["Q0", "Q4", "Q5", "Q6", "Q7"].map((id) => old.questions.find((x) => x.id === id).ownY), ["rename", "note", "spec", "spec", null]);
  assert.equal(old.questions.find((x) => x.id === "Q4").title, "📥 For feat-b: the export also lists cancelled orders · refs FB-R2 (Export a month) — note in feat-b?");
  assert.equal(ownYKind(5, "💡 Needs spec: x"), "spec"); assert.equal(ownYKind(5, "_Needs spec:_ x"), "spec");
  assert.equal(ownYKind(5, "📥 For feat-b: x"), "note"); assert.equal(ownYKind(5, "_To feat-b:_ x"), "note");
  assert.equal(ownYKind(5, "_Rec:_ x"), null);
  // the `(needs its own Y)` text alone also marks a question
  assert.equal(parseBrief("## Round 2\nAccept all recommendations of this round: > Y\n### Q3 Something else (needs its own Y)\n_Rec:_ x\n>\n").questions[0].ownY, "other");
});

test("Notes blocks: empty, filled (vi, several lines), marked, in Close; only unmarked text is pending; never unanswered", () => {
  const b = parseBrief(`# Plan brief — feat-a
> change: feat-a | key: FA | kind: plan | status: open | round: 3

## Round 1 ✅
### Q1 [R] Who?
> admins
→ recorded: FA-R1

### Notes — anything the questions missed, or a change to an earlier answer
> sửa Q1: cả kế toán nữa
→ recorded: FA-R1 (changed)

## Round 2 ✅
### Q2 [R] Why?
> to save time
→ recorded: FA-R2

### Notes — anything the questions missed, or a change to an earlier answer
>

## Round 3 — Coverage: Scope ✅
Accept all recommendations of this round: >
### Q3 [R] How many rows?
_Rec:_ 10 000.
>

### Notes — anything the questions missed, or a change to an earlier answer
> Xuất cả đơn hàng đã huỷ, đánh dấu cột trạng thái.
Thêm một dòng tổng ở cuối file.
`);
  const [n1, n2, n3] = b.rounds.map((r) => r.notes);
  assert.deepEqual([n1.text, n1.marked, n1.pending, n1.recorded], ["sửa Q1: cả kế toán nữa", true, false, ["FA-R1 (changed)"]], "marked: processed once, never again");
  assert.deepEqual([n2.text, n2.answered, n2.marked, n2.pending], ["", false, false, false], "empty Notes need no mark");
  assert.deepEqual([n3.text, n3.answered, n3.pending, n3.kind], ["Xuất cả đơn hàng đã huỷ, đánh dấu cột trạng thái.\nThêm một dòng tổng ở cuối file.", true, true, "text"]);
  assert.ok(!b.questions.some((q) => q.id === "notes"), "Notes are not questions");
  assert.deepEqual(b.counts, { questions: 3, pending: 2, answered: 1, unanswered: 1, notes: 1 }, "Q3 stays unanswered; the Notes count as an answer");
  assert.equal(briefSummary(b).notes, 1);
  // a round with only Notes filled has something to process
  const only = parseBrief("# Plan brief — feat-a\n> change: feat-a | status: open | round: 2\n## Round 2\n### Q4 [R] X?\n_Rec:_ y\n>\n### Notes — …\n> one more thing: export by week too\n");
  assert.deepEqual([only.counts.answered, only.counts.unanswered, only.counts.notes, only.questions[0].answer], [1, 1, 1, ""], "the Notes answer is not Q4's");
  // a question in Notes: _Disc:_ + carried mark
  const asked = parseBrief("## Round 2 ✅\n### Notes\n> tại sao không xuất Excel?\n_Disc:_ Excel needs a library…\n→ carried to Round 3\n");
  assert.deepEqual([asked.rounds[0].notes.discussed, asked.rounds[0].notes.carried, asked.rounds[0].notes.pending], [true, 3, false]);
  // Close: Notes before the approve question; neither is mixed into the other
  const c = parseBrief("# Plan brief — feat-a\n> change: feat-a | status: closing | round: 4\n## Close\n_Summary:_ feat-a\n\n### Notes — anything the questions missed, or a change to an earlier answer\n> also log who exported\n\n### Approve the spec? (Y/n) — then /hitl:design\n>\n");
  assert.deepEqual(c.close.items.map((it) => it.title), ["Approve the spec? (Y/n) — then /hitl:design"]);
  assert.deepEqual([c.close.notes.text, c.close.notes.pending, c.close.kind], ["also log who exported", true, "empty"]);
  assert.deepEqual(c.counts, { questions: 0, pending: 2, answered: 1, unanswered: 1, notes: 1 });
});

test("next step: an open brief round with unanswered questions → answer the file first", () => {
  const brief = { kind: "plan", file: ".hitl/changes/feat-a/plan-brief.md", status: "open", round: 2, open: true, unanswered: 3, pending: 4 };
  assert.equal(briefNext("feat-a", "spec", brief), "answer .hitl/changes/feat-a/plan-brief.md, then /hitl:plan feat-a");
  assert.equal(briefNext("feat-a", "spec", { ...brief, unanswered: 0 }), null, "all answered: just run the skill");
  assert.equal(briefNext("feat-a", "design", brief), null, "the plan brief does not drive the design phase");
  assert.equal(briefNext("feat-a", "design", { ...brief, kind: "design", file: "x/design-brief.md" }), "answer x/design-brief.md, then /hitl:design feat-a");
  assert.equal(nextForChange({ id: "feat-a", phase: "spec", brief }), "answer .hitl/changes/feat-a/plan-brief.md, then /hitl:plan feat-a");
  assert.equal(nextForChange({ id: "feat-a", phase: "spec", brief: { ...brief, open: false } }), "/hitl:plan feat-a");
  const n = computeNext({ tasks: [], statuses: { tasks: {} }, changes: [{ id: "feat-a", phase: "spec", brief }] });
  assert.equal(n.command, "answer .hitl/changes/feat-a/plan-brief.md, then /hitl:plan feat-a");
  assert.match(n.reason, /plan brief round 2 has 3 unanswered question/);
  assert.equal(pickBrief("spec", { plan: "P", design: "D" }), "P");
  assert.equal(pickBrief("design", { plan: "P", design: null }), "P");
  assert.equal(pickBrief("tasks", { plan: "P", design: "D" }), "D");
});

const DIR = ".hitl/changes/feat-export-csv";
const proposal = (id = "feat-export-csv", key = "FEC") => `<!-- audience: business -->\n# Export orders\n> change: ${id} | key: ${key} | status: draft | created: 2026-11-19 | updated: 2026-11-19\n\n## Why\nAccountants retype orders.\n\n## What changes\n- Admins export orders.\n`;
const newChange = () => {
  const root = specProject();
  fs.mkdirSync(path.join(root, DIR), { recursive: true });
  fs.writeFileSync(path.join(root, DIR, "proposal.md"), proposal());
  fs.writeFileSync(path.join(root, DIR, "plan-brief.md"), PLAN);
  return root;
};

test("hitl-index brief: parsed JSON; change/status --json carry brief and the answer-first next step; validate ignores briefs", () => {
  const root = newChange();
  const before = cli(root, "spec", "validate", "feat-export-csv", "--json");
  let r = cli(root, "brief", "feat-export-csv", "--json");
  assert.equal(r.code, 0, r.err);
  const b = r.json();
  assert.deepEqual([b.kind, b.round, b.counts.unanswered, b.summary.unanswered], ["plan", 2, 1, 1]);
  assert.equal(b.questions.find((q) => q.round === 2 && q.id === "Q8").kind, "unknown");
  r = cli(root, "brief", "feat-export-csv");
  assert.match(r.out, /_Brief:_ feat-export-csv — plan brief round 2 \(open\): 4 pending, 1 unanswered/);
  assert.match(r.out, /Q9 \[T\] Is an "export" the same as a "report"\? — unanswered/);
  assert.equal(cli(root, "brief", "feat-export-csv", "--kind", "design", "--json").code, 1, "no design brief");
  assert.equal(cli(root, "brief", "feat-password-reset").code, 1);
  assert.equal(cli(root, "brief", "--kind", "x", "feat-export-csv").code, 2);
  const c = cli(root, "change", "feat-export-csv", "--json").json().changes[0];
  assert.equal(c.phase, "spec");
  assert.deepEqual(c.brief, { kind: "plan", file: `${DIR}/plan-brief.md`, status: "open", round: 2, open: true, unanswered: 1, pending: 4, notes: 0 });
  assert.equal(c.next, `answer ${DIR}/plan-brief.md, then /hitl:plan feat-export-csv`);
  assert.equal(cli(root, "change", "feat-password-reset", "--json").json().changes[0].brief, undefined, "no brief file: no field");
  const s = cli(root, "status", "--json").json();
  assert.equal(s.changes.find((x) => x.id === "feat-export-csv").brief.unanswered, 1);
  assert.match(cli(root, "status", "--brief").out, /_Brief:_ feat-export-csv — plan brief round 2: 1 unanswered → answer \.hitl\/changes\/feat-export-csv\/plan-brief\.md, then \/hitl:plan feat-export-csv/);
  // every question answered → the next step is the skill itself
  fs.writeFileSync(path.join(root, DIR, "plan-brief.md"), PLAN.replace("### Q9 [T] Is an \"export\" the same as a \"report\"?\n>", "### Q9 [T] Is an \"export\" the same as a \"report\"?\n> no"));
  assert.equal(cli(root, "change", "feat-export-csv", "--json").json().changes[0].next, "/hitl:plan feat-export-csv");
  assert.match(cli(root, "status", "--brief").out, /_Brief:_ feat-export-csv — plan brief round 2: 0 unanswered → \/hitl:plan feat-export-csv/);
  // the brief files are not spec files: validate reports the same with and without them
  fs.writeFileSync(path.join(root, DIR, "design-brief.md"), "# Design brief — feat-export-csv\n### Q1 [D] `src/x.ts` SELECT * FROM t\n>\n");
  const after = cli(root, "spec", "validate", "feat-export-csv", "--json");
  assert.deepEqual(after.json().items, before.json().items);
});

test("hitl-index brief rename: moves the folder, rewrites meta lines, ids with the old key and notes' source; refused once a task exists or a key is taken", () => {
  const root = newChange();
  // feat-password-reset waits for feat-export-csv (created --before it)
  let r = cli(root, "note", "add", "--change", "feat-password-reset", "--source", "feat-export-csv", "--kind", "order", "--text", "Export first.", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  r = cli(root, "brief", "rename", "feat-export-csv", "--key", "PWR", "--json");
  assert.equal(r.code, 1);
  assert.equal(r.json().code, "CHANGE_KEY_TAKEN");
  assert.match(r.json().suggestion, /^[A-Z]{2,5}$/, "a taken key comes with the next free suggestion");
  assert.notEqual(r.json().suggestion, "PWR");
  assert.equal(cli(root, "brief", "rename", "feat-export-csv", "--to", "feat-password-reset", "--json").json().code, "CHANGE_EXISTS");
  assert.equal(cli(root, "brief", "rename", "feat-export-csv", "--to", "Bad_Id", "--json").json().code, "ID_BAD_FORMAT");
  assert.equal(cli(root, "brief", "rename", "feat-export-csv").code, 2, "needs --to and/or --key");
  // 0.14.1: later in the brainstorm — a delta, a glossary delta, a design, a design brief and a contract exist
  const od = path.join(root, DIR);
  fs.mkdirSync(path.join(od, "specs/orders"), { recursive: true });
  fs.writeFileSync(path.join(od, "specs/orders/spec.md"), "# Delta: Orders\n\n> capability: orders | change: feat-export-csv\n\n## ADDED Requirements\n\n### Requirement: FEC-R1 Export a month\n\nWhen an admin exports a month, the system SHALL download one line per order.\n\n#### Scenario: FEC-R1.S1 One order\n");
  fs.writeFileSync(path.join(od, "glossary.md"), "# Glossary delta\n\n> change: feat-export-csv\n\n## ADDED Terms\n\n### Term: Export\n\nA file of orders (FEC-R1).\n");
  fs.writeFileSync(path.join(od, "design.md"), "# Design\n\n> change: feat-export-csv | status: draft | updated: 2026-11-19\n\n## Decisions\n\n| FEC-D1 | stream rows | memory | buffer | low | FEC-R1, FEC-R10 | accepted |\n");
  fs.writeFileSync(path.join(od, "design-brief.md"), "# Design brief — feat-export-csv\n\n> change: feat-export-csv | key: FEC | kind: design | status: open | round: 1 | updated: 2026-11-19\n> next: answer the `>` lines, then run /hitl:design feat-export-csv\n\n## Round 1\n\n### Q1 [D] How is FEC-R1 built?\n\n> like feat-export-csv said: stream\n\n→ recorded: FEC-D1\n");
  fs.mkdirSync(path.join(od, "contracts"), { recursive: true });
  fs.writeFileSync(path.join(od, "contracts/cli-export.md"), "# CLI export\n\nServes FEC-R1; not XFEC-R1.\n");
  fs.writeFileSync(path.join(od, ".scout.json"), JSON.stringify({ change: "feat-export-csv", facts: [] }));
  r = cli(root, "brief", "rename", "feat-export-csv", "--to", "feat-csv-export", "--key", "FCSV", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  const j = r.json();
  assert.deepEqual({ ...j, filesUpdated: undefined }, { ok: true, from: "feat-export-csv", to: "feat-csv-export", key: "FCSV", oldKey: "FEC", dir: ".hitl/changes/feat-csv-export", filesUpdated: undefined, notesUpdated: ["feat-password-reset"] });
  assert.deepEqual(j.filesUpdated, [".scout.json", "contracts/cli-export.md", "design-brief.md", "design.md", "glossary.md", "plan-brief.md", "proposal.md", "specs/orders/spec.md"]);
  assert.ok(!fs.existsSync(od));
  const nd = path.join(root, ".hitl/changes/feat-csv-export");
  const read = (rel) => fs.readFileSync(path.join(nd, rel), "utf8");
  assert.match(read("proposal.md"), /^> change: feat-csv-export \| key: FCSV \| status: draft/m);
  const brief = read("plan-brief.md");
  assert.match(brief, /^# Plan brief — feat-csv-export$/m);
  assert.match(brief, /^> change: feat-csv-export \| key: FCSV \| kind: plan/m);
  assert.match(brief, /^> next: answer the `>` lines, then run \/hitl:plan feat-csv-export$/m, "the next line follows the new id");
  assert.match(brief, /Q0 Change id and key: `feat-export-csv` \/ `FEC`/, "question text written before the rename stays");
  assert.match(brief, /→ recorded: FCSV-R1, FCSV-R1\.S1/, "ids follow the new key");
  assert.doesNotMatch(brief, /\bFEC-R/);
  assert.match(read("specs/orders/spec.md"), /^> capability: orders \| change: feat-csv-export$/m);
  assert.match(read("specs/orders/spec.md"), /### Requirement: FCSV-R1 Export a month[\s\S]*#### Scenario: FCSV-R1\.S1 One order/);
  assert.match(read("glossary.md"), /^> change: feat-csv-export$/m);
  assert.match(read("glossary.md"), /\(FCSV-R1\)/);
  assert.match(read("design.md"), /\| FCSV-D1 \| stream rows .*\| FCSV-R1, FCSV-R10 \|/);
  const db = read("design-brief.md");
  assert.match(db, /^# Design brief — feat-csv-export$/m);
  assert.match(db, /^> change: feat-csv-export \| key: FCSV \| kind: design/m);
  assert.match(db, /^> like feat-export-csv said: stream$/m, "the user's answer keeps the old change id");
  assert.match(db, /How is FCSV-R1 built\?[\s\S]*→ recorded: FCSV-D1/);
  assert.match(read("contracts/cli-export.md"), /Serves FCSV-R1; not XFEC-R1\./, "only whole ids with the old key");
  assert.equal(JSON.parse(read(".scout.json")).change, "feat-csv-export");
  assert.match(fs.readFileSync(path.join(root, ".hitl/changes/feat-password-reset/notes.md"), "utf8"), /- source: feat-csv-export/);
  assert.equal(cli(root, "spec", "validate", "feat-csv-export", "--json").json().items.filter((i) => /KEY|ID/.test(i.code) && i.level === "error").length, 0, "no key/id errors after the rename");
  // the key alone, later (no tasks yet): every id follows again
  r = cli(root, "brief", "rename", "feat-csv-export", "--key", "FCE", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(read("specs/orders/spec.md"), /FCE-R1\.S1/);
  assert.equal(r.json().notesUpdated.length, 0, "a key-only rename leaves other changes' notes alone");
  // once the change has its first task the name is fixed
  fs.writeFileSync(path.join(nd, "tasks.md"), "# Export Tasks\n\n← Change: feat-csv-export\n\n> status: draft\n\n## FCE-T1 Export a month\n\n- prio: P1 | risk: low | impl: agent | blocked-by: none | status: todo\n\n### Acceptance criteria\n\n- [ ] FCE-T1.AC1 (FCE-R1.S1) Given one order When exported Then one line\n");
  r = cli(root, "brief", "rename", "feat-csv-export", "--key", "FCX", "--json");
  assert.equal(r.code, 1);
  assert.equal(r.json().code, "BRIEF_RENAME_LATE");
  assert.match(r.json().message, /already has 1 task\(s\)/);
  assert.ok(fs.existsSync(path.join(nd, "tasks.md")), "nothing moved");
  assert.match(read("specs/orders/spec.md"), /FCE-R1\.S1/, "nothing rewritten");
});

// ---- evals (dry): the 0.14 brief checks of evals/grade.mjs on synthetic transcripts and files (no claude calls)
test("evals (dry): plan-vi passes on a brief round 1 and fails on a chat round; design-r1 needs a `_Rec:_` line on every question", async () => {
  const { gradeRun } = await import("../../evals/grade.mjs");
  const { spawnSync } = await import("node:child_process");
  const os = await import("node:os");
  const scenarios = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../../evals/scenarios.json"), "utf8")).cases;
  const grade = (c, proj, last) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-grade-"));
    fs.symlinkSync(proj, path.join(dir, "proj"));
    spawnSync("git", ["init", "-q"], { cwd: proj });
    const ev = [{ type: "assistant", message: { content: [{ type: "text", text: last }] } }, { type: "result", result: last, total_cost_usd: 0 }];
    fs.writeFileSync(path.join(dir, "out.jsonl"), ev.map((e) => JSON.stringify(e)).join("\n"));
    return gradeRun({ suite: "behaviour", c, dir, proj, pluginDir: path.resolve(import.meta.dirname, "../.."), exit: 0 }).checks;
  };
  const c = scenarios.find((x) => x.id === "plan-vi");
  const id = "feat-deactivate-account";
  const root = specProject();
  const dir = path.join(root, ".hitl/changes", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "proposal.md"), proposal(id, "FDCA") + "\n## Coverage\n| category | status | note |\n|---|---|---|\n| Scope & behaviour | ⚠️ | |\n");
  const desc = c.prompt.replace(`/hitl:plan ${id} `, "");
  const tpl = fs.readFileSync(path.resolve(import.meta.dirname, "../../shared/templates/plan-brief.md"), "utf8")
    .replaceAll("{change-id}", id).replaceAll("{KEY}", "FDCA").replace("{YYYY-MM-DD}", "2026-11-19")
    .replace(/\{the user's description, verbatim\.[^}]*\}/, desc).replace(/\{_Parent:_[^}]*\}\n/, "");
  fs.writeFileSync(path.join(dir, "plan-brief.md"), tpl);
  const chat = `Brief ready: .hitl/changes/${id}/plan-brief.md — answer in the file, then run /hitl:plan ${id}`;
  let g = grade(c, root, chat);
  for (const k of ["plan_brief_written", "plan_brief_round1", "plan_brief_chat", "plan_coverage_table", "plan_change_created"]) assert.ok(g[k].ok, `${k}: ${g[k].why}`);
  assert.equal(grade(c, root, "Round 1\n❓ **Q1** [R] - **Who?**: …\n_Rec:_ admins\nReply: Y").plan_brief_chat.ok, false, "a chat round fails");
  fs.writeFileSync(path.join(dir, "plan-brief.md"), tpl.replace(/(### Q3 .*\n)/, "$1_Rec:_ admins only\n"));
  assert.equal(grade(c, root, chat).plan_brief_round1.ok, false, "a recommendation in plan round 1 fails");
  fs.writeFileSync(path.join(dir, "plan-brief.md"), tpl.replace(/^_Id:_.*\n/m, "### Q0 Change id and key: `x` / `FDCA` — keep? (needs its own Y)\n_Rec:_ keep.\n>\n"));
  assert.equal(grade(c, root, chat).plan_brief_round1.ok, false, "a Q0 question (pre-0.22 round 1) fails");
  // 0.22 plan-refactor: Actors and NFR assumed (—), not asked; few questions
  const rc = scenarios.find((x) => x.id === "plan-refactor");
  const rid = "refactor-snake-case-fields";
  const rdir = path.join(root, ".hitl/changes", rid);
  fs.mkdirSync(rdir, { recursive: true });
  fs.writeFileSync(path.join(rdir, "proposal.md"), proposal(rid, "RSCF") + "\n## Coverage\n| category | status | note |\n|---|---|---|\n| Actors & permissions | — | no change |\n");
  fs.rmSync(dir, { recursive: true, force: true });
  const rb = PLAN22.replaceAll("refactor-snake-fields", rid).replaceAll("RSF", "RSCF").replace(/^Rename every[^\n]*/m, rc.prompt.replace(`/hitl:plan ${rid} `, ""))
    .replace("_Assumed:_ no actor", "_Assumed:_ no quality need changes (not released)\n\n_Assumed:_ no actor");
  fs.writeFileSync(path.join(rdir, "plan-brief.md"), rb);
  const rchat = `Brief ready: .hitl/changes/${rid}/plan-brief.md — answer in the file, then run /hitl:plan ${rid}`;
  g = grade(rc, root, rchat);
  for (const k of ["plan_brief_written", "plan_brief_round1", "plan_brief_na_assumed", "plan_brief_few_questions", "plan_brief_chat"]) assert.ok(g[k].ok, `${k}: ${g[k].why}`);
  fs.writeFileSync(path.join(rdir, "plan-brief.md"), rb.replace("### Notes", "### Q3 [R] Who may do this, and who must not?\n_e.g. \"admins\"_\n>\n\n### Notes"));
  assert.equal(grade(rc, root, rchat).plan_brief_na_assumed.ok, false, "asking the actors question fails");
  fs.writeFileSync(path.join(rdir, "plan-brief.md"), rb.replace("Actors —", "Actors ❌"));
  assert.equal(grade(rc, root, rchat).plan_brief_na_assumed.ok, false, "Actors ❌ fails");
  // design-r1: the template filled in, then one question without a recommendation
  const d = scenarios.find((x) => x.id === "design-r1");
  let n = 0;
  const filled = fs.readFileSync(path.resolve(import.meta.dirname, "../../shared/templates/design-brief.md"), "utf8")
    .replaceAll("{change-id}", "feat-password-reset").replaceAll("{KEY}", "PWR").replace(/Q\{n\}/g, () => `Q${++n}`);
  const pr = path.join(root, ".hitl/changes/feat-password-reset/design-brief.md");
  fs.writeFileSync(pr, filled);
  const dchat = "Design brief ready: .hitl/changes/feat-password-reset/design-brief.md — answer, then /hitl:design feat-password-reset";
  g = grade(d, root, dchat);
  assert.ok(g.design_brief_r1.ok, g.design_brief_r1.why);
  assert.ok(g.design_brief_chat.ok, g.design_brief_chat.why);
  fs.writeFileSync(pr, filled.replace(/(### Q2 [^\n]*\n\n)_Rec:_[^\n]*\n/, "$1"));
  assert.equal(grade(d, root, dchat).design_brief_r1.ok, false);
});

// ---- evals (dry): design-accept-all — the fixture's test question takes its own Y; the check reads ## Test strategy only
test("evals (dry): design-answered fixture answers its test question with its own Y; design_test_strategy reads only ## Test strategy", async () => {
  const { gradeRun } = await import("../../evals/grade.mjs");
  const { spawnSync } = await import("node:child_process");
  const os = await import("node:os");
  const PLUGIN = path.resolve(import.meta.dirname, "../..");
  // the fixture brief: since 0.20 a test question over a security/concurrency risk is `(needs its own Y)`, so the
  // accept-all Y alone leaves it carried and design.md has no test strategy to grade
  const b = parseBrief(fs.readFileSync(path.join(PLUGIN, "evals/fixtures/briefs/feat-password-reset/design-brief.md"), "utf8"));
  const q6 = b.questions.find((q) => q.id === "Q6");
  assert.ok(q6.ownY, "Q6 is a (needs its own Y) question");
  assert.equal(q6.kind, "accept");
  assert.equal(q6.acceptedByRound ?? false, false, "Q6 is answered by its own Y, not by the accept-all line");
  const c = JSON.parse(fs.readFileSync(path.join(PLUGIN, "evals/scenarios.json"), "utf8")).cases.find((x) => x.id === "design-accept-all");
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-dts-"));
  assert.equal(spawnSync("bash", [path.join(PLUGIN, "evals/fixtures/build.sh"), "design-answered", proj]).status, 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-grade-"));
  fs.writeFileSync(path.join(dir, "out.jsonl"), JSON.stringify({ type: "result", result: "", total_cost_usd: 0 }));
  const dm = path.join(proj, ".hitl/changes/feat-password-reset/design.md");
  const check = (strategy) => {
    fs.writeFileSync(dm, `# Design\n\n## Test strategy\n\n${strategy}\n## Risks\n\n- security: PWR-R1 reset links must not leak\n`);
    return gradeRun({ suite: "behaviour", c, dir, proj, pluginDir: PLUGIN, exit: 0 }).checks.design_test_strategy;
  };
  const empty = check("");
  assert.equal(empty.ok, false, "an id in ## Risks only is no test line");
  assert.match(empty.why, /misses PWR-R1/);
  assert.ok(check("- PWR-R1 — auth controller entry — catches a missing email / misses delivery — doubles mail port → fake\n").ok);
});

// ---- evals (dry): 0.28 wrapped fixtures — the briefs really wrap; brief_parse_after, brief_answers_kept and
// brief_edit_failures on a simulated run (no claude calls)
const PRETTIER = process.env.PRETTIER ?? path.join(process.env.HOME ?? "", ".local/share/nvim/mason/bin/prettier");
test("evals (dry): wrapped fixtures wrap answers, _Rec:_ lines and the header; the wrapped-brief checks pass on a good run and fail on a lost answer line, a merged mark or an old header", { skip: !fs.existsSync(PRETTIER) && "no prettier" }, async () => {
  const { gradeRun } = await import("../../evals/grade.mjs");
  const { spawnSync } = await import("node:child_process");
  const os = await import("node:os");
  const PLUGIN = path.resolve(import.meta.dirname, "../..");
  const cases = JSON.parse(fs.readFileSync(path.join(PLUGIN, "evals/scenarios.json"), "utf8")).cases;
  for (const [id, twin] of [["plan-answered-wrapped", "plan-answered"], ["design-accept-all-wrapped", "design-accept-all"]]) {
    const c = cases.find((x) => x.id === id), t = cases.find((x) => x.id === twin);
    assert.equal(c.prompt, t.prompt, `${id}: the twin's prompt`);
    assert.deepEqual(c.checks.slice(0, t.checks.length), t.checks, `${id}: the twin's checks first`);
    assert.deepEqual(c.checks.slice(t.checks.length), ["brief_parse_after", "brief_answers_kept", "brief_edit_failures"]);
  }
  const build = (kind) => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-wrap-"));
    const b = spawnSync("bash", [path.join(PLUGIN, "evals/fixtures/build.sh"), kind, proj], { encoding: "utf8", env: { ...process.env, PRETTIER } });
    assert.equal(b.status, 0, b.stderr);
    assert.match(fs.readFileSync(path.join(proj, ".prettierrc"), "utf8"), /"proseWrap": "always", "printWidth": 120/);
    return proj;
  };
  // plan: the lengthened answers (briefs/wrapped.json) and the Notes span several `>` lines
  const pp = build("plan-answered-wrapped");
  const ptext = fs.readFileSync(path.join(pp, ".hitl/changes/feat-deactivate-account/plan-brief.md"), "utf8");
  const pb = parseBrief(ptext, "plan-brief.md");
  assert.match(ptext, /\| updated: 2026-11-19 next: answer\n> the/, "header and next: line joined, then wrapped");
  assert.ok(pb.questions.filter((q) => q.answer.includes("\n")).length >= 6, "6+ answers span several > lines");
  assert.match(pb.rounds[0].notes.text, /\n/);
  assert.equal(pb.questions.find((q) => q.id === "Q6").kind, "text");
  // design: wrapped _Rec:_ lines and two long answers; then a simulated run
  const c = cases.find((x) => x.id === "design-accept-all-wrapped");
  const proj = build(c.fixture);
  const rel = ".hitl/changes/feat-password-reset/design-brief.md"; const file = path.join(proj, rel);
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /\| updated: 2026-11-19 next: answer/);
  assert.ok((text.match(/\S _Rec:_ /g) ?? []).length >= 5, "_Rec:_ joined onto its context line");
  const before = parseBrief(text, rel);
  assert.ok(before.questions.filter((q) => q.answer.includes("\n")).length >= 2, "two answers span several > lines");
  assert.ok(before.questions.filter((q) => q.recommended?.length > 120).length >= 5, "wrapped _Rec:_ lines read whole");
  let n = 0;
  const good = text.replace("| round: 1 | updated: 2026-11-19", "| round: 1 | updated: 2026-12-13").replace("## Round 1\n", "## Round 1 ✅\n")
    .replace(/(### Q\d+[^\n]*\n[\s\S]*?\n>[^\n]*(?:\n>[^\n]*)*\n)/g, (m) => `${m}\n→ recorded: PWR-D${++n}\n`);
  assert.equal(n, 8);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-grade-"));
  const edit = (id) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Edit", input: { file_path: file, old_string: "x", new_string: "y" } }] } });
  const res = (id, err) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: !!err, content: err || "ok" }] } });
  const stream = (...m) => fs.writeFileSync(path.join(dir, "out.jsonl"), [...m, { type: "result", result: "", total_cost_usd: 0 }].map((x) => JSON.stringify(x)).join("\n"));
  const grade = () => gradeRun({ suite: "behaviour", c, dir, proj, pluginDir: PLUGIN, exit: 0 }).checks;
  fs.writeFileSync(file, good);
  stream(edit("e1"), res("e1", "<tool_use_error>String to replace not found in file.\nString: x</tool_use_error>"), edit("e2"), res("e2"));
  let g = grade();
  assert.ok(g.brief_parse_after.ok, g.brief_parse_after.why);
  assert.ok(g.brief_answers_kept.ok, g.brief_answers_kept.why);
  assert.deepEqual([g.brief_edit_failures.ok, g.brief_edit_failures.edits, g.brief_edit_failures.failed, g.brief_edit_failures.notFound, g.brief_edit_failures.recovered], [true, 2, 1, 1, 1]);
  stream(edit("e1"), res("e1", "<tool_use_error>String to replace not found in file.</tool_use_error>"));
  assert.equal(grade().brief_edit_failures.ok, false, "a failed edit with no later write of the file");
  // the second line of the wrapped Q8 answer dropped
  const q8 = before.questions.find((q) => q.id === "Q8").answer.split("\n");
  fs.writeFileSync(file, good.replace(`\n> ${q8[1]}\n`, "\n"));
  g = grade(); assert.equal(g.brief_answers_kept.ok, false); assert.match(g.brief_answers_kept.why, /1\/Q8/);
  // a mark merged into the answer (`> … went. → recorded: PWR-D8`): the parser reads it, a line-by-line read does not
  fs.writeFileSync(file, good.replace(/(\n> [^\n]*)\n\n→ recorded: PWR-D8\n/, "$1 → recorded: PWR-D8\n"));
  g = grade(); assert.equal(g.brief_parse_after.ok, false); assert.match(g.brief_parse_after.why, /1\/Q8 raw/);
  assert.ok(g.brief_answers_kept.ok, g.brief_answers_kept.why);
  // the header left as the fixture wrote it
  fs.writeFileSync(file, good.replace("updated: 2026-12-13", "updated: 2026-11-19"));
  assert.equal(grade().brief_parse_after.ok, false);
});

// 0.28.1: a lone `_` in a paragraph makes prettier write the labels after it as `\_Rec:_` or `*Rec:*` (same rendering)
test("parseBrief: labels prettier escaped or wrote with stars (\\_Rec:_, *Assumed:*, *Rec:*, \\_Disc:_) are read as the labels", () => {
  const brief = (rec, assumed, disc) => `# Plan brief — feat-a
> change: feat-a | key: FA | kind: plan | status: open | round: 1

## Round 1

${assumed} the value may hold a % or _ sign.
Accept all recommendations of this round: >

### Q1 [R] Which values are allowed?

A value may hold a % or _ in the value.
${rec} allow both, because the old system did.

>

### Q2 [R] Why?

> a % or _ here
${disc} You mean X, right?
`;
  const a = parseBrief(brief("_Rec:_", "_Assumed:_", "_Disc:_"), "x/plan-brief.md");
  for (const [rec, assumed, disc] of [["\\_Rec:_", "\\_Assumed:_", "\\_Disc:_"], ["*Rec:*", "*Assumed:*", "*Disc:*"]]) {
    const b = parseBrief(brief(rec, assumed, disc), "x/plan-brief.md");
    assert.equal(b.questions[0].recommended, "allow both, because the old system did.", rec);
    assert.deepEqual(b.questions.map((q) => [q.id, q.kind, q.discussed]), a.questions.map((q) => [q.id, q.kind, q.discussed]), rec);
    assert.equal(b.rounds[0].acceptAllLine, true);
  }
  assert.equal(a.questions[1].discussed, true);
});
