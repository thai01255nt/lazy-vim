// `hitl-index chat plan|design <change-id> [--json]` (0.26) — the exact chat lines that end a /hitl:plan or
// /hitl:design run, read from the brief and the spec tally, so the model prints them verbatim instead of writing them:
//   round 1 just written (nothing recorded yet) → `Brief ready: <path> — answer in the file, then run /hitl:plan <id>`
//                                                  (design: `Design brief ready: <path> — answer, then /hitl:design <id>`)
//   a later round                                → `✅ recorded: <counts>` (the `_Counts:_` line of `spec validate`)
//                                                  `Round <n>: <k> questions in <path> (_Hot_ <m>)` (design: no `_Hot_`)
//   `## Close` after the last round              → `<path>: ready to approve — answer the Close section, then /hitl:<kind> <id>`
// Read-only. Works with readerReview on or off. Exit 0; 1 when the change or its brief is missing.
import { parseArgv } from "../lib/project.mjs";
import { findChange, validate } from "../lib/changes.mjs";
import { readBriefs } from "../lib/brief.mjs";
import { tallyLine } from "./spec.mjs";

const USAGE = "usage: hitl-index chat plan|design <change-id> [--json]";
const usage = () => Object.assign(new Error(USAGE), { usage: true });

/** The chat lines of a brief state (pure): brief = parsed brief, counts = tallyLine text or null. */
export function chatLines(kind, id, brief, counts) {
  const path = `.hitl/changes/${id}/${kind}-brief.md`;
  const last = brief.rounds.at(-1) ?? null;
  if (brief.close && (!last || brief.close.line > last.line)) {
    return { state: "close", lines: [`${path}: ready to approve — answer the Close section, then /hitl:${kind} ${id}`] };
  }
  if (!last || (brief.rounds.length === 1 && !last.done)) {
    return { state: "round1", lines: [kind === "plan"
      ? `Brief ready: ${path} — answer in the file, then run /hitl:plan ${id}`
      : `Design brief ready: ${path} — answer, then /hitl:design ${id}`] };
  }
  const k = brief.questions.filter((q) => q.round === last.n && q.id !== "notes").length;
  const round = `Round ${last.n}: ${k} question${k === 1 ? "" : "s"} in ${path}` + (kind === "plan" ? ` (_Hot_ ${last.hot?.length ?? 0})` : "");
  return { state: "round", lines: [...(counts ? [`✅ recorded: ${counts}`] : []), round] };
}

export async function run(argv, ctx) {
  const a = parseArgv(argv, { flags: ["json"] });
  const [kind, id] = a._;
  if (!["plan", "design"].includes(kind) || !id || a._.length !== 2) throw usage();
  if (!ctx.root) { console.error("hitl: not initialized here — run /hitl:setup (hitl-index init)"); return 3; }
  const entry = await findChange(ctx.root, id);
  const brief = entry ? (await readBriefs(ctx.root, entry.dir))[kind] : null;
  if (!brief) { console.error(`hitl-index chat: no ${kind}-brief.md for ${id}`); return 1; }
  const r = await validate(ctx.root, ctx.config, { change: id });
  const t = (r.tally || []).find((x) => x.change === id);
  const out = chatLines(kind, id, brief, t ? tallyLine(t) : null);
  if (ctx.json || a.json) console.log(JSON.stringify({ schema: "hitl.chat/1", change: id, kind, ...out }, null, 2));
  else console.log(out.lines.join("\n"));
  return 0;
}
