// 0.26 `hitl-index chat plan|design <id>`: the exact chat lines that end a plan or design run (round 1, a later round,
// Close), read from the brief and the spec tally, with readerReview on or off.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = path.join(PLUGIN, "scripts/hitl-index.mjs");
const cli = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 30000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const ID = "feat-password-reset";
const head = (kind, round) => `# ${kind === "plan" ? "Plan" : "Design"} brief — ${ID}\n\n> change: ${ID} | key: PWR | kind: ${kind} | status: open | round: ${round} | updated: 2026-12-10\n\n## Description\n\nReset by email.\n\n`;
const R1_OPEN = "## Round 1\n\n### Q1 [S] Who may reset?\n\n_e.g. \"any user\"_\n\n>\n\n### Q2 [R] How long does the link live?\n\n>\n\n### Notes — anything the questions missed, or a change to an earlier answer\n\n>\n";
const R1_DONE = "## Round 1 ✅\n\n### Q1 [S] Who may reset?\n\n> any user\n\n→ recorded: PWR-R1\n\n";
const R2 = "## Round 2 — Coverage: Scope ✅ · Rules ⚠️ (_Hot_ link lifetime)\n\nAccept all recommendations of this round: >\n\n### Q3 [R] _Hot_ Can a link be used twice?\n\n_Rec:_ No.\n\n>\n\n### Q4 [E] What if the email is unknown?\n\n_Rec:_ Show the same message.\n\n>\n\n### Notes — anything the questions missed, or a change to an earlier answer\n\n>\n";
const CLOSE = "\n## Close\n\nSummary.\n\n### Approve the spec? (Y/n) — then /hitl:design\n\n>\n";

function project(readerReview) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-chat-"));
  fs.cpSync(path.join(PLUGIN, "tests/fixtures/spec-app"), root, { recursive: true });
  fs.writeFileSync(path.join(root, ".hitl/hitl.config.json"), JSON.stringify({ schema: "hitl.config/1", readerReview }));
  return root;
}
const write = (root, kind, text) => fs.writeFileSync(path.join(root, ".hitl/changes", ID, `${kind}-brief.md`), text);

for (const readerReview of [false, true]) {
  test(`hitl-index chat (readerReview ${readerReview}): round 1, a later round with the CLI counts, Close`, () => {
    const root = project(readerReview);
    const counts = /_Counts:_ [^:]+: (.+)/.exec(cli(root, "spec", "validate", ID).out)?.[1];
    assert.ok(counts, "spec validate prints a _Counts:_ line");
    const plan = `.hitl/changes/${ID}/plan-brief.md`, design = `.hitl/changes/${ID}/design-brief.md`;

    write(root, "plan", head("plan", 1) + R1_OPEN);
    let r = cli(root, "chat", "plan", ID);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `Brief ready: ${plan} — answer in the file, then run /hitl:plan ${ID}\n`);

    write(root, "plan", head("plan", 2) + R1_DONE + R2);
    r = cli(root, "chat", "plan", ID);
    assert.equal(r.out, `✅ recorded: ${counts}\nRound 2: 2 questions in ${plan} (_Hot_ 1)\n`);
    const j = JSON.parse(cli(root, "chat", "plan", ID, "--json").out);
    assert.deepEqual([j.schema, j.state, j.lines.length], ["hitl.chat/1", "round", 2]);

    write(root, "plan", head("plan", 2) + R1_DONE + R2.replace(/>\n\n### Notes/, "> Y\n\n→ recorded: PWR-R2\n\n### Notes") + CLOSE);
    assert.equal(cli(root, "chat", "plan", ID).out, `${plan}: ready to approve — answer the Close section, then /hitl:plan ${ID}\n`);

    write(root, "design", head("design", 1) + R1_OPEN);
    assert.equal(cli(root, "chat", "design", ID).out, `Design brief ready: ${design} — answer, then /hitl:design ${ID}\n`);
    write(root, "design", head("design", 2) + R1_DONE + R2);
    assert.equal(cli(root, "chat", "design", ID).out, `✅ recorded: ${counts}\nRound 2: 2 questions in ${design}\n`, "design rounds carry no _Hot_");
  });
}

test("hitl-index chat: usage errors and a missing brief", () => {
  const root = project(false);
  assert.equal(cli(root, "chat", "tasks", ID).code, 2);
  assert.equal(cli(root, "chat", "plan").code, 2);
  fs.rmSync(path.join(root, ".hitl/changes", ID, "plan-brief.md"), { force: true });
  const r = cli(root, "chat", "plan", ID);
  assert.equal(r.code, 1);
  assert.match(r.err, /no plan-brief\.md/);
});
