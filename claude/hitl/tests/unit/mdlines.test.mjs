// 0.27 — logical lines (lib/mdlines.mjs): a markdown formatter that wraps prose (prettier `--prose-wrap always
// --print-width 120`, the `*.md` override of real projects' .prettierrc) splits one record over several physical lines
// and joins a key line onto the paragraph above. Parsers read logical lines, writers rewrite a record's whole span, and
// block / task hashes are the same however the prose is wrapped (old hashes still match).
// Samples: tests/fixtures/prettier-wrap/plain/*.md, and wrapped/*.md = the same files after
// `prettier --no-config --prose-wrap always --print-width 120`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logicalLines, rewriteLogical, unescapeKeys } from "../../scripts/lib/mdlines.mjs";
import { parseDelta, parseGlossary, parseProposal, parseDesign, canonicalBlock, lineCanonicalBlock, blockHash, lineBlockHash, legacyBlockHash, hashMatches, strongStars } from "../../scripts/lib/specmd.mjs";
import { parseTasksMd } from "../../scripts/lib/tasksmd.mjs";
import { parseNotes } from "../../scripts/lib/notes.mjs";
import { parseBrief } from "../../scripts/lib/brief.mjs";
import { setOf, canonTask, lineCanonTask, rehashed, diffSets, putTasksList, markApproved } from "../../scripts/lib/tasksbrief.mjs";
import { rewriteTasksMd } from "../../scripts/lib/synctags.mjs";

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/prettier-wrap");
const read = (kind, f) => fs.readFileSync(path.join(FIX, kind, f), "utf8");
const both = (f) => [read("plain", f), read("wrapped", f)];
const TASKS = ".hitl/changes/feat-x/tasks.md";
// line numbers move; text keeps its meaning (canonical form joins wrapped lines)
const DROP = new Set(["line", "lines", "n", "file", "purposeLine"]);
const norm = (v) => (Array.isArray(v) ? v.map(norm) : v && typeof v === "object"
  ? Object.fromEntries(Object.entries(v).filter(([k]) => !DROP.has(k)).map(([k, x]) => [k, k === "items" ? x.map((i) => i.code) : norm(x)]))
  : typeof v === "string" ? canonicalBlock(v) : v);

test("logicalLines: list items, paragraphs and `>` paragraphs join their continuation lines; line/endLine stay physical", () => {
  const r = logicalLines("- a b\n  c\n\npara one\npara two\n> q one\n> q two\n| t |\n", { paragraphs: true, quote: true });
  assert.deepEqual(r.filter((x) => x.kind !== "blank").map((x) => [x.kind, x.text, x.line, x.endLine]),
    [["list", "- a b c", 1, 2], ["para", "para one para two", 4, 5], ["quote", "> q one q two", 6, 7], ["table", "| t |", 8, 8]]);
  // paragraphs off (default): each physical line of a paragraph is its own record
  assert.deepEqual(logicalLines("x\ny").map((x) => x.text), ["x", "y"]);
  // `|` starts a table row only at column 0: a wrapped `| impl: …` continues the list item
  assert.deepEqual(logicalLines("1. [ ] `f` | new\n   | impl: agent | does it\n").map((x) => x.text).filter(Boolean), ["1. [ ] `f` | new | impl: agent | does it"]);
  // a fence is never joined, nor its content
  assert.deepEqual(logicalLines("- a\n```\n- b\n  c\n```\n").map((x) => x.kind), ["list", "fence", "fence", "fence", "fence", "blank"]);
});

test("logicalLines: a split key a formatter joined onto the line above starts its own record (after a space, outside code)", () => {
  const r = logicalLines("Some text. Quality: fast\nFit: under 1 s\n`Rules: x` stays\n", { keys: [/^Fit:/], split: [/Quality:/, /Rules:/], paragraphs: true });
  assert.deepEqual(r.filter((x) => x.kind !== "blank").map((x) => [x.kind, x.text, x.line, x.endLine]),
    [["para", "Some text.", 1, 1], ["key", "Quality: fast", 1, 1], ["key", "Fit: under 1 s `Rules: x` stays", 2, 3]]);
  // the key's line is the physical line where it starts
  const w = logicalLines("aaa bbb\nccc Quality: x\ny\n", { split: [/Quality:/], paragraphs: true });
  assert.deepEqual(w.filter((x) => x.kind !== "blank").map((x) => [x.text, x.line, x.endLine]), [["aaa bbb ccc", 1, 2], ["Quality: x y", 2, 3]]);
  // splitFor: per-record split keys
  const s = logicalLines("→ recorded: a → parked\n\nx _Rec:_ y\n", { keys: [/^→/], split: [/→ parked/, /_Rec:_/], splitFor: (t) => (/^→/.test(t) ? [] : [/_Rec:_/]) });
  assert.deepEqual(s.map((x) => x.text).filter(Boolean), ["→ recorded: a → parked", "x", "_Rec:_ y"]);
});

test("rewriteLogical: a changed record replaces its whole span; untouched text (and CRLF) stays byte for byte", () => {
  const text = "# T\n\n- prio: P1 | risk: low |\n  status: todo\n\nmore\n";
  assert.equal(rewriteLogical(text, { list: true }, () => undefined), text);
  assert.equal(rewriteLogical(text, { list: true }, (r) => r.text), text, "the same text is no change");
  const out = rewriteLogical(text, { list: true }, (r) => (/^- prio:/.test(r.text) ? r.text.replace("todo", "done") : undefined));
  assert.equal(out, "# T\n\n- prio: P1 | risk: low | status: done\n\nmore\n");
  const crlf = text.replace(/\n/g, "\r\n");
  assert.equal(rewriteLogical(crlf, { list: true }, (r) => (/^- prio:/.test(r.text) ? r.text.replace("todo", "done") : undefined)), out.replace(/\n/g, "\r\n"));
  // records split from one physical line: the line is written back as one line per record
  const joined = "Text. Quality: x\n";
  assert.equal(rewriteLogical(joined, { split: [/Quality:/] }, (r) => (/^Quality/.test(r.text) ? "Quality: y" : undefined)), "Text.\nQuality: y\n");
});

test("wrapped tasks.md: meta line, **Why**, acceptance criteria and symbols parse as unwrapped", () => {
  const [a, b] = both("tasks.md");
  const pa = parseTasksMd(a, TASKS), pb = parseTasksMd(b, TASKS);
  assert.deepEqual(norm(pb), norm(pa));
  const t = pb.tasks[0];
  assert.deepEqual([t.status, t.kind, t.amend, t.parseErrors], ["done", "switch", "FX-A1", []]);
  assert.match(t.why, /Cookie header \(FX-D2\)\.$/);
  assert.deepEqual(t.acs.map((x) => [x.id, x.done]), [["FX-T1.AC1", true], ["FX-T1.AC2", false]]);
  assert.deepEqual(t.symbols.map((s) => [s.ref, s.done, s.purpose]), [["Transport.request", true, "creates file; builds the one request, sends it with the shared client, hands the raw answer on"], ["Transport.__init__", false, "takes the shared client, base address and time limit"]]);
  assert.equal(pb.tasks[0].line, 3, "reported lines stay physical");
});

test("wrapped notes.md: a note's meta list (refs with its title) parses as unwrapped", () => {
  const [a, b] = both("notes.md");
  assert.deepEqual(norm(parseNotes(b)), norm(parseNotes(a)));
  const n = parseNotes(b).notes[0];
  assert.deepEqual([n.status, n.refs, n.at], ["applied", ["FX-D2"], "2026-12-11"]);
  assert.match(n.refTitles["FX-D2"], /through its constructor$/);
  assert.match(n.resolved, /symbols and acceptance criteria$/);
});

test("wrapped spec delta: Quality:, Fit:, Rules:, Changed: joined onto the statement and a wrapped Reason: parse as unwrapped", () => {
  const [a, b] = both("spec.md");
  assert.deepEqual(norm(parseDelta(b, "x")), norm(parseDelta(a, "x")));
  const by = Object.fromEntries(parseDelta(b, "x").blocks.map((x) => [x.id, x]));
  assert.deepEqual([by["FX-R1"].quality, by["FX-R1"].rules], ["security", ["ACC-BR1"]]);
  assert.match(by["FX-R1"].statement, /to the account's email\.$/);
  assert.match(by["FX-R1"].fit, /could be reused by anyone$/);
  assert.match(by["ACC-R2"].changed, /longer lock after attacks$/);
  assert.equal(by["ACC-R2"].statement, "A registered user SHALL sign in with email and password.");
  assert.match(by["ACC-R3"].reason, /who knows the user$/);
  // a "Reason:" inside a rule's list item is prose, never split off
  const rule = "## ADDED Rules\n\n### Rule: FX-BR1 Lock\n\n- A lock ends after 15 minutes. Reason: the review asked for it.\n";
  assert.equal(parseDelta(rule, "x").blocks[0].reason ?? null, null);
});

test("wrapped glossary: an _Avoid_: joined onto the definition parses as unwrapped", () => {
  const [a, b] = both("glossary.md");
  assert.deepEqual(norm(parseGlossary(b, "x", { delta: true })), norm(parseGlossary(a, "x", { delta: true })));
  assert.deepEqual(parseGlossary(b, "x", { delta: true }).terms[0].avoid, ["token URL", "magic link", "recovery URL", "password link", "one-time link", "login link"]);
});

test("wrapped amend brief: header (refs with __init__, transition, next:) and _Rec:_ / _Assumed:_ joined onto the context", () => {
  const [a, b] = both("amend-brief.md");
  assert.match(b, /Transport\.\*\*init\*\*/, "prettier writes __init__ as **init**");
  const pa = parseBrief(a, "x"), pb = parseBrief(b, "x");
  assert.deepEqual(norm(pb), norm(pa));
  assert.deepEqual([pb.kind, pb.refs, pb.transition, pb.status, pb.round, pb.updated],
    ["amend", ["FX-D2", "FX-D3", "FX-R3", "FX-T1", "Transport.__init__", "Transport.request"], "branch", "open", 1, "2026-12-12"]);
  const q = Object.fromEntries(pb.questions.map((x) => [x.id, x]));
  assert.equal(q.Q1.recommended, "Y — FX-D2 is superseded by a new decision: the transport owns its client and closes it.");
  assert.equal(q.Q2.recommended, "1 — nothing is committed yet.");
  assert.equal(q.Q3.recommended, "Option 1, so an operator can change it without a release.");
  assert.match(q.Q3.body, /Option 1: a new setting .* Option 2: a constant/);
  assert.match(q.Q3.body, /_Assumed:_ the lock time is the same/);
});

test("wrapped plan brief: header with next: run into it, and the _Rec:_ that ends a _Disc:_", () => {
  const [a, b] = both("plan-brief.md");
  const pa = parseBrief(a, "x"), pb = parseBrief(b, "x");
  assert.deepEqual(norm(pb), norm(pa));
  assert.deepEqual([pb.status, pb.round, pb.updated], ["open", 2, "2026-12-12"]);
  const q = pb.questions[0];
  assert.deepEqual([q.discussed, q.recommended, q.carried], [true, "CSV only.", 2]);
  // a discussion keeps the marks it only quotes; a mark line is never split
  const one = "# Plan brief — feat-a\n\n> change: feat-a | key: FA | kind: plan | status: open | round: 1\n\n## Round 1\n\n### Q1 [R] Who?\n\n> admins\n\n→ recorded: FA-R1 → parked for design\n";
  assert.deepEqual(parseBrief(one, "x").questions[0].recorded, ["FA-R1 → parked for design"]);
  // a line a formatter starts with a mapping arrow of the prose above is prose, not a mark
  const arrow = "# Plan brief — feat-a\n\n> change: feat-a | key: FA | kind: plan | status: open | round: 1\n\n## Round 1\n\n### Q1 [R] Rename?\n\nThe values move to upper case (`topUp`\n→ `TOP_UP`). _Rec:_ yes.\n\n>\n";
  const qa = parseBrief(arrow, "x").questions[0];
  assert.deepEqual([qa.recorded, qa.recommended], [[], "yes."]);
});

test("blockHash (0.27) is wrap-stable; the 0.14.1 and ≤ 0.14.0 hashes of a block still match", () => {
  for (const [f, P] of [["spec.md", (t) => parseDelta(t, "x").blocks], ["glossary.md", (t) => parseGlossary(t, "x", { delta: true }).terms]]) {
    const [a, b] = both(f).map(P);
    assert.ok(a.length > 0 && a.length === b.length);
    a.forEach((x, i) => {
      assert.equal(blockHash(b[i].text), blockHash(x.text), `${f} ${x.id || x.term}: same hash wrapped and unwrapped`);
      assert.ok(hashMatches(lineBlockHash(x.text), x.text) && hashMatches(legacyBlockHash(x.text), x.text), "stored 0.14.1 / ≤ 0.14.0 hashes of the same text match");
    });
  }
  assert.equal(lineCanonicalBlock("a\n\nb"), "a\nb", "0.14.1 form: line breaks count");
  assert.equal(canonicalBlock("a\nb"), canonicalBlock("a b"));
  assert.equal(canonicalBlock("1. x\nExtensions: y"), canonicalBlock("1. x\n\nExtensions: y"), "a blank line alone changes nothing");
  assert.notEqual(blockHash("a b"), blockHash("a c"));
  // __x__ and **x** are the same strong emphasis (prettier writes **x**); code spans are left alone
  assert.equal(strongStars("X.__init__ and `__init__`"), "X.**init** and `__init__`", "CommonMark reads X.__init__ as strong emphasis too");
  assert.equal(strongStars("snake__case__x"), "snake__case__x", "intraword underscores are not emphasis");
  assert.equal(strongStars("a __b__ c `__d__`"), "a **b** c `__d__`");
  assert.equal(canonicalBlock("a __b__ c"), canonicalBlock("a **b** c"));
});

test("task hashes (0.27) are wrap-stable; the ≤ 0.26 hashes stay readable; tasks diff compares a pre-0.27 snapshot", () => {
  const [a, b] = both("tasks.md");
  const sa = setOf(a, parseTasksMd(a, TASKS)), sb = setOf(b, parseTasksMd(b, TASKS));
  assert.equal(sb.set, sa.set);
  assert.deepEqual([sb.tasks["FX-T1"].hash, sb.tasks["FX-T1"].loose], [sa.tasks["FX-T1"].hash, sa.tasks["FX-T1"].loose]);
  // the ≤ 0.26 hash of the same text (tasksHolds reads an `approved` part written before 0.27 with it)
  assert.ok(sa.tasks["FX-T1"].legacy.hash && sa.tasks["FX-T1"].legacy.hash !== sb.tasks["FX-T1"].legacy.hash, "line breaks counted before 0.27");
  assert.equal(JSON.stringify(sa.tasks).includes("legacy"), false, "the legacy hashes are not written to the snapshot");
  // a pre-0.27 snapshot (lines in the ≤ 0.26 form) of unchanged text: no change listed
  const sec = (t) => t.slice(t.indexOf("## FX-T1")).split("\n");
  const old = { "FX-T1": { ...sa.tasks["FX-T1"], lines: lineCanonTask(sec(a), "FX-T1"), hash: "sha-of-0.26" } };
  assert.deepEqual(diffSets(rehashed(old), rehashed(sb.tasks)), []);
  assert.deepEqual(canonTask(canonTask(sec(b), "FX-T1"), "FX-T1"), canonTask(sec(b), "FX-T1"), "canonTask is idempotent");
});

test("writers on wrapped files: synctags status/checkboxes and the brief header replace the whole logical line", () => {
  const [, b] = both("tasks.md");
  const out = rewriteTasksMd(b, { "FX-T1": { status: "verified", acDone: { "FX-T1.AC2": true }, symDone: { 2: true } } });
  const t = parseTasksMd(out, TASKS).tasks[0];
  assert.deepEqual([t.status, t.acs.map((x) => x.done), t.symbols.map((s) => s.done), t.parseErrors], ["verified", [true, true], [true, true], []]);
  assert.match(out, /^- prio: P0 .* \| kind: switch \| status: verified$/m, "the meta record is one line again");
  assert.equal(rewriteTasksMd(b, { "FX-T1": { status: "done" } }), b, "no change: the file stays as it is");
  const [, brief] = both("amend-brief.md");
  const put = putTasksList(brief.replace("kind: amend", "kind: tasks"), "## Tasks (1) — in build order\n\n| a |\n| --- |\n| x |", "abcdef123456");
  const pp = parseBrief(put, "x");
  assert.deepEqual([pp.set, pp.status, pp.updated, pp.transition], ["abcdef123456", "open", "2026-12-12", "branch"]);
  assert.match(put, /^> next: answer the `>` lines, then run \/hitl:design feat-x amend$/m, "next: stays its own line");
  const q = pp.questions.find((x) => x.id === "Q3");
  const done = parseBrief(markApproved(put, q, "2026-12-31"), "x");
  assert.deepEqual([done.status, done.updated, done.set, done.refs.length], ["done", "2026-12-31", "abcdef123456", 6]);
});

// 0.28: prettier may wrap a header meta so that a continuation line starts with `|` (`> | round: 2 …`); in a header
// (quote given as a test) that line is still part of the meta, while a quoted table row stays a table when hashing
test("a header meta continuation that starts with `> |` stays part of the header (status, round, updated)", () => {
  const id = "feat-" + "x".repeat(58);
  const text = `# Tasks brief — ${id}\n\n> change: ${id} | key: FDAG | kind: tasks | set: 1234567890ab\n> | status: open | round: 2 | updated: 2026-12-12 next: run /hitl:tasks\n> ${id}\n\n## Round 2\n\n## Approve? (needs its own Y)\n\n> Y\n`;
  const recs = logicalLines(text, { quote: (t) => /^>\s*change\s*:/.test(t) });
  assert.match(recs.find((r) => r.kind === "quote").text, /\| round: 2 \| updated: 2026-12-12 next: run \/hitl:tasks feat-x+$/, "one header record");
  const b = parseBrief(text, "x");
  assert.deepEqual([b.status, b.round, b.updated, b.set], ["open", 2, "2026-12-12", "1234567890ab"]);
  const q = b.questions.find((x) => x.ownY === "approve");
  const out = markApproved(text, q, "2026-12-31");
  const done = parseBrief(out, "x");
  assert.deepEqual([done.status, done.round, done.updated], ["done", 2, "2026-12-31"]);
  assert.match(out, /^> change: .* \| status: done \| round: 2 \| updated: 2026-12-31$/m, "the header is one line again");
  // hashing reads quotes with `quote: true`: a quoted table row is not joined onto the line above
  const tbl = logicalLines("> a note\n> | a | b |\n> | - | - |\n", { quote: true });
  assert.deepEqual(tbl.map((r) => r.kind), ["quote", "quote", "quote", "blank"]);
});

// 0.28: a mark or `_Disc:_` written right under a `>` answer (no blank line) is merged into the answer by prettier;
// parseBrief cuts it off again (tests/unit/brief-merged.test.mjs has the unit cases)
test("wrapped brief with marks merged into the answers parses as the plain one", () => {
  const [a, b] = both("merged-marks-brief.md");
  const view = (t) => { const x = parseBrief(t, "x/plan-brief.md");
    return { counts: x.counts, rounds: x.rounds.map((r) => [r.n, r.done]),
      qs: x.questions.map((q) => [q.id, q.answer.replace(/\s+/g, " "), q.kind, q.recorded, q.discussed, q.recommended, q.carried, q.pending]) }; };
  assert.deepEqual(view(b), view(a));
  assert.deepEqual(view(b).qs.find((q) => q[0] === "Q3"), ["Q3", "Y", "accept", ["FX-R3"], false, null, null, false]);
});

// 0.28: proposal.md / design.md: the `> change:` meta and the Deferred / Open questions / Contracts items as logical lines
test("wrapped proposal and design: meta (updated, before), deferred, forced and contract boundary parse as unwrapped", () => {
  const strip = (d) => { const x = { ...d }; delete x.items; delete x.file; delete x.sections; return JSON.parse(JSON.stringify(x, (k, v) => (k === "line" ? undefined : v))); };
  const [pa, pb] = both("proposal.md");
  const A = parseProposal(pa, "proposal.md"), B = parseProposal(pb, "proposal.md");
  assert.deepEqual(strip(B), strip(A));
  assert.deepEqual([B.updated, B.before, B.deferred[0].slice(-27), B.forced], ["2026-12-12", ["feat-password-reset", "feat-export-csv"],
    "grace period ends and keep.", ["Should the grace period be configurable per tenant or fixed for everyone across all tenants for the first release? 💡 Forced: fixed 30 days"]]);
  // a wrap that puts `| before:` at the start of a `>` line (a long change id)
  const C = parseProposal(pa.replace(" | before: feat-password-reset", "\n> | before: feat-password-reset"), "proposal.md");
  assert.deepEqual([C.status, C.updated, C.before], ["approved", "2026-12-12", ["feat-password-reset", "feat-export-csv"]]);
  const [da, db] = both("design.md");
  const D = parseDesign(da, "design.md"), E = parseDesign(db, "design.md");
  assert.deepEqual([E.status, E.updated, E.contracts.map((c) => c.boundary)], [D.status, D.updated, D.contracts.map((c) => c.boundary)]);
  assert.match(E.contracts[0].boundary, /including the grace period$/);
});

// 0.28.1: prettier writes hitl's labels as `\_Rec:_` or `*Rec:*` when a lone `_` stands in the same paragraph
test("unescapeKeys: escaped or star-style labels back to _Label:_; code spans, other text and line numbers kept", () => {
  const src = "A % or _ in it.\n\\_Rec:_ allow it, a \\_ b\n*Assumed:* x\n> \\_Disc:_ y\n\\_Avoid_: star\n*Avoid*: glob\n_e.g. a _ b\\_\n`\\_Rec:_` and *not a label*\n**Why**: kept\n\\_ alone";
  assert.equal(unescapeKeys(src), "A % or _ in it.\n_Rec:_ allow it, a \\_ b\n_Assumed:_ x\n> _Disc:_ y\n_Avoid_: star\n_Avoid_: glob\n_e.g. a _ b_\n`\\_Rec:_` and *not a label*\n**Why**: kept\n\\_ alone");
  assert.equal(unescapeKeys(src).split("\n").length, src.split("\n").length);
  assert.equal(unescapeKeys("plain _Rec:_ text"), "plain _Rec:_ text");
});
