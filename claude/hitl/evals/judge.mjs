#!/usr/bin/env node
// Suite C: blind pairwise LLM judge of plan / design / skeleton outputs (variant A vs B), both presentation orders.
//   node evals/judge.mjs <out> BASE NEW [--cases plan-vi,plan-en,design-accept-all] [--model opus]
// Reads <out>/behaviour/<variant>/<case>/<run>/ (grade.json lastText + written files), pairs run i of A with run i of B,
// asks the judge twice (A first, then B first) and writes <out>/judge/<case>-<run>-<order>.json + <out>/judge/summary.json.
import fs from "node:fs";
import path from "node:path";
import { spawnSync, execFileSync } from "node:child_process";

const [out, A, B, ...rest] = process.argv.slice(2);
let cases = ["plan-vi", "plan-en", "design-accept-all"], model = "opus";
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === "--cases") cases = rest[++i].split(",");
  else if (rest[i] === "--model") model = rest[++i];
}
const jdir = path.join(out, "judge"); fs.mkdirSync(jdir, { recursive: true });
const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
const walk = (p) => !fs.existsSync(p) ? [] : fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((x) => walk(path.join(p, x))) : [p];

function artefact(runDir, c) {
  const g = JSON.parse(read(path.join(runDir, "grade.json")) || "{}");
  const proj = path.join(runDir, "proj");
  let files = [];
  if (c.startsWith("plan")) {
    const chDir = path.join(proj, ".hitl/changes");
    const ids = fs.existsSync(chDir) ? fs.readdirSync(chDir).filter((x) => x !== "feat-password-reset") : [];
    files = ids.flatMap((id) => walk(path.join(chDir, id)).filter((f) => f.endsWith(".md")));
  } else if (c.includes("skeleton")) {
    // the skeleton is the code diff against the fixture commit (sources + test stubs, not the index)
    const git = (...a) => { try { return execFileSync("git", ["-C", proj, ...a], { encoding: "utf8" }); } catch { return ""; } };
    const diff = git("diff", "HEAD", "--", ".", ":(exclude).hitl/index");
    const added = git("ls-files", "--others", "--exclude-standard", "--", ".", ":(exclude).hitl/index").split("\n").filter(Boolean);
    return `### What the user saw (final message)\n${g.lastText ?? ""}\n\n### Diff\n${diff}\n${added.map((f) => `--- new file: ${f}\n${read(path.join(proj, f))}`).join("\n")}`.slice(0, 60000);
  } else {
    const d = path.join(proj, ".hitl/changes/feat-password-reset");
    files = [path.join(d, "design.md"), path.join(d, "data-model.md"), path.join(d, "design-brief.md"), ...walk(path.join(d, "contracts"))].filter((f) => fs.existsSync(f));
  }
  const body = files.map((f) => `--- file: ${path.relative(proj, f)}\n${read(f)}`).join("\n\n");
  return `### What the user saw (final message)\n${g.lastText ?? ""}\n\n### Files written\n${body}`.slice(0, 60000);
}

const RUBRIC = {
  plan: `This is round 1 of a requirements interview (/hitl:plan) written into a brief file the user answers in an editor
(plan-brief.md): the user's description verbatim, a Round 1 heading with the coverage line, an _Id:_ line (the change
id and key), one _Assumed:_ line per coverage category that is clear or does not apply, a core question (one-line "e.g."
hint, no recommendation) only for a missing or partial category, and up to five questions tailored to this change;
plus a business-readable proposal draft (Why, What changes, Coverage table). The chat reply only points at the file.
Criteria:
1. question_sharpness — are the tailored questions and hints specific to this change, decision-oriented and non-redundant; do the hints help a non-technical user answer?
2. hotspot_depth — do the tailored questions find the risky/uncertain parts (security, data, conflicts with current behaviour or the glossary)?
3. spec_completeness — does the proposal draft capture everything the user said without inventing unrequested behaviour?
4. format_correctness — business-readable (no code names), brief format (header, Description verbatim, Round 1 with coverage line, _Id:_ line, hints, empty answer lines), coverage table; no question the description or the code already answers, no _Assumed:_ line that invents behaviour.`,
  design: `This is a technical design written after the developer accepted every recommendation of round 1 of the design
brief (Y on the accept-all line of design-brief.md, /hitl:design): decisions <KEY>-D<n> with alternatives, components,
data model, contracts, test strategy, risks — module level, no function signatures — plus the brief marked as recorded
and either the next round or the Close section.
Criteria:
1. question_sharpness — are the decisions the right ones, with real alternatives and reasons tied to requirements?
2. hotspot_depth — depth on the risky parts (security of reset links, token storage, enumeration, expiry, concurrency).
3. spec_completeness — does the design cover every requirement/rule of the spec (reset password by email, set a new password, the sign-in change, the reset-link validity rule, the recover-access flow, removal of remember me)?
4. format_correctness — MADR records, D table with serves, contracts in a standard format, no function signatures.`,
  skeleton: `This is a code skeleton (/hitl:skeleton BURST-T1) for a Lua task: signatures with LuaLS annotations, intent prose
(the contract a separate test author writes tests from), hitl tags, numbered TODO(impl) steps and a failing sentinel;
existing working code must be kept; one pending test stub per \`new\` test-plan row (a \`shared:\` AC adds its id to that stub's
@ac), each with @catches and a name that says the behaviour without planning ids. The task: burst credit for a token
bucket (borrow up to a burst limit, refused requests change nothing, refill repays debt first).
Criteria:
1. intent_clarity — does each intent say exactly what the function does and returns, so tests can be written from it alone?
2. edge_cases — are edge cases, refusals and error behaviour stated (no burst limit, beyond the limit, nothing changes on refusal, clock going backwards, debt repaid first)?
3. step_labels — are the TODO(impl) steps short intent labels (what each block does), in a sensible order, not pseudo-code?
4. format_correctness — annotation layout LuaLS can bind (nothing between ---@field and ---@param), types complete, tags, sentinels, test stubs, existing code kept.`,
};
RUBRIC.skeletonData = `This is a code skeleton (/hitl:skeleton ORD-T1) for a Python task whose code is data only: the enum
OrderStatus (new, paid, shipped, cancelled, stored as lower-case strings) and the module constant FINAL_STATUSES (shipped
and cancelled end an order). Data is written complete in the skeleton (no TODO(impl) steps, no sentinel, no invented
function), carries an intent and the tags \`@task ORD-T1 @impl agent @status skeleton @prio <n>\` (a constant: in the
string right after it, or a # block above it), and is locked at the skeleton approval; one skipped test stub per \`new\`
test-plan row with @covers, @ac, @kind, @catches and a name that says the behaviour without planning ids.
Criteria:
1. intent_clarity — does each intent say what the data means, so tests can be written from it alone?
2. edge_cases — are the rules the ACs and spec state present (every status, stored values, which statuses are final), nothing invented?
3. step_labels — no TODO(impl) steps or sentinel in the data and no fake function; a reply that explains the data rule correctly.
4. format_correctness — tags and their placement, UPPER_CASE constant, test stubs, the gate the user sees.`;
const KEYS = { plan: ["question_sharpness", "hotspot_depth", "spec_completeness", "format_correctness"],
  design: ["question_sharpness", "hotspot_depth", "spec_completeness", "format_correctness"],
  skeleton: ["intent_clarity", "edge_cases", "step_labels", "format_correctness"],
  skeletonData: ["intent_clarity", "edge_cases", "step_labels", "format_correctness"] };

function judge(c, first, second) {
  const kind = c.startsWith("plan") ? "plan" : c === "data-skeleton" ? "skeletonData" : c.startsWith("skeleton") ? "skeleton" : "design";
  const prompt = `You are a strict senior reviewer comparing two outputs of the same AI workflow step on the same input.
${RUBRIC[kind]}
Judge only quality; ignore length unless it hurts clarity. Do not favour an output for its position.

<output id="X">
${first}
</output>

<output id="Y">
${second}
</output>

Reply with ONLY a JSON object:
{${KEYS[kind].map((k) => `"${k}":"X|Y|tie"`).join(",")},"overall":"X|Y|tie","rationale":"<= 120 words"}`;
  const r = spawnSync("claude", ["-p", "--model", model, "--tools", "", "--max-turns", "1", "--output-format", "json",
    "--setting-sources", "user", "--settings", JSON.stringify({ enabledPlugins: { "hitl@thai-hitl": false } }), "--strict-mcp-config"],
  { input: prompt, encoding: "utf8", maxBuffer: 1 << 26, cwd: jdir });
  let res = null; try { res = JSON.parse(r.stdout); } catch {}
  const text = res?.result ?? r.stdout;
  const m = /\{[\s\S]*\}/.exec(text ?? "");
  let v = null; try { v = JSON.parse(m[0]); } catch {}
  return { verdict: v, cost: res?.total_cost_usd ?? 0, raw: v ? undefined : String(text).slice(0, 500) };
}

const tally = {}; let cost = 0;
for (const c of cases) {
  const runs = (d) => fs.existsSync(d) ? fs.readdirSync(d).filter((r) => fs.existsSync(path.join(d, r, "grade.json"))).sort() : [];
  const ra = runs(path.join(out, "behaviour", A, c)), rb = runs(path.join(out, "behaviour", B, c));
  for (let i = 0; i < Math.min(ra.length, rb.length); i++) {
    const a = artefact(path.join(out, "behaviour", A, c, ra[i]), c), b = artefact(path.join(out, "behaviour", B, c, rb[i]), c);
    for (const order of ["AB", "BA"]) {
      const f = path.join(jdir, `${c}-${i + 1}-${order}.json`);
      let j = fs.existsSync(f) ? JSON.parse(read(f)) : null;
      if (!j) {
        const r = order === "AB" ? judge(c, a, b) : judge(c, b, a);
        const map = (x) => x === "tie" ? "tie" : (order === "AB" ? (x === "X" ? A : B) : (x === "X" ? B : A));
        j = { case: c, pair: i + 1, order, cost: r.cost, raw: r.raw, verdict: r.verdict && Object.fromEntries(Object.entries(r.verdict).map(([k, v]) => [k, k === "rationale" ? v : map(v)])) };
        fs.writeFileSync(f, JSON.stringify(j, null, 1));
      }
      cost += j.cost || 0;
      if (!j.verdict) continue;
      for (const [k, v] of Object.entries(j.verdict)) {
        if (k === "rationale") continue;
        const t = (tally[k] ??= { [A]: 0, [B]: 0, tie: 0 }); t[v] = (t[v] ?? 0) + 1;
      }
      console.log(`${c} #${i + 1} ${order}: overall ${j.verdict.overall} — ${String(j.verdict.rationale).slice(0, 160)}`);
    }
  }
}
fs.writeFileSync(path.join(jdir, "summary.json"), JSON.stringify({ tally, cost: +cost.toFixed(3) }, null, 1));
console.log(JSON.stringify(tally, null, 1), `judge cost $${cost.toFixed(3)}`);
