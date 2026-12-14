// 0.28 `hitl-index rehash` (lib/rehash.mjs): stored hashes taken before 0.27 (line breaks count) are rewritten to the
// 0.27 wrap-stable form only with a proof of the same content; a real edit keeps its old hash and is reported as before.
// The project is the spec-app fixture; "plain" = the text as hitl wrote it when the hash was stored, "wrapped" = the same
// text after a formatter reflowed it (sentences on one line, `__init__` → `**init**`).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cli } from "./notes.test.mjs";
import { parseLivingSpec, lineBlockHash, lineCanonicalBlock, blockHash, hashMatches, canonicalBlock, wrapBlockHash, wrapCanonicalBlock } from "../../scripts/lib/specmd.mjs";
import { renderNotes, shortHash, changedSinceNoted, refHash, parseNotes } from "../../scripts/lib/notes.mjs";
import { h } from "../../scripts/lib/hash.mjs";
import { lineCanonTask, looseLines, setOf, taskSections, tasksHolds } from "../../scripts/lib/tasksbrief.mjs";
import { readActiveChanges, readLiving, effectiveView, findInView } from "../../scripts/lib/changes.mjs";
import { candidates, proveBlock, proveTask, rehash } from "../../scripts/lib/rehash.mjs";
import { readTasks } from "../../scripts/lib/tasksmd.mjs";

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/spec-app");
const CH = ".hitl/changes/feat-password-reset";
const LIVING = ".hitl/specs/accounts/spec.md";
const OLD_STMT = "When a registered user enters their email and password, the system SHALL sign them in.";
// as hitl wrote it: two sentences, a soft line break between them, a dunder name in prose
const PLAIN_STMT = `${OLD_STMT}\nThe session cookie is set once in __init__ of the session store.`;
// as prettier --prose-wrap always leaves it (here at width 60)
const WRAPPED_STMT = "When a registered user enters their email and password, the\nsystem SHALL sign them in. The session cookie is set once in\n**init** of the session store.";
// a requirement this change neither modifies nor removes (a note's base hashes the block of the change's effective view)
const R2 = "When a user with two-factor sign-in enabled enters a correct password, the system SHALL ask for a one-time code.";
const PLAIN_R2 = `${R2}\nThe code is made in __init__ of the code store.`;
const WRAPPED_R2 = "When a user with two-factor sign-in enabled enters a correct\npassword, the system SHALL ask for a one-time code. The code is\nmade in **init** of the code store.";
const PLAIN_WHY = "**Why**: single-use hashed token (PWR-D1).\nThe token is read once in __init__ of the service.";
const WRAPPED_WHY = "**Why**: single-use hashed token (PWR-D1). The token is read once\nin **init** of the service.";

const rd = (root, f) => fs.readFileSync(path.join(root, f), "utf8");
const wr = (root, f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
const sub = (root, f, a, b) => { const t = rd(root, f); assert.ok(t.includes(a), `${f} holds ${a.slice(0, 40)}`); wr(root, f, t.replace(a, b)); };
const block = (root, id) => parseLivingSpec(rd(root, LIVING), LIVING).blocks.find((b) => b.id === id);

/** spec-app with pre-0.27 hashes of the plain text in every store, then the files rewrapped (`wrap`) and/or edited. */
async function project({ wrap = true, edit = false, decisionBase = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-rehash-"));
  fs.cpSync(FIX, root, { recursive: true });
  sub(root, LIVING, OLD_STMT, PLAIN_STMT);
  sub(root, LIVING, R2, PLAIN_R2);
  sub(root, `${CH}/tasks.md`, "**Why**: single-use hashed token (PWR-D1)", PLAIN_WHY);
  // the stores, as 0.26 wrote them over the plain text
  const b = block(root, "LACC-R1");
  wr(root, `${CH}/.base.json`, JSON.stringify({ blocks: { "LACC-R1": lineBlockHash(b.livingText) }, schema: "hitl.spec-base/1" }, null, 2) + "\n");
  const base = { "TFA-R1": shortHash(lineCanonicalBlock(block(root, "TFA-R1").livingText)), ...(decisionBase ? { "PWR-D2": decisionBase } : {}) };
  wr(root, `${CH}/notes.md`, renderNotes("feat-password-reset", [{ id: "N-1", title: "Session length", kind: "spec", refs: Object.keys(base), refTitles: {}, status: "open",
    deferredTo: null, from: "user", at: "2026-11-01", acks: [], reason: null, resolved: null, text: "Say how long a session lasts.", meta: { base } }]));
  const sec = taskSections(rd(root, `${CH}/tasks.md`)).get("PWR-T1");
  const set = setOf(rd(root, `${CH}/tasks.md`));
  const approved = { at: "2026-11-01", mode: "loose", round: 1, set: "000000000000", tasks: Object.fromEntries(Object.keys(set.tasks).map((id) => [id, set.tasks[id].loose])) };
  approved.tasks["PWR-T1"] = h(looseLines(lineCanonTask(sec, "PWR-T1")).join("\n"));
  wr(root, `${CH}/.tasks-round.json`, JSON.stringify({ schema: "hitl.tasks-round/1", target: "feat-password-reset", round: 1, at: "2026-11-01", set: set.set, tasks: set.tasks, approved }, null, 2) + "\n");
  // an open update round of the tasks brief: tasksHolds compares the approved part
  wr(root, `${CH}/tasks-brief.md`, "# Tasks brief — feat-password-reset\n\n> change: feat-password-reset | key: PWR | kind: tasks | set: — | status: open | round: 2 | updated: 2026-11-02\n\n## Approve? (needs its own Y)\n\n>\n");
  if (wrap) { sub(root, LIVING, PLAIN_STMT, WRAPPED_STMT); sub(root, LIVING, PLAIN_R2, WRAPPED_R2); sub(root, `${CH}/tasks.md`, PLAIN_WHY, WRAPPED_WHY); }
  if (edit) { sub(root, LIVING, "set once in", "set twice in"); sub(root, LIVING, "made in", "sent in"); sub(root, `${CH}/tasks.md`, "read once", "read twice"); }
  return root;
}

/** The three reports a stale hash falsifies: merge base check, the note apply guard, the update hold. */
async function reports(root) {
  const ch = (await readActiveChanges(root)).find((c) => c.id === "feat-password-reset");
  const living = await readLiving(root);
  const lb = block(root, "LACC-R1");
  const notes = rd(root, `${CH}/notes.md`);
  const meta = JSON.parse(/<!-- hitl (\{.*\}) -->/.exec(notes)[1]);
  const g = changedSinceNoted({ kind: "spec", refs: Object.keys(meta.base), meta }, { view: effectiveView(living, ch), findInView, design: ch.design });
  const tasks = (await readTasks(root)).filter((t) => t.change === "feat-password-reset");
  const holds = await tasksHolds(root, tasks, null);
  return { baseChanged: !hashMatches(ch.base["LACC-R1"], lb.livingText), noteChanged: g.changed, held: Object.keys(holds).sort() };
}

test("candidates: as is, one logical line per line, sentence breaks, `**x**` back to `__x__`", () => {
  const ys = [...candidates("A b. C d\ne **init** f.\n", { paragraphs: true })].map((y) => y.text);
  assert.ok(ys.includes("A b. C d\ne **init** f.\n"), "as is");
  assert.ok(ys.includes("A b. C d e **init** f.\n"), "unwrapped");
  assert.ok(ys.includes("A b.\nC d e __init__ f.\n"), "sentence breaks + __x__");
});

test("proof: the old hash of a rewrapped block is proven; one changed word is not", () => {
  const plain = `### Requirement: X-R1 A\n${PLAIN_STMT}\nRules: X-BR1`;
  const wrapped = `### Requirement: X-R1 A\n${WRAPPED_STMT} Rules: X-BR1`;
  assert.equal(canonicalBlock(plain), canonicalBlock(wrapped), "0.27 reads them alike");
  assert.ok(!hashMatches(lineBlockHash(plain), wrapped), "0.27 alone does not accept the old hash");
  assert.deepEqual(proveBlock(lineBlockHash(plain), wrapped), { form: "0.14.1–0.26", via: "sentence breaks + __x__" });
  assert.equal(proveBlock(lineBlockHash(plain), wrapped.replace("once", "twice")), null);
});

test("rehash: after a rewrap the false reports go; a second run is a no-op; --dry-run writes nothing", async () => {
  const root = await project();
  assert.deepEqual(await reports(root), { baseChanged: true, noteChanged: ["TFA-R1"], held: ["PWR-T1"] }, "the false reports before");
  const before = ["/.base.json", "/notes.md", "/.tasks-round.json"].map((f) => rd(root, CH + f));
  const dry = await rehash(root, { dryRun: true });
  assert.deepEqual([dry.counts.rehashed, dry.written], [3, []]);
  assert.deepEqual(["/.base.json", "/notes.md", "/.tasks-round.json"].map((f) => rd(root, CH + f)), before, "dry run writes nothing");
  const r = await rehash(root);
  assert.deepEqual(r.items.filter((i) => i.status === "rehashed").map((i) => [i.store, i.ref]), [["base", "LACC-R1"], ["note", "N-1 TFA-R1"], ["tasks", "PWR-T1"]]);
  assert.deepEqual(await reports(root), { baseChanged: false, noteChanged: [], held: [] }, "no false report after");
  const lb = block(root, "LACC-R1");
  assert.equal(JSON.parse(rd(root, `${CH}/.base.json`)).blocks["LACC-R1"], blockHash(lb.livingText), "the 0.27 hash");
  const snap = JSON.parse(rd(root, `${CH}/.tasks-round.json`));
  assert.equal(snap.approved.set, setOf(rd(root, `${CH}/tasks.md`)).set, "every task proven: the approved set id follows");
  assert.equal(rd(root, `${CH}/notes.md`).replace(/"TFA-R1":"[0-9a-f]+"/, ""), before[1].replace(/"TFA-R1":"[0-9a-f]+"/, ""), "notes.md: only the hash changed");
  const again = await rehash(root);
  assert.deepEqual([again.counts.rehashed, again.written], [0, []]);
});

test("rehash never blesses a real edit: rewrapped and edited, the old hashes stay and every report stays", async () => {
  const root = await project({ edit: true });
  const r = await rehash(root);
  assert.equal(r.counts.rehashed, 0);
  assert.deepEqual(r.items.filter((i) => i.status === "changed").map((i) => i.ref), ["LACC-R1", "N-1 TFA-R1", "PWR-T1"]);
  assert.deepEqual(await reports(root), { baseChanged: true, noteChanged: ["TFA-R1"], held: ["PWR-T1"] });
});

test("rehash: a text not rewrapped gets the 0.27 hash too; a decision ref is never rewritten; approved set kept when a task is unproven", async () => {
  const root = await project({ wrap: false, decisionBase: "000000000000" });
  sub(root, `${CH}/tasks.md`, "## PWR-T2 Set a new password", "## PWR-T2 Set a brand new password");
  const r = await rehash(root);
  const by = Object.fromEntries(r.items.map((i) => [i.ref, i]));
  assert.equal(by["LACC-R1"].status, "rehashed"); assert.equal(by["LACC-R1"].via, "as is");
  assert.deepEqual([by["N-1 PWR-D2"].status, by["N-1 PWR-D2"].why], ["changed", "decision"]);
  assert.equal(by["PWR-T2"].status, "changed");
  assert.equal(JSON.parse(rd(root, `${CH}/.tasks-round.json`)).approved.set, "000000000000", "a task is unproven: the set id stays");
  const meta = JSON.parse(/<!-- hitl (\{.*\}) -->/.exec(rd(root, `${CH}/notes.md`))[1]);
  assert.equal(meta.base["PWR-D2"], "000000000000");
  const ch = (await readActiveChanges(root)).find((c) => c.id === "feat-password-reset");
  assert.equal(by["N-1 TFA-R1"].status, "rehashed");
  assert.equal(meta.base["TFA-R1"], refHash("TFA-R1", { view: effectiveView(await readLiving(root), ch), findInView, design: ch.design }));
});

// 0.28.1: the current form drops markdown backslash escapes; hashes 0.27–0.28.0 took over escaped text match as they are
// (hashMatches, tasksHolds, the note guard) and rehash rewrites them; a ≤ 0.26 hash of the text before prettier escaped it
// is proven with the escapes dropped
const ESC = " It holds a % or \\_ in the value."; // as prettier writes "a % or _ in the value" (a lone underscore)
async function escProject(store) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-rehash-esc-"));
  fs.cpSync(FIX, root, { recursive: true });
  sub(root, LIVING, OLD_STMT, PLAIN_STMT + ESC);
  sub(root, LIVING, R2, PLAIN_R2 + ESC); // TFA-R1: a block this change does not touch (a note hashes the effective view)
  sub(root, LIVING, "- THEN they are asked for a one-time code", "- THEN they are asked for a one-time code (a % or \\_ in it)");
  sub(root, `${CH}/tasks.md`, "**Why**: single-use hashed token (PWR-D1)", PLAIN_WHY + ESC);
  sub(root, `${CH}/design.md`, "Normalise emails to lower case at the boundary", "Normalise emails (a % or \\_ in them) to lower case");
  const ch = (await readActiveChanges(root)).find((c) => c.id === "feat-password-reset");
  const ctx = { view: effectiveView(await readLiving(root), ch), findInView, design: ch.design };
  const lb = block(root, "LACC-R1"), tb = block(root, "TFA-R1");
  const sec = taskSections(rd(root, `${CH}/tasks.md`)).get("PWR-T1");
  const set = setOf(rd(root, `${CH}/tasks.md`));
  const st = store({ lb, tb, sec, set, ctx });
  wr(root, `${CH}/.base.json`, JSON.stringify({ blocks: { "LACC-R1": st.base }, schema: "hitl.spec-base/1" }, null, 2) + "\n");
  wr(root, `${CH}/notes.md`, renderNotes("feat-password-reset", [{ id: "N-1", title: "Session length", kind: "spec", refs: Object.keys(st.note), refTitles: {}, status: "open",
    deferredTo: null, from: "user", at: "2026-11-01", acks: [], reason: null, resolved: null, text: "Say how long a session lasts.", meta: { base: st.note } }]));
  const approved = { at: "2026-11-01", mode: "loose", round: 1, set: "000000000000", tasks: Object.fromEntries(Object.keys(set.tasks).map((id) => [id, set.tasks[id].loose])) };
  approved.tasks["PWR-T1"] = st.task;
  wr(root, `${CH}/.tasks-round.json`, JSON.stringify({ schema: "hitl.tasks-round/1", target: "feat-password-reset", round: 1, at: "2026-11-01", set: set.set, tasks: set.tasks, approved }, null, 2) + "\n");
  wr(root, `${CH}/tasks-brief.md`, "# Tasks brief — feat-password-reset\n\n> change: feat-password-reset | key: PWR | kind: tasks | set: — | status: open | round: 2 | updated: 2026-11-02\n\n## Approve? (needs its own Y)\n\n>\n");
  return { root, ctx };
}

test("0.28.1 rehash: hashes 0.27–0.28.0 took over escaped text are accepted as they are and rewritten (base, note refs incl. scenario and decision, tasks)", async () => {
  const { root, ctx } = await escProject(({ lb, tb, sec, set, ctx }) => ({
    base: wrapBlockHash(lb.livingText),
    note: { "TFA-R1": shortHash(wrapCanonicalBlock(tb.text)), "TFA-R1.S1": refHash("TFA-R1.S1", ctx, { wrap: true }), "PWR-D2": refHash("PWR-D2", ctx, { wrap: true }) },
    task: set.tasks["PWR-T1"].wrap.loose,
  }));
  for (const ref of ["TFA-R1", "TFA-R1.S1", "PWR-D2"]) assert.notEqual(refHash(ref, ctx), refHash(ref, ctx, { wrap: true }), `${ref}: escapes counted before 0.28.1`);
  assert.deepEqual(await reports(root), { baseChanged: false, noteChanged: [], held: [] }, "no false report: the old form is still accepted");
  const r = await rehash(root);
  const by = Object.fromEntries(r.items.map((i) => [i.ref, i]));
  assert.deepEqual(["LACC-R1", "N-1 TFA-R1", "N-1 TFA-R1.S1", "N-1 PWR-D2", "PWR-T1"].map((k) => [k, by[k]?.status, by[k]?.form]),
    [["LACC-R1", "rehashed", "0.27–0.28.0"], ["N-1 TFA-R1", "rehashed", "0.27–0.28.0"], ["N-1 TFA-R1.S1", "rehashed", "≤ 0.28.0"], ["N-1 PWR-D2", "rehashed", "≤ 0.28.0"], ["PWR-T1", "rehashed", "0.27–0.28.0"]]);
  assert.equal(JSON.parse(rd(root, `${CH}/.base.json`)).blocks["LACC-R1"], blockHash(block(root, "LACC-R1").livingText));
  const meta = parseNotes(rd(root, `${CH}/notes.md`)).notes[0].meta;
  assert.deepEqual(meta.base, { "TFA-R1": refHash("TFA-R1", ctx), "TFA-R1.S1": refHash("TFA-R1.S1", ctx), "PWR-D2": refHash("PWR-D2", ctx) });
  assert.deepEqual(await reports(root), { baseChanged: false, noteChanged: [], held: [] });
  assert.equal((await rehash(root)).counts.rehashed, 0, "a second run is a no-op");
});

test("0.28.1 rehash: a ≤ 0.26 hash of the text before prettier escaped it is proven with the escapes dropped; a real edit is not", async () => {
  const unesc = (t) => t.replace(/\\_/g, "_");
  const { root } = await escProject(({ lb, tb, sec }) => ({
    base: lineBlockHash(unesc(lb.livingText)), note: { "TFA-R1": shortHash(lineCanonicalBlock(unesc(tb.text))) },
    task: h(looseLines(lineCanonTask(sec.map(unesc), "PWR-T1")).join("\n")),
  }));
  assert.deepEqual(await reports(root), { baseChanged: true, noteChanged: ["TFA-R1"], held: ["PWR-T1"] }, "line breaks count in the ≤ 0.26 form");
  assert.deepEqual(proveBlock(lineBlockHash(unesc(block(root, "LACC-R1").livingText)), block(root, "LACC-R1").livingText), { form: "0.14.1–0.26", via: "as is + escapes dropped" });
  const sec = taskSections(rd(root, `${CH}/tasks.md`)).get("PWR-T1");
  assert.equal(proveTask(h(looseLines(lineCanonTask(sec.map(unesc), "PWR-T1")).join("\n")), sec, "PWR-T1", true)?.via, "as is + escapes dropped");
  assert.equal(proveBlock(lineBlockHash(unesc(block(root, "LACC-R1").livingText)), block(root, "LACC-R1").livingText.replace("value", "values")), null);
  const r = await rehash(root);
  assert.equal(r.counts.rehashed, 3);
  assert.deepEqual(await reports(root), { baseChanged: false, noteChanged: [], held: [] });
});

test("hitl-index rehash: chat lines, --json, and the marker the SessionStart hook reads", async () => {
  const root = await project();
  const d = cli(root, "rehash", "--dry-run");
  assert.equal(d.code, 0);
  assert.match(d.out, /^→ \.hitl\/changes\/feat-password-reset\/\.base\.json LACC-R1 — 0\.14\.1–0\.26 hash of the same text \(sentence breaks \+ __x__\): to rewrite$/m);
  assert.match(d.out, /^_Rehash:_ 3 to rewrite · \d+ current · 0 kept \(content differs\) · 0 kept \(gone\) · dry run, nothing written$/m);
  assert.ok(!fs.existsSync(path.join(root, ".hitl/index/rehash.json")), "no marker while something is left to rewrite");
  const j = cli(root, "rehash", "--json").json();
  assert.deepEqual([j.schema, j.counts.rehashed, j.written.length], ["hitl.rehash/1", 3, 3]);
  assert.ok(fs.existsSync(path.join(root, ".hitl/index/rehash.json")), "marker written");
  const hook = (await import("node:child_process")).spawnSync(process.execPath, [path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/hooks/session-start.mjs")],
    { input: JSON.stringify({ cwd: root, session_id: "t", hook_event_name: "SessionStart", source: "startup" }), encoding: "utf8", timeout: 30000 });
  assert.doesNotMatch(hook.stdout, /hitl-index rehash/);
  fs.rmSync(path.join(root, ".hitl/index/rehash.json"));
  const fresh = await project();
  const hook2 = (await import("node:child_process")).spawnSync(process.execPath, [path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/hooks/session-start.mjs")],
    { input: JSON.stringify({ cwd: fresh, session_id: "t", hook_event_name: "SessionStart", source: "startup" }), encoding: "utf8", timeout: 30000 });
  assert.match(hook2.stdout, /⚠️ HITL: 3 stored hash\(es\) predate 0\.28\.1 and their files were reformatted — run hitl-index rehash/);
});
