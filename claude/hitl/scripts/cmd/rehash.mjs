// `hitl-index rehash [--dry-run] [--change <id>] [--json]` (0.28): stored markdown hashes taken before 0.27 rewritten to
// the 0.27 wrap-stable form, each only with a proof that it was taken over the same content (lib/rehash.mjs). A hash
// with no proof (a real edit) is kept and reported as before. Writes: <change>/.base.json, notes.md meta comments, the
// `approved` part of tasks round snapshots; and the marker .hitl/index/rehash.json once nothing is left to rewrite
// (the SessionStart hook suggests this command until then).
import { join } from "node:path";
import { parseArgv } from "../lib/project.mjs";
import { HITL_DIR } from "../lib/paths.mjs";
import { writeJsonAtomic } from "../lib/fsutil.mjs";
import { rehash, rehashLines } from "../lib/rehash.mjs";

const USAGE = "usage: hitl-index rehash [--dry-run] [--change <id>] [--json]";
export const MARKER = "index/rehash.json";

export async function run(argv, ctx) {
  const a = parseArgv(argv, { flags: ["json", "dry-run"], values: ["change"] });
  if (a._.length) throw Object.assign(new Error(`unexpected argument ${a._[0]}\n${USAGE}`), { usage: true });
  if (!ctx.root) { console.error("hitl: not initialized here — run /hitl:setup (hitl-index init)"); return 3; }
  const r = await rehash(ctx.root, { dryRun: !!a["dry-run"], change: a.change || null });
  // nothing (more) to rewrite in the whole project: the SessionStart suggestion stops
  if (!a.change && (r.dryRun ? r.counts.rehashed === 0 : true)) await writeJsonAtomic(join(ctx.root, HITL_DIR, MARKER), { schema: "hitl.rehash-marker/1", at: new Date().toISOString().slice(0, 10), counts: r.counts });
  if (ctx.json || a.json) console.log(JSON.stringify(r, null, 2));
  else if (!ctx.quiet || r.counts.rehashed) for (const l of rehashLines(r)) console.log(l);
  return 0;
}
