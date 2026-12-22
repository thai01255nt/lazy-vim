// `hitl-index tidy start <change-id> | <symbol…> | --marked | --all [modes] [--skip a,b] [--dry-run]`,
// `hitl-index tidy verify | reopen | revert`: the deterministic half of /hitl:tidy (lib/tidy.mjs). The text output is what
// the skill prints; --json has the same facts. Exit 0 ok (also nothing to do), 1 refused or reverted, 2 usage, 3 no project.
import { parseArgs } from "node:util";
import { startTidy, verifyTidy, reopenTidy, revertTidy } from "../lib/tidy.mjs";
import { MODES } from "../lib/tidymark.mjs";

const USAGE = "usage: hitl-index tidy start <change-id> | <symbol…> | --marked | --all [--args | --non-args] [--concise] [--clean-tags] [--skip <change-id,…>] [--dry-run] [--json]\n       hitl-index tidy verify | reopen | revert [--json]";
const flag = { type: "boolean" };
const OPTS = { json: flag, marked: flag, all: flag, "dry-run": flag, skip: { type: "string" }, ...Object.fromEntries(MODES.map((m) => [m, flag])) };

const skipLines = (l) => l.map((s) => `_Skip:_ ${s.name} (${s.file}): ${s.why}`);
const markLines = (l) => (l || []).map((m) => `_Marker:_ ${m.file}:${m.line}: ${m.why}`);
const stepLine = (r) => (r.stepComments ? [`_Info:_ ${r.stepComments} step comment(s) read as pseudo-code or stand in a class body; tidy does not edit comments (hitl-index intents <change-id> lists them)`] : []);
/** What a --all run passed over, besides the picked change's own skips. */
const allLines = (r, modes) => [
  ...(r.queue.length ? [`_Then:_ ${r.queue.map((x) => `${x.change} (${x.symbols})`).join(", ")}`] : []),
  ...r.blocked.map((b) => `_Skip:_ change ${b.change}: ${b.skipped.map((s) => `${s.name}: ${s.why}`).join(" · ")}`),
  ...(r.waiting.length ? [`_Waiting:_ rewritten, not approved yet: ${r.waiting.join(", ")} (/hitl:approve <change-id> intent)`] : []),
  ...r.left.map((x) => `_Left:_ ${x.change}: ${x.names.join(", ")}: approved with findings left; /hitl:tidy ${x.change} ${modes.map((m) => `--${m}`).join(" ")} offers them again`),
  ...(r.untagged ? [`_Info:_ ${r.untagged} untagged symbol(s) not looked at`] : []),
];

function startText(r) {
  const L = [];
  if (r.state === "ready") {
    L.push(`${r.dryRun ? "Would tidy" : "Ready"}: ${r.label} · ${r.targets.length} symbol(s)`);
    for (const t of r.targets) L.push(`- ${t.name} (${t.file}:${t.line}): ${t.modes.join(", ")}${t.locked ? "" : " · not locked"}${t.instruction ? ` · instruction: ${t.instruction}` : ""}`);
  } else if (r.state === "clean") L.push(r.mode === "marked" ? "✅ no `hitl: tidy` marker in the project" : `✅ nothing to tidy: ${r.label ?? "every tagged symbol"} (${r.modes.join(", ")})`);
  else L.push("_Stop:_ nothing to tidy: every target is skipped");
  L.push(...skipLines(r.skipped), ...markLines(r.unattached), ...stepLine(r));
  if (r.mode === "all") L.push(...allLines(r, r.modes));
  if (r.targetsFile) L.push(`Targets file: ${r.targetsFile}`);
  return L;
}

function gateText(r) {
  const docs = r.rewritten.filter((x) => x.proseChanged), tags = r.rewritten.filter((x) => x.tags.length);
  const L = [`Tidied ${r.label}: ${docs.length} docstring(s) rewritten · tags removed from ${tags.length} symbol(s)`];
  for (const x of docs) {
    L.push("", `### ${x.name} — ${x.file}:${x.line} (${x.modes.join(", ")})${x.locked ? "" : " · not locked: no approval needed"}`, "```diff", ...x.diff, "```");
    for (const l of x.left) L.push(`left: ${l}`);
  }
  L.push("");
  for (const x of tags) L.push(`- ${x.name} (${x.file}:${x.line}): -@${x.tags.join(" -@")}`);
  for (const u of r.unchanged) L.push(`_Skip:_ ${u.name} (${u.file}): not changed${r.mode === "marked" ? ", its marker stays" : ""}`);
  L.push(...skipLines(r.skipped), ...markLines(r.unattached), ...stepLine(r));
  if (r.all) L.push(...allLines(r.all, r.modes));
  if (r.approvals.length) L.push("Review or edit in your editor, then:", ...r.approvals.map((a) => `- ${a.command}`));
  else L.push("✅ nothing to re-approve");
  if (r.all) L.push(`_Next:_ ${r.approvals.length ? "approve, " : ""}commit, then /hitl:tidy --all ${r.modes.map((m) => `--${m}`).join(" ")}`);
  return L;
}

export async function run(argv, ctx) {
  let v, positionals;
  try { ({ values: v, positionals } = parseArgs({ args: argv, options: OPTS, allowPositionals: true })); } catch (e) { console.error(`${e.message}\n${USAGE}`); return 2; }
  const [action, ...rest] = positionals, json = ctx.json || v.json;
  const names = rest.flatMap((x) => x.split(",")).filter(Boolean);
  const modes = MODES.filter((m) => v[m]);
  const flags = v.marked || v.all || modes.length || v["dry-run"] || v.skip !== undefined;
  if (!["start", "verify", "reopen", "revert"].includes(action) || (action !== "start" && (names.length || flags))) { console.error(USAGE); return 2; }
  if (!ctx.root) { console.error("not initialized: run /hitl:setup"); return 3; }
  const o = { config: ctx.config };
  const r = action === "start" ? await startTidy(ctx.root, { ...o, names, marked: !!v.marked, all: !!v.all, modes, dryRun: !!v["dry-run"], skip: (v.skip || "").split(",").filter(Boolean) })
    : action === "verify" ? await verifyTidy(ctx.root, o) : action === "reopen" ? await reopenTidy(ctx.root, o) : await revertTidy(ctx.root, o);
  if (r.usage) { console.error(`${r.error}\n${USAGE}`); return 2; }
  if (json) { console.log(JSON.stringify(r, null, 2)); return r.ok ? 0 : 1; }
  const kept = r.saved?.length ? [`The text it replaced: ${r.saved.join(", ")}`] : [];
  if (!r.ok) console.log([`_Stop:_ ${r.error}`, ...kept].join("\n"));
  else if (action === "start" && r.state !== "done") console.log(startText(r).join("\n"));
  else if (action === "verify" || action === "start") console.log(gateText(r).join("\n"));
  else if (action === "reopen") console.log(`Ready: ${r.label} · ${r.targets.length} symbol(s)\nTargets file: ${r.targetsFile}`);
  else console.log([`✅ tidy of ${r.label} undone: ${r.files.join(", ")} as before the run, markers included`, ...kept].join("\n"));
  return r.ok ? 0 : 1;
}
