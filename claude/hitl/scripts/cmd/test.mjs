// P2 — `hitl-index test [--task T[,T2…]|--symbol ref|--files f…] [--junit file --record-only] [--json]`
// Several tasks (0.32: `--task T1,T2`, `--task T1 T2` or a repeated flag) run in one test command: a test they share runs once.
// Exit 0 even with failing tests (the result is data); exit 1 only if the command could not run.
import { parseArgs } from "node:util";
import { executeTest } from "../lib/runner.mjs";

const OPTS = { task: { type: "string", multiple: true }, symbol: { type: "string" }, files: { type: "string", multiple: true }, junit: { type: "string" },
  "record-only": { type: "boolean" }, json: { type: "boolean" }, root: { type: "string" }, quiet: { type: "boolean" }, soft: { type: "boolean" } };

export async function run(argv, ctx) {
  const { values: v, positionals } = parseArgs({ args: argv, options: OPTS, allowPositionals: true, strict: false });
  const json = ctx.json || v.json;
  if (!ctx.root) { console.error("not initialized: run /hitl:setup"); return 3; }
  // `--files a b c`: parseArgs takes one value per flag; remaining positionals are extra files
  const files = v.files ? [...v.files, ...positionals] : null;
  // the same for `--task A B` / `--task A, B`
  const taskIds = v.task ? [...new Set([...v.task, ...(files ? [] : positionals)].flatMap((x) => String(x).split(",")).map((x) => x.trim()).filter(Boolean))] : [];
  if (v.task && (!taskIds.length || v.task.includes(true))) { console.error("--task needs a task id"); return 2; }
  if (v["record-only"] && !v.junit) { console.error("--record-only requires --junit <file>"); return 2; }
  const r = await executeTest(ctx.root, ctx.config, { tasks: taskIds, symbol: v.symbol, files, junit: v.junit });
  if (r.error) { if (json) console.log(JSON.stringify({ error: r.error })); else console.error(`❌ ${r.error}`); return 1; }
  const out = { runs: r.runs, perSymbol: r.perSymbol, unmatched: r.unmatched, errors: r.errors, commands: r.commands.map(({ lang, cmd, code }) => ({ lang, cmd, code })) };
  if (r.perTask) out.perTask = r.perTask;
  if (json) console.log(JSON.stringify(out, null, 2));
  else {
    const name = (id) => r.index.symbols[id]?.name || id;
    if (r.perTask) {
      console.log("| task | pass | fail | skip | not run |\n|---|---|---|---|---|");
      for (const [t, c] of Object.entries(r.perTask)) console.log(`| ${t} | ${c.pass} | ${c.fail} | ${c.skip} | ${c.notRun} |`);
      console.log("");
    }
    console.log("| symbol | status | pass | fail | skip | stale |\n|---|---|---|---|---|---|");
    for (const [id, c] of Object.entries(r.perSymbol)) console.log(`| ${name(id)} | ${c.status} | ${c.pass} | ${c.fail} | ${c.skip} | ${c.stale} |`);
    console.log("");
    for (const x of r.runs) console.log(`${x.outcome === "pass" ? "✅" : x.outcome === "skip" ? "_Skip:_" : "❌"} ${x.outcome.padEnd(5)} ${name(x.testId)}${x.outcome !== "pass" && x.message ? " — " + x.message : ""}`);
    if (r.unmatched.length) console.log(`⚠️ ${r.unmatched.length} JUnit case(s) not matched to indexed tests: ${r.unmatched.slice(0, 5).map((u) => u.name).join("; ")}`);
    for (const e of r.errors) console.log(`❌ ${e}`);
    if (!r.runs.length && !r.errors.length) console.log("no tests selected");
  }
  return r.fatal ? 1 : 0;
}
