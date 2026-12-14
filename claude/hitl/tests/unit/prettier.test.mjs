// 0.14.1 — the markdown files hitl writes stay the same under prettier (markdownlint style; many editors run it on
// save): templates and eval brief fixtures are prettier-clean, every hitl parser reads a prettier-formatted file the same
// (proposal, deltas, living specs, design, glossary, tasks, notes, briefs), tidyMarkdown() (the CLI writers' style) is
// what prettier would print, and files the CLI writes (living spec, glossary, notes) need no change.
// 0.27: the parse tests run twice — prettier's defaults (proseWrap preserve) and `--prose-wrap always --print-width 120`
// (the `*.md` override of real projects' .prettierrc), which wraps long lines and joins short ones.
// Skipped when prettier is not installed (PATH or ~/.local/share/nvim/mason/bin/prettier).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseProposal, parseDelta, parseLivingSpec, parseDesign, parseGlossary, canonicalBlock, blockHash } from "../../scripts/lib/specmd.mjs";
import { parseTasksMd } from "../../scripts/lib/tasksmd.mjs";
import { parseNotes } from "../../scripts/lib/notes.mjs";
import { parseBrief } from "../../scripts/lib/brief.mjs";
import { markApproved, approveQuestion, setOf } from "../../scripts/lib/tasksbrief.mjs";
import { tidyMarkdown } from "../../scripts/lib/mdstyle.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = path.join(ROOT, "scripts/hitl-index.mjs");
const PRETTIER = (() => {
  const onPath = spawnSync("sh", ["-c", "command -v prettier"], { encoding: "utf8" }).stdout.trim();
  const mason = path.join(os.homedir(), ".local/share/nvim/mason/bin/prettier");
  return onPath || (fs.existsSync(mason) ? mason : null);
})();
const skip = PRETTIER ? false : "prettier not found (PATH or ~/.local/share/nvim/mason/bin/prettier)";
const walk = (p) => (!fs.existsSync(p) ? [] : fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((x) => walk(path.join(p, x))) : [p]);
const mdUnder = (...dirs) => dirs.flatMap((d) => walk(path.join(ROOT, d))).filter((f) => f.endsWith(".md"));

// the prettier options of each parse run: defaults, and a project's wrap-always override
const STYLES = [{ name: "default", flags: [] }, { name: "--prose-wrap always --print-width 120", flags: ["--prose-wrap", "always", "--print-width", "120"] }];

/** Copy files into a temp dir (same relative paths), run prettier --write once, return {rel: [before, after]}. */
function formatted(files, flags = []) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-prettier-"));
  const rels = files.map((f) => path.relative(ROOT, f));
  for (const r of rels) { fs.mkdirSync(path.dirname(path.join(tmp, r)), { recursive: true }); fs.copyFileSync(path.join(ROOT, r), path.join(tmp, r)); }
  execFileSync(PRETTIER, ["--write", "--no-config", ...flags, "--ignore-path", "", ...rels], { cwd: tmp, stdio: "ignore" });
  return Object.fromEntries(rels.map((r) => [r, [fs.readFileSync(path.join(ROOT, r), "utf8"), fs.readFileSync(path.join(tmp, r), "utf8")]]));
}

const parserOf = (f) => {
  if (/-brief\.md$/.test(f)) return (t) => parseBrief(t, "x");
  if (/proposal\.md$/.test(f)) return (t) => parseProposal(t, "x");
  if (/(?:changes|archive)\/[^/]+\/specs\/.*spec\.md$/.test(f)) return (t) => parseDelta(t, "x");
  if (/specs\/[^/]+\/spec\.md$/.test(f)) return (t) => parseLivingSpec(t, "x");
  if (/design\.md$/.test(f)) return (t) => parseDesign(t, "x");
  if (/GLOSSARY\.md$/.test(f)) return (t) => parseGlossary(t, "x");
  if (/glossary\.md$/.test(f)) return (t) => parseGlossary(t, "x", { delta: true });
  if (/notes\.md$/.test(f)) return (t) => parseNotes(t);
  if (/tasks(?:\.md|\/[^/]+\.md)$/.test(f)) return (t) => parseTasksMd(t, "x");
  return null;
};
// line numbers move; text keeps its meaning (canonical form: blank lines, padding, emphasis style)
const DROP = new Set(["line", "lines", "n", "file", "purposeLine"]);
const norm = (v) => (Array.isArray(v) ? v.map(norm) : v && typeof v === "object"
  ? Object.fromEntries(Object.entries(v).filter(([k]) => !DROP.has(k)).map(([k, x]) => [k, k === "items" ? x.map((i) => i.code) : norm(x)]))
  : typeof v === "string" ? canonicalBlock(v) : v);

test("prettier --check: shared/templates/**/*.md and evals/fixtures/briefs/**/*.md are clean", { skip }, () => {
  const r = spawnSync(PRETTIER, ["--check", "--no-config", "shared/templates/**/*.md", "evals/fixtures/briefs/**/*.md"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

for (const style of STYLES) test(`every hitl parser reads a prettier-formatted fixture the same way (${style.name})`, { skip }, () => {
  const files = mdUnder("tests/fixtures", "evals/fixtures").filter((f) => /\/\.hitl\/|\/briefs\/|\/standards\//.test(f) && parserOf(f));
  assert.ok(files.length > 30, `found ${files.length} fixture files`);
  const out = formatted(files, style.flags);
  let changed = 0;
  for (const [rel, [a, b]] of Object.entries(out)) {
    if (a !== b) changed++;
    const p = parserOf(rel);
    assert.deepEqual(norm(p(b)), norm(p(a)), `${rel}: parse differs after prettier ${style.name}`);
  }
  assert.ok(changed > 10, "prettier changed the compact fixtures (so the comparison means something)");
});

for (const style of STYLES) test(`brief: marks written right under an answer (prettier pulls them into the blockquote) parse as marks (${style.name})`, { skip }, () => {
  const text = `# Plan brief — feat-a
> change: feat-a | key: FA | kind: plan | status: open | round: 2
## Round 1 ✅
### Q1 [R] Who?
> admins
> and accountants
→ recorded: FA-R1
### Q2 [R] Why?
> tại sao?
_Disc:_ Because it saves a day.
Option 1: CSV. Option 2: Excel.
_Rec:_ CSV only.
→ carried to Round 2
### Notes — anything the questions missed, or a change to an earlier answer
> Q1: also auditors
→ recorded: FA-R1 (changed)
## Close
### Approve the spec? (Y/n)
> Y
→ approved 2026-11-19
`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-prettier-"));
  const fmt = (t) => { fs.writeFileSync(path.join(tmp, "plan-brief.md"), t); execFileSync(PRETTIER, ["--write", "--no-config", ...style.flags, "plan-brief.md"], { cwd: tmp, stdio: "ignore" }); return fs.readFileSync(path.join(tmp, "plan-brief.md"), "utf8"); };
  if (style.flags.length) {
    // wrap-always joins a mark written right under an answer into the answer's paragraph (`> admins → recorded: …`);
    // 0.28: parseBrief cuts it off again. The documented form (a blank line before every mark) is read back too.
    assert.match(fmt(text), /^> admins and accountants → recorded: FA-R1$/m);
    assert.deepEqual(norm(parseBrief(fmt(text))), norm(parseBrief(text)));
    assert.deepEqual(norm(parseBrief(fmt(tidyMarkdown(text)))), norm(parseBrief(text)));
    return;
  }
  const after = fmt(text);
  assert.match(after, /^> → recorded: FA-R1$/m, "prettier rewrote the mark into the blockquote");
  assert.match(after, /^> _Disc:_ Because/m);
  const a = parseBrief(text), b = parseBrief(after);
  assert.deepEqual(norm(b), norm(a));
  const q = (x, id) => x.questions.find((y) => y.id === id);
  assert.deepEqual([q(b, "Q1").answer, q(b, "Q1").recorded], ["admins\nand accountants", ["FA-R1"]]);
  assert.deepEqual([q(b, "Q2").answer, q(b, "Q2").discussed, q(b, "Q2").carried, q(b, "Q2").recommended], ["tại sao?", true, 2, "CSV only."]);
  assert.deepEqual([b.rounds[0].notes.text, b.rounds[0].notes.marked], ["Q1: also auditors", true]);
  assert.deepEqual([b.close.answer, b.close.resolved], ["Y", "approved 2026-11-19"]);
  // the documented form (a blank line before every mark) is already prettier-clean
  const good = tidyMarkdown(text);
  assert.deepEqual(norm(parseBrief(good)), norm(a));
});

test("tidyMarkdown (the CLI writers' style) prints what prettier prints", { skip }, () => {
  const files = [...mdUnder("tests/fixtures/spec-app/.hitl", "tests/fixtures/legacy-ids/.hitl", "evals/fixtures/churn-app/.hitl", "evals/fixtures/lua-app/.hitl", "tests/fixtures/standards"),
    ...mdUnder("shared/templates")];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-tidy-"));
  const rels = files.map((f) => path.relative(ROOT, f));
  const tidy = {};
  for (const r of rels) { tidy[r] = tidyMarkdown(fs.readFileSync(path.join(ROOT, r), "utf8")); fs.mkdirSync(path.dirname(path.join(tmp, r)), { recursive: true }); fs.writeFileSync(path.join(tmp, r), tidy[r]); }
  execFileSync(PRETTIER, ["--write", "--no-config", "--ignore-path", "", ...rels], { cwd: tmp, stdio: "ignore" });
  for (const r of rels) assert.equal(fs.readFileSync(path.join(tmp, r), "utf8").replace(/\n+$/, ""), tidy[r].replace(/\n+$/, ""), `${r}: prettier changes tidyMarkdown output`);
});

test("files the CLI writes (living spec + glossary after merge, notes.md, the amend brief) are prettier-clean", { skip }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-prettier-"));
  fs.cpSync(path.join(ROOT, "tests/fixtures/spec-app"), root, { recursive: true });
  const cli = (...a) => execFileSync(process.execPath, [CLI, ...a], { cwd: root, encoding: "utf8" });
  cli("spec", "merge", "feat-password-reset", "--json");
  cli("note", "add", "--change", "feat-password-reset", "--kind", "spec", "--refs", "PWR-R1", "--text", "The link lasts 15 minutes.\n\nSecond paragraph.", "--json");
  // 0.17: the amend brief `amend start --write` creates (header, facts table, Affected list)
  cli("amend", "start", "feat-password-reset", "--from", "N-1", "--write", "--json");
  const files = [".hitl/specs/accounts/spec.md", ".hitl/specs/GLOSSARY.md", ".hitl/changes/feat-password-reset/notes.md", ".hitl/changes/feat-password-reset/amend-PWR-A1-brief.md"];
  const r = spawnSync(PRETTIER, ["--check", "--no-config", "--ignore-path", "", ...files], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

// 0.28: the brief `tasks approve` writes (blank line, `→ approved <date>`, header `status: done`) stays approved after a
// wrap-always prettier pass, also with a change id long enough to wrap the header meta
test("markApproved → prettier --prose-wrap always → parseBrief: still done, the mark still recorded", { skip }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-prettier-"));
  const fmt = (t) => { fs.writeFileSync(path.join(tmp, "tasks-brief.md"), t); execFileSync(PRETTIER, ["--write", "--no-config", ...STYLES[1].flags, "tasks-brief.md"], { cwd: tmp, stdio: "ignore" }); return fs.readFileSync(path.join(tmp, "tasks-brief.md"), "utf8"); };
  for (const id of ["feat-x", "feat-deactivate-account-with-a-grace-period-and-reactivation"]) {
    const text = `# Tasks brief — ${id}\n\n> change: ${id} | key: FX | kind: tasks | set: 1234567890ab | status: open | round: 2 | updated: 2026-12-12\n> next: read the list, change anything in Notes (or edit tasks.md directly), then Y at the end and run /hitl:tasks ${id}\n\n## Round 2\n\n## Tasks (1) — in build order\n\n| # | Task |\n| --- | --- |\n| 1 | FX-T1 |\n\n## Notes — change risk, order, prio, add/drop/merge tasks\n\n>\n\n## Approve? (needs its own Y)\n\n> Y\n`;
    const q = approveQuestion(parseBrief(text, "x/tasks-brief.md"));
    const out = fmt(markApproved(text, q, "2026-12-31"));
    const b = parseBrief(out, "x/tasks-brief.md");
    const a = b.questions.find((x) => x.ownY === "approve");
    assert.deepEqual([b.status, b.round, b.updated, b.set], ["done", 2, "2026-12-31", "1234567890ab"], id);
    assert.deepEqual([a.answer, a.kind, a.recorded], ["Y", "accept", ["approved 2026-12-31"]], id);
  }
});

// 0.28.1: a lone `_` or `*` in prose makes prettier add backslash escapes (`\\_`, `SyncOrder\\*Request`, `"\\*"`) and
// rewrite hitl labels after it (`\\_Rec:_`, `*Assumed:*`); the same rendering → the same parse, hashes and CLI answers
test("0.28.1: prettier's markdown escapes change no hash, parse or CLI answer (spec base, task set, note guard, brief labels)", { skip }, async () => {
  const { readActiveChanges, readLiving, effectiveView, findInView } = await import("../../scripts/lib/changes.mjs");
  const { changedSinceNoted } = await import("../../scripts/lib/notes.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-prettier-esc-"));
  fs.cpSync(path.join(ROOT, "tests/fixtures/spec-app"), root, { recursive: true });
  const CH = ".hitl/changes/feat-password-reset", LIVING = ".hitl/specs/accounts/spec.md";
  const rd = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const sub = (f, a, b) => { assert.ok(rd(f).includes(a), `${f}: ${a}`); fs.writeFileSync(path.join(root, f), rd(f).replace(a, b)); };
  const INJ = ' (a % or _ in the value; SyncOrder*Request; If-None-Match "*")';
  sub(LIVING, "the system SHALL sign them in.", `the system SHALL sign them in${INJ}.`);
  sub(LIVING, "the system SHALL ask for a one-time code.", `the system SHALL ask for a one-time code${INJ}.`);
  sub(`${CH}/tasks.md`, "Then sign-in works with it", `Then sign-in works with it${INJ}`);
  sub(`${CH}/design.md`, "Normalise emails to lower case at the boundary", "Normalise emails (a % or _ in them) to lower case");
  fs.copyFileSync(path.join(ROOT, "evals/fixtures/briefs/feat-password-reset/design-brief.md"), path.join(root, `${CH}/design-brief.md`));
  sub(`${CH}/design-brief.md`, "_Rec:_ no new runtime dependency", "A key may hold a % or _ sign.\n_Rec:_ no new runtime dependency");
  const cli = (...a) => JSON.parse(execFileSync(process.execPath, [CLI, ...a, "--json"], { cwd: root, encoding: "utf8" }));
  // stores taken over the text as hitl wrote it: the base, a note on TFA-R1 and PWR-D2, the tasks round snapshot
  cli("note", "add", "--change", "feat-password-reset", "--kind", "spec", "--refs", "TFA-R1,PWR-D2", "--text", "Check the code length.");
  fs.writeFileSync(path.join(root, `${CH}/.base.json`), JSON.stringify({ schema: "hitl.spec-base/1",
    blocks: Object.fromEntries(parseLivingSpec(rd(LIVING), LIVING).blocks.map((b) => [b.id, blockHash(b.livingText)])) }) + "\n");
  sub(`${CH}/tasks.md`, "> status: approved", "> status: draft");
  fs.writeFileSync(path.join(root, `${CH}/tasks-brief.md`), "# Tasks brief — feat-password-reset\n\n> change: feat-password-reset | key: PWR | kind: tasks | set: — | status: open | round: 1 | updated: 2026-12-14\n\n## Notes — change risk, order, prio, add/drop/merge tasks\n\n>\n\n## Approve? (needs its own Y)\n\n>\n");
  cli("tasks", "gate", "feat-password-reset", "--write");
  const answers = async () => {
    const ch = (await readActiveChanges(root)).find((c) => c.id === "feat-password-reset");
    const n = parseNotes(rd(`${CH}/notes.md`)).notes[0];
    const brief = parseBrief(rd(`${CH}/design-brief.md`), "x/design-brief.md");
    return {
      merge: cli("spec", "merge", "feat-password-reset", "--dry-run").conflicts.map((c) => c.code),
      note: changedSinceNoted(n, { view: effectiveView(await readLiving(root), ch), findInView, design: ch.design }).changed,
      set: setOf(rd(`${CH}/tasks.md`)).set,
      diff: cli("tasks", "diff", "feat-password-reset").lines,
      brief: [brief.questions.map((q) => [q.id, q.kind, canonicalBlock(q.recommended ?? "")]), brief.rounds.map((r) => r.acceptAllLine)],
    };
  };
  const before = await answers();
  assert.deepEqual([before.merge, before.note, before.diff], [[], [], []]);
  assert.ok(before.brief[0].some(([, , rec]) => rec.startsWith("no new runtime dependency")), "the Rec after the lone _ is read");
  const files = [LIVING, `${CH}/tasks.md`, `${CH}/design.md`, `${CH}/design-brief.md`, `${CH}/notes.md`];
  // each style formats the previous style's output: formatting twice is no edit either
  for (const flags of [[], ...STYLES.slice(1).map((x) => x.flags), ["--prose-wrap", "always", "--print-width", "80"]]) {
    execFileSync(PRETTIER, ["--write", "--no-config", ...flags, "--ignore-path", "", ...files], { cwd: root, stdio: "ignore" });
    assert.match(rd(LIVING) + rd(`${CH}/tasks.md`), /\\_|\\\*/, `${flags.join(" ")}: prettier added escapes`);
    assert.deepEqual(await answers(), before, flags.join(" ") || "default");
  }
});
