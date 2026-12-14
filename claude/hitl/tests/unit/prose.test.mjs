// 0.26 reader review: the region a run wrote (lib/prose.mjs proseRegion), the guard over the main session's clarity
// edits (guardText) and `hitl-index prose snapshot|guard` (config readerReview, restore on failure, base for the next run).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { changedLines, proseRegion, toRanges, fromRanges, promptRanges, guardText, lineTokens, docCounts, addIdTitles, stripIdTitles, collectTitles,
  readerChunks } from "../../scripts/lib/prose.mjs";
import { DEFAULTS, loadConfig } from "../../scripts/lib/config.mjs";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = path.join(PLUGIN, "scripts/hitl-index.mjs");
const cli = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 30000 });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
};

const BRIEF = `# Design brief — feat-x

> change: feat-x | key: PWR | kind: design | status: open | round: 2 | updated: 2026-12-10

## Round 1 ✅

### Q1 [D] Where is the token stored?

_Rec:_ In the account store.

> Y

→ recorded: PWR-D1

## Round 2 — D: PWR-D1 settled · open: 2

Accept all recommendations of this round: >

### Q2 [D] How long does the link live?

The migration keeps the old rows for 30 days, so PWR-R2 is not affected.
_Rec:_ 30 minutes, the same result as before.

>

### Q3 [D] Who may resend?

_Rec:_ Only the owner, never support (\`ResetService.resend\`).

>
`;
const ln = (text, s) => text.split("\n").findIndex((l) => l.includes(s)) + 1;
const edit = (text, from, to) => { assert.ok(text.includes(from), from); return text.replace(from, to); };

test("changedLines: lines of the new text that the LCS does not match", () => {
  assert.deepEqual(changedLines("a\nb\nc", "a\nb\nc"), []);
  assert.deepEqual(changedLines("a\nb\nc", "a\nX\nb\nc\nd"), [2, 5]);
  assert.deepEqual(changedLines("a\nb\nc", "a\nB\nc"), [2]);
  assert.deepEqual(changedLines("", "x\ny"), [1, 2]);
});

test("proseRegion: a brief's last round without > lines; other files whole, or only the lines changed since the base", () => {
  const r = proseRegion(BRIEF, { brief: true });
  assert.equal(r[0], ln(BRIEF, "## Round 2"));
  assert.ok(r.includes(ln(BRIEF, "The migration keeps")));
  assert.ok(!r.includes(ln(BRIEF, "### Q1 [D]")), "round 1 is not re-read");
  assert.ok(!r.some((n) => /^\s*>/.test(BRIEF.split("\n")[n - 1])), "> lines are never checked");
  // with a base: also lines changed in earlier rounds (a _Disc:_ written this run)
  const withDisc = edit(BRIEF, "→ recorded: PWR-D1", "_Disc:_ the store keeps it.\n\n→ recorded: PWR-D1");
  const base = BRIEF;
  assert.ok(proseRegion(withDisc, { brief: true, base }).includes(ln(withDisc, "_Disc:_ the store")));
  // a design doc: everything at first, then only the new lines
  const doc = "# Design\n\n## Context\n\n- a fact (source: src/a.ts)\n";
  assert.deepEqual(proseRegion(doc), [1, 3, 5]);
  assert.deepEqual(proseRegion(doc + "- another fact\n", { base: doc }), [6]);
  assert.deepEqual(proseRegion(doc, { base: doc }), []);
  assert.equal(toRanges([3, 4, 5, 9, 10, 12]), "3-5,9-10,12");
  assert.deepEqual(fromRanges("3-5,9"), [3, 4, 5, 9]);
  assert.equal(promptRanges("a\n\nb\n> x\nc\nd", [1, 3, 5]), "1-5");
});

test("guardText: an in-line edit on a flagged line that keeps every token passes; applied/skipped per finding", () => {
  const after = edit(BRIEF, "The migration keeps", "The migration (the snake_case rename of stored fields) keeps");
  const findings = [
    { id: "P-1", line: ln(BRIEF, "The migration keeps"), quote: "The migration" },
    { id: "P-2", line: ln(BRIEF, "the same result"), quote: "the same result as before" },
  ];
  const g = guardText(BRIEF, after, { region: proseRegion(BRIEF, { brief: true }), findings });
  assert.equal(g.ok, true, JSON.stringify(g.errors));
  assert.deepEqual(g.findings, [{ id: "P-1", applied: true }, { id: "P-2", applied: false }]);
  assert.equal(g.counts.before.questions, 3);
  assert.equal(g.counts.before.recs, 3);
});

test("guardText: dropped tokens, negations, structure, lines, region, > lines, unflagged and oversized edits fail", () => {
  const region = proseRegion(BRIEF, { brief: true });
  const F = (s, q) => [{ id: "P-1", line: ln(BRIEF, s), quote: q }];
  const codes = (after, findings) => guardText(BRIEF, after, { region, findings }).errors.map((e) => e.code);
  // a number, an id, a code span, a negation lost
  assert.ok(codes(edit(BRIEF, "for 30 days", "for a month"), F("The migration", "The migration")).includes("PROSE_TOKEN_LOST"));
  assert.ok(codes(edit(BRIEF, "so PWR-R2 is not affected", "so the reset rule is not affected"), F("The migration", "PWR-R2")).includes("PROSE_TOKEN_LOST"));
  assert.ok(codes(edit(BRIEF, "(`ResetService.resend`)", "(the resend service)"), F("Only the owner", "the owner")).includes("PROSE_TOKEN_LOST"));
  assert.ok(codes(edit(BRIEF, "is not affected", "is affected, but later"), F("The migration", "The migration")).includes("PROSE_TOKEN_LOST"));
  assert.ok(codes(edit(BRIEF, "Only the owner, never support", "The owner, never support"), F("Only the owner", "the owner")).includes("PROSE_TOKEN_LOST"));
  // a new line, a changed heading level, a label removed
  assert.ok(codes(edit(BRIEF, "The migration keeps", "The migration\n\nkeeps"), F("The migration", "The migration")).includes("PROSE_BLOCKS"));
  assert.ok(codes(edit(BRIEF, "### Q2 [D] How long", "#### Q2 [D] How long"), F("### Q2", "How long")).includes("PROSE_SHAPE"));
  assert.ok(codes(edit(BRIEF, "_Rec:_ 30 minutes, the same", "30 minutes is the rec, the same"), F("the same result", "the same result")).some((c) => c === "PROSE_SHAPE" || c === "PROSE_TOKEN_LOST"));
  // outside the region (round 1), a > line, an unflagged line
  assert.ok(codes(edit(BRIEF, "_Rec:_ In the account store.", "_Rec:_ In the account store (users table)."), F("In the account store", "account store")).includes("PROSE_OUTSIDE"));
  assert.ok(guardText(BRIEF, BRIEF.replace("> Y", "> Yes"), { findings: [] }).errors.some((e) => e.code === "PROSE_ANSWER"));
  assert.ok(codes(edit(BRIEF, "Who may resend?", "Who may resend the link?"), F("The migration", "The migration")).includes("PROSE_UNFLAGGED"));
  // an edit in the same paragraph but far from the flagged phrase
  assert.ok(codes(edit(BRIEF, "the same result as before.", "the same result as before (the old flow)."), F("The migration", "The migration")).includes("PROSE_UNFLAGGED"));
  // an added number or boundary word must be copied from the file (0.26 A/B: "≤ 30 min" glossed as "younger than 30 minutes")
  assert.ok(codes(edit(BRIEF, "The migration keeps", "The migration (rows younger than 30 days) keeps"), F("The migration", "The migration")).includes("PROSE_NEW_CLAIM"));
  assert.ok(codes(edit(BRIEF, "The migration keeps", "The migration (run 2) keeps"), F("The migration", "The migration")).includes("PROSE_NEW_CLAIM"));
  assert.equal(guardText(BRIEF, edit(BRIEF, "The migration keeps", "The migration (30 minutes) keeps"), { region, findings: F("The migration", "The migration") }).ok, true, "copied from the file");
  assert.equal(guardText(BRIEF, edit(BRIEF, "The migration keeps", "The migration (the rename before the reset feature) keeps"), { region, findings: F("The migration", "The migration") }).ok, true, "a baseline word is fine");
  // a clause deleted, an essay added
  assert.ok(codes(edit(BRIEF, " keeps the old rows for 30 days, so PWR-R2", " 30 days PWR-R2"), F("The migration", "The migration")).includes("PROSE_SHRUNK"));
  assert.ok(codes(edit(BRIEF, "The migration keeps", `The migration (${"x".repeat(200)}) keeps`), F("The migration", "The migration")).includes("PROSE_GROWN"));
});

test("guardText: a hard-wrapped paragraph: the quote may span lines, and an edit may re-wrap it", () => {
  const doc = "# Proposal\n\n## Assumptions\n\n- Remember me ends with the reset link of the password reset\n  change.\n- Every account has an email.\n";
  const f = [{ id: "P-1", line: 5, quote: "the password reset change" }];
  const one = doc.replace("password reset\n  change.", "password reset\n  change (Password reset by email).");
  let g = guardText(doc, one, { region: proseRegion(doc), findings: f });
  assert.equal(g.ok, true, JSON.stringify(g.errors));
  assert.deepEqual(g.findings, [{ id: "P-1", applied: true }]);
  const rewrapped = doc.replace("reset link of the password reset\n  change.", "reset link of the\n  password reset change (Password reset by email).");
  assert.equal(guardText(doc, rewrapped, { region: proseRegion(doc), findings: f }).ok, true);
  // an unflagged item of the same list block is still an edit inside a flagged paragraph only when a finding is there
  g = guardText(doc, doc.replace("Every account has an email.", "Every account has a confirmed email."), { region: proseRegion(doc), findings: [] });
  assert.ok(g.errors.some((e) => e.code === "PROSE_UNFLAGGED"));
});

test("guardText: the 0.26 A/B case: a table row glossed with a restated limit fails, the copied one passes", () => {
  const doc = "| case | result |\n|---|---|\n| link older than 30 minutes | `Error(\"link expired\")` (PWR-BR1 row 3) |\n| link already used | `Error(\"link already used\")` (PWR-BR1 row 2) |\n";
  const f = [{ id: "P-1", line: 3, quote: "PWR-BR1 row 3" }, { id: "P-2", line: 4, quote: "PWR-BR1 row 2" }];
  const copied = doc.replace("(PWR-BR1 row 3)", "(PWR-BR1 row 3, link older than 30 minutes)");
  assert.equal(guardText(doc, copied, { findings: f }).ok, true);
  const restated = copied.replace("(PWR-BR1 row 2)", "(PWR-BR1 row 2, link younger than 30 minutes and already used)");
  assert.deepEqual(guardText(doc, restated, { findings: f }).errors.map((e) => e.code), ["PROSE_NEW_CLAIM"]);
  const titled = doc.replace("(PWR-BR1 row 2)", "(PWR-BR1 row 2, Reset link validity)");
  assert.equal(guardText(doc, titled, { findings: f }).ok, true);
});

test("lineTokens: Vietnamese negations and modals count; docCounts sees questions, _Rec:_ and spec blocks", () => {
  const t = lineTokens("Nhân viên hỗ trợ không được kích hoạt lại; chỉ Admin (FDCA-R4) trong 1 phút.");
  for (const k of ["w:không", "w:chỉ", "FDCA-R4", "1"]) assert.ok(t.get(k) >= 1, k);
  assert.ok((lineTokens("không").get("w:không") ?? 0) === 1);
  assert.ok(!lineTokens("khôngx").has("w:không"), "a word boundary for letters with diacritics");
  const c = docCounts("### Requirement: PWR-R1 A\n\n#### Scenario: PWR-R1.S1 B\n\n### Q3 [R] x\n\n_Rec:_ y\n");
  assert.deepEqual([c.requirements, c.scenarios, c.questions, c.recs], [1, 1, 1, 1]);
});

test("config: readerReview defaults to true; an old config without the key gets the default; change --json shows it", async () => {
  assert.equal(DEFAULTS.readerReview, true);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-prose-cfg-"));
  fs.mkdirSync(path.join(root, ".hitl"), { recursive: true });
  fs.writeFileSync(path.join(root, ".hitl/hitl.config.json"), `{"schema":"hitl.config/1","stopGate":true}`);
  assert.equal((await loadConfig(root)).readerReview, true);
  assert.equal(cli(root, "change", "--json").json().readerReview, true);
  fs.writeFileSync(path.join(root, ".hitl/hitl.config.json"), `{"schema":"hitl.config/1","readerReview":false}`);
  assert.equal((await loadConfig(root)).readerReview, false);
  assert.equal(cli(root, "change", "--json").json().readerReview, false);
});

test("hitl-index prose snapshot|guard: prompt, restore on a failed guard, the base narrows the next region, off by config", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-prose-"));
  fs.cpSync(path.join(PLUGIN, "tests/fixtures/spec-app"), root, { recursive: true });
  const ch = ".hitl/changes/feat-password-reset";
  fs.writeFileSync(path.join(root, ".hitl/hitl.config.json"), `{"schema":"hitl.config/1","readerReview":true}`);
  fs.writeFileSync(path.join(root, ch, "design-brief.md"), BRIEF);
  // usage
  assert.equal(cli(root, "prose", "snapshot", "feat-password-reset", "--json").code, 2);
  assert.equal(cli(root, "prose", "guard", "feat-none", "--json").json().ok, false);

  let s = cli(root, "prose", "snapshot", "feat-password-reset", "--kind", "design", "--json").json();
  assert.equal(s.enabled, true);
  assert.deepEqual(s.files.map((f) => f.path), [`${ch}/design-brief.md`, `${ch}/design.md`]);
  assert.match(s.prompt, /design-brief\.md — lines \d+-\d+/);
  assert.match(s.prompt, /design\.md — all lines/);
  assert.match(s.prompt, /Glossary \(may be missing\): \.hitl\/specs\/GLOSSARY\.md, \.hitl\/changes\/feat-password-reset\/glossary\.md/);
  assert.match(s.prompt, /Output: \.hitl\/\.inbox\/prose-review\.json/);
  assert.ok(fs.existsSync(path.join(root, ".hitl/.inbox/prose/feat-password-reset/design-brief.md.before.md")));

  // a good edit on a flagged phrase stays; a bad one (a number dropped) is restored
  const review = { schema: "hitl.prose-review/1", findings: [
    { id: "P-1", file: `${ch}/design-brief.md`, line: ln(BRIEF, "The migration keeps"), quote: "The migration", kind: "undefined-the", question: "Which migration?" },
    { id: "P-2", file: `${ch}/design-brief.md`, line: ln(BRIEF, "the same result"), quote: "the same result as before", kind: "no-baseline", question: "Same as what?" }] };
  fs.writeFileSync(path.join(root, ".hitl/.inbox/prose-review.json"), JSON.stringify(review));
  const good = edit(BRIEF, "The migration keeps", "The migration (the rename of stored fields) keeps");
  fs.writeFileSync(path.join(root, ch, "design-brief.md"), good);
  let g = cli(root, "prose", "guard", "feat-password-reset", "--json").json();
  assert.equal(g.ok, true, JSON.stringify(g.files));
  assert.deepEqual([g.findings, g.applied, g.skipped], [2, 1, 1]);
  assert.equal(fs.readFileSync(path.join(root, ch, "design-brief.md"), "utf8"), good);

  // next run: a new round; only it is read; a bad edit is restored
  const next = good + "\n## Round 3 — D: PWR-D1 settled · open: 1\n\n### Q4 [D] Which mail port?\n\n_Rec:_ The port from step 2, for 15 minutes.\n\n>\n";
  fs.writeFileSync(path.join(root, ch, "design-brief.md"), next);
  s = cli(root, "prose", "snapshot", "feat-password-reset", "--kind", "design", "--json").json();
  assert.deepEqual(s.files.map((f) => f.path), [`${ch}/design-brief.md`], "design.md unchanged since the base: not read again");
  assert.equal(s.files[0].lines, `${ln(next, "## Round 3")}-${ln(next, "_Rec:_ The port from step 2")}`);
  fs.writeFileSync(path.join(root, ".hitl/.inbox/prose-review.json"), JSON.stringify({ findings: [
    { id: "P-1", file: `${ch}/design-brief.md`, line: ln(next, "step 2"), quote: "step 2" }] }));
  fs.writeFileSync(path.join(root, ch, "design-brief.md"), edit(next, "The port from step 2, for 15 minutes", "The port from the mail step, for a quarter hour"));
  g = cli(root, "prose", "guard", "feat-password-reset", "--json").json();
  assert.equal(g.ok, false);
  assert.equal(g.files[0].restored, true);
  assert.match(g.line, /restored/);
  assert.equal(fs.readFileSync(path.join(root, ch, "design-brief.md"), "utf8"), next, "the snapshot is back");

  // config off: nothing is written
  fs.writeFileSync(path.join(root, ".hitl/hitl.config.json"), `{"schema":"hitl.config/1","readerReview":false}`);
  fs.rmSync(path.join(root, ".hitl/.inbox/prose"), { recursive: true, force: true });
  s = cli(root, "prose", "snapshot", "feat-password-reset", "--kind", "design", "--json").json();
  assert.equal(s.enabled, false);
  assert.ok(!fs.existsSync(path.join(root, ".hitl/.inbox/prose")));
});

test("addIdTitles: the first bare mention in prose gets its title; headings, tables, > lines, code and glossed ids do not", () => {
  const titles = new Map([["PWR-R1", "Reset password by email"], ["PWR-R2", "Set a new password"], ["PWR-D1", "Hash the reset token"],
    ["PWR-BR1", "Link lifetime"], ["RDSC-D3", "decision of change refactor-db-snake-case"]]);
  const text = [
    "### Q1 [D] Where? (PWR-R1, PWR-R2)", // 1 heading scope list: not a mention
    "",
    "PWR-R1 needs a token; see PWR-R1 again.", // 3 first mention → titled; second stays
    "| PWR-R2 | Set a new password |", // 4 table row: not edited
    "",
    "> PWR-D1 is fine", // 6 answer line
    "Store it as in `PWR-D1` and RDSC-D3.", // 7 code span skipped; RDSC-D3 titled
    "The link lifetime is fixed (PWR-BR1).", // 8 the sentence says what it is
    "PWR-D1 (hash) is already glossed.", // 9 a parenthesis follows
    "Both (PWR-R2, PWR-D1) apply.", // 10 PWR-R2 inside a parenthesis; PWR-D1 seen on 9
    "Unknown PWR-R9 stays.", // 11 no title known
  ];
  const src = text.join("\n");
  const r = addIdTitles(src, titles);
  const out = r.text.split("\n");
  assert.equal(out[0], text[0]);
  assert.equal(out[2], "PWR-R1 (Reset password by email) needs a token; see PWR-R1 again.");
  assert.equal(out[3], text[3]);
  assert.equal(out[5], text[5]);
  assert.equal(out[6], "Store it as in `PWR-D1` and RDSC-D3 (decision of change refactor-db-snake-case).");
  assert.equal(out[7], text[7]);
  assert.equal(out[8], text[8]);
  assert.equal(out[9], "Both (PWR-R2 (Set a new password), PWR-D1) apply.");
  assert.equal(out[10], text[10]);
  assert.deepEqual(r.added.map((a) => [a.line, a.id]), [[3, "PWR-R1"], [7, "RDSC-D3"], [10, "PWR-R2"]]);
  // only lines in the region are edited, but a mention outside it still counts as the first one
  const r2 = addIdTitles(src, titles, [7, 8, 9, 10, 11]);
  assert.deepEqual(r2.added.map((a) => a.id), ["RDSC-D3", "PWR-R2"]);
  // the list item that defines an id is not titled; a hyphenated word counts for "the sentence says what it is"
  assert.deepEqual(addIdTitles("- PWR-R1 Reset password by email, in 5 minutes.\n\nSee PWR-R1.", titles).added, []);
  assert.deepEqual(addIdTitles("Sign-in finds the account (LACC-R1).", new Map([["LACC-R1", "Sign in"]])).added, []);
  const r3 = addIdTitles("PWR-R1 first.\n\nPWR-R1 again.", titles, [3]);
  assert.deepEqual(r3.added, [], "first mention is on line 1, outside the region");
  // strip undoes exactly the CLI's titles; a title the session rewrote stays
  assert.equal(stripIdTitles(r.text, r.added), src);
  const touched = r.text.replace("(Reset password by email)", "(Reset the password by email)");
  assert.match(stripIdTitles(touched, r.added), /PWR-R1 \(Reset the password by email\)/);
  // 0.28.1: the post-edit hook formats .hitl/ markdown after the session's edit: a title a formatter rewrapped onto the
  // next line or escaped is still found (the occurrence nearest its line)
  const added = [{ line: 2, id: "PWR-R1", title: "Reset_password by email", ins: " (Reset_password by email)" }];
  assert.equal(stripIdTitles("Intro.\nSee PWR-R1 (Reset_password by email) now.", added), "Intro.\nSee PWR-R1 now.");
  assert.equal(stripIdTitles("Intro.\n\nNew line.\nSee PWR-R1 (Reset\\_password\n  by email) now.", added), "Intro.\n\nNew line.\nSee PWR-R1 now.");
  assert.equal(stripIdTitles("Far PWR-R1 (Reset_password by email).\n\n\n\n\nIntro.\nSee PWR-R1 (Reset_password\nby email).", [{ ...added[0], line: 9 }]),
    "Far PWR-R1 (Reset_password by email).\n\n\n\n\nIntro.\nSee PWR-R1.", "the nearest occurrence");
});

test("collectTitles: spec blocks and scenarios, MADR headings, short decisions, another change's decision, SC lines", async () => {
  const A = [".hitl", "archive", "2026-01-01-old-thing", "design.md"].join("/");
  const files = [
    { rel: ".hitl/changes/feat-x/specs/accounts/spec.md", text: "# Delta: accounts\n\n## ADDED Requirements\n\n### Requirement: PWR-R1 Reset password by email\n\nThe system shall send a link.\n\n#### Scenario: PWR-R1.S1 Known email receives a link\n\n- WHEN a user asks\n- THEN a link is sent\n" },
    { rel: ".hitl/changes/feat-x/proposal.md", text: "# Proposal\n\n## Success criteria\n\n- SC-1 Resets work.\n- SC-2 " + "x".repeat(100) + "\n" },
    { rel: A, text: "# Design\n\n## Decisions\n\n| id | decision | why | alternatives | cost if wrong | serves | status |\n|---|---|---|---|---|---|---|\n| OLD-D3 | " + "y".repeat(80) + " | w | a | c | — | accepted |\n| OLD-D4 | Keep it short | w | a | c | — | accepted |\n" },
  ];
  const t = await collectTitles(files, "feat-x");
  assert.equal(t.get("PWR-R1"), "Reset password by email");
  assert.equal(t.get("PWR-R1.S1"), "Known email receives a link");
  assert.equal(t.get("SC-1"), "Resets work");
  assert.equal(t.get("SC-2"), "success criterion in proposal.md");
  assert.equal(t.get("OLD-D3"), "decision of change old-thing");
  assert.equal(t.get("OLD-D4"), "Keep it short");
});

test("readerChunks: a long region is cut at ## / ### headings into reader parts of at most max lines; small files share one", () => {
  const lines = [];
  for (let q = 1; q <= 8; q++) { lines.push(`### Q${q} [D] Question ${q}?`, ""); for (let k = 0; k < 20; k++) lines.push(`Line ${k} of Q${q}.`); lines.push(""); }
  const text = lines.join("\n");
  const region = proseRegion(text, { brief: false });
  const chunks = readerChunks([{ path: "a.md", text, region }], 60);
  assert.ok(chunks.length >= 3, String(chunks.length));
  for (const c of chunks) {
    assert.equal(c.length, 1, "pieces of one file in one chunk are one entry");
    assert.ok(c[0].lines.length <= 60);
    assert.match(text.split("\n")[c[0].lines[0] - 1], /^### Q\d/, "each part starts at a heading");
  }
  assert.deepEqual(chunks.flatMap((c) => c[0].lines), region, "every checked line is in exactly one part");
  const small = readerChunks([{ path: "a.md", text: "x\ny", region: [1, 2] }, { path: "b.md", text: "z", region: [1] }], 60);
  assert.equal(small.length, 1);
  assert.deepEqual(small[0].map((p) => p.path), ["a.md", "b.md"]);
});

test("hitl-index prose: snapshot adds id titles and splits a long text among readers; guard accepts the titles and reads every review", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-prose-"));
  fs.cpSync(path.join(PLUGIN, "tests/fixtures/spec-app"), root, { recursive: true });
  const ch = ".hitl/changes/feat-password-reset";
  fs.writeFileSync(path.join(root, ".hitl/hitl.config.json"), `{"schema":"hitl.config/1","readerReview":true}`);
  // round 2 holds a bare PWR-R2; a long round 3 follows
  let long = BRIEF + "\n## Round 3 — open: 8\n\n";
  for (let q = 4; q <= 11; q++) { long += `### Q${q} [D] Question ${q}?\n\n`; for (let k = 0; k < 24; k++) long += `Fact ${k} about the reset flow of question ${q}.\n`; long += "\n>\n\n"; }
  fs.writeFileSync(path.join(root, ch, "design-brief.md"), long);
  const inbox = path.join(root, ".hitl/.inbox/prose/feat-password-reset");
  fs.mkdirSync(inbox, { recursive: true });
  fs.writeFileSync(path.join(inbox, "design-brief.md.base.md"), "");
  fs.copyFileSync(path.join(root, ch, "design.md"), path.join(inbox, "design.md.base.md"));
  const s = cli(root, "prose", "snapshot", "feat-password-reset", "--kind", "design", "--json").json();
  assert.equal(s.titles, 1);
  assert.deepEqual(s.files[0].titles.map((t) => [t.id, t.title]), [["PWR-R2", "Set a new password"]]);
  const titled = fs.readFileSync(path.join(root, ch, "design-brief.md"), "utf8");
  assert.match(titled, /so PWR-R2 \(Set a new password\) is not affected/);
  assert.equal(fs.readFileSync(path.join(inbox, "design-brief.md.before.md"), "utf8"), long, "the snapshot is the draft");
  assert.ok(s.prompts.length >= 2, `a long text gets several readers (${s.prompts.length})`);
  s.prompts.forEach((p, k) => assert.ok(p.endsWith(`Output: .hitl/.inbox/prose-review${k ? `-${k + 1}` : ""}.json`), p));
  assert.match(s.prompts[0], /Known to the reader \(context, never flag what they introduce\): \.hitl\/changes\/feat-password-reset\/proposal\.md/);
  assert.equal(s.prompt, s.prompts[0]);
  // the finding comes from the last reader's file; the session adds an appositive on its line
  const q9 = ln(titled, "Fact 3 about the reset flow of question 9.");
  fs.writeFileSync(path.join(root, `.hitl/.inbox/prose-review-${s.prompts.length}.json`), JSON.stringify({ findings: [
    { id: "P-1", file: `${ch}/design-brief.md`, line: q9, quote: "the reset flow", kind: "unknown-entity", question: "Which flow?" }] }));
  const good = titled.replace("Fact 3 about the reset flow of question 9.", "Fact 3 about the reset flow (`ResetService.request`) of question 9.");
  fs.writeFileSync(path.join(root, ch, "design-brief.md"), good);
  let g = cli(root, "prose", "guard", "feat-password-reset", "--json").json();
  assert.equal(g.ok, true, JSON.stringify(g.files));
  assert.deepEqual([g.titles, g.findings, g.applied], [1, 1, 1]);
  assert.match(g.line, /id titles 1/);
  // a failed guard restores the titled text, not the bare draft
  fs.writeFileSync(path.join(root, ch, "design-brief.md"), good.replace("Fact 3 about the reset flow (`ResetService.request`) of question 9.", "About the flow."));
  g = cli(root, "prose", "guard", "feat-password-reset", "--json").json();
  assert.equal(g.ok, false);
  assert.equal(fs.readFileSync(path.join(root, ch, "design-brief.md"), "utf8"), titled);
});
