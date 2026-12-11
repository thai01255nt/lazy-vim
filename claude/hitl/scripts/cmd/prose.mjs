// `hitl-index prose snapshot|guard <change-id> --kind plan|design [--json]` (0.26, config `readerReview`) — the reader
// review of /hitl:plan and /hitl:design.
//   snapshot: copies the brief and proposal.md / design.md to .hitl/.inbox/prose/<id>/<file>.before.md, computes the
//             lines this run wrote (lib/prose.mjs proseRegion), adds the title to the first bare mention of each id in
//             those lines (addIdTitles, no model call), and prints one prompt per reader chunk (CHUNK_LINES checked
//             lines each) for the hitl:prose-reader agents. `readerReview: false` → {enabled: false}, nothing written.
//   guard:    compares each file, without the CLI's id titles, with its snapshot (lib/prose.mjs guardText, the readers'
//             findings in .hitl/.inbox/prose-review*.json); a file that fails is restored to the snapshot plus the id
//             titles (unless --no-restore).
//             Then the final text becomes the base of the next run's region. Exit 0 unless usage or a missing snapshot.
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgv } from "../lib/project.mjs";
import { readText, readJson, writeTextAtomic, writeJsonAtomic, exists } from "../lib/fsutil.mjs";
import { PROSE_DIR, PROSE_REVIEW, PROSE_FILES, proseRegion, toRanges, fromRanges, promptRanges, guardText, collectTitles, addIdTitles,
  stripIdTitles, readerChunks } from "../lib/prose.mjs";

/** Checked lines per reader (a chunk): a long brief round is read in parts, each by its own reader, in parallel. */
export const CHUNK_LINES = 120;
const reviewFile = (k) => (k === 0 ? PROSE_REVIEW : PROSE_REVIEW.replace(/\.json$/, `-${k + 1}.json`));

/** The spec, design, tasks and proposal files under .hitl/ (titles of ids), without index/ and dot dirs. */
async function titleSources(root) {
  const out = [];
  const walk = async (dir) => {
    for (const e of await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (!e.name.startsWith(".") && rel !== ".hitl/index") await walk(rel); }
      else if (/^(?:spec|design|tasks|proposal)\.md$/.test(e.name)) out.push({ rel, text: await readText(join(root, rel), "") });
    }
  };
  await walk(".hitl");
  return out;
}

const USAGE = "usage: hitl-index prose snapshot|guard <change-id> --kind plan|design [--no-restore] [--json]";
const usage = () => Object.assign(new Error(USAGE), { usage: true });

export async function run(argv, ctx) {
  const a = parseArgv(argv, { flags: ["json", "no-restore"], values: ["kind"] });
  const [sub, id] = a._;
  if (!["snapshot", "guard"].includes(sub) || !id || !/^[a-z0-9][a-z0-9-]*$/.test(id)) throw usage();
  if (!ctx.root) { console.error("hitl: not initialized here — run /hitl:setup (hitl-index init)"); return 3; }
  const json = ctx.json || a.json;
  const dir = join(PROSE_DIR, id);
  const res = sub === "snapshot" ? await snapshot(ctx, id, a.kind, dir) : await guard(ctx, id, dir, !a["no-restore"]);
  if (json) console.log(JSON.stringify(res, null, 2));
  else console.log(res.line);
  return res.code ?? 0;
}

async function snapshot(ctx, id, kind, dir) {
  if (!PROSE_FILES[kind]) throw usage();
  if (ctx.config?.readerReview === false) return { schema: "hitl.prose-snapshot/1", enabled: false, line: "reader review off (readerReview: false)" };
  const chDir = `.hitl/changes/${id}`;
  if (!(await exists(join(ctx.root, chDir)))) return { enabled: true, ok: false, code: 1, line: `❌ no change ${id}` };
  await mkdir(join(ctx.root, dir), { recursive: true });
  for (const e of await readdir(join(ctx.root, PROSE_DIR, "..")).catch(() => [])) if (/^prose-review(?:-\d+)?\.json$/.test(e)) await rm(join(ctx.root, PROSE_DIR, "..", e), { force: true });
  const titles = await collectTitles(await titleSources(ctx.root), id);
  const files = [], texts = [];
  for (const name of PROSE_FILES[kind]) {
    const rel = `${chDir}/${name}`;
    const text = await readText(join(ctx.root, rel), null);
    if (text === null) continue;
    const base = await readText(join(ctx.root, dir, `${name}.base.md`), null);
    const region = proseRegion(text, { brief: name.endsWith("-brief.md"), base });
    if (!region.length) continue;
    await copyFile(join(ctx.root, rel), join(ctx.root, dir, `${name}.before.md`));
    // ids get their titles here, by the CLI (conventions.md "An id is never alone in prose"); the reader then sees them
    const t = addIdTitles(text, titles, region);
    if (t.added.length) { await writeTextAtomic(join(ctx.root, rel), t.text); await writeTextAtomic(join(ctx.root, dir, `${name}.titled.md`), t.text); }
    files.push({ path: rel, snapshot: `${dir}/${name}.before.md`, titled: t.added.length ? `${dir}/${name}.titled.md` : null, titles: t.added,
      lines: promptRanges(text, region), region: toRanges(region), all: base === null && !name.endsWith("-brief.md") });
    texts.push({ path: rel, text: t.text, region });
  }
  const glossary = [".hitl/specs/GLOSSARY.md", `${chDir}/glossary.md`];
  const known = [];
  if (kind === "design") for (const n of ["proposal.md", "plan-brief.md"]) if (await exists(join(ctx.root, chDir, n))) known.push(`${chDir}/${n}`);
  const chunks = files.length ? readerChunks(texts, CHUNK_LINES) : [];
  const all = new Map(files.map((f) => [f.path, f.all]));
  const prompts = chunks.map((c, k) => [
    "Files (judge each on its own; read the whole file, flag only on the listed lines; earlier lines are context):",
    ...c.map((p) => `- ${p.path} — ${all.get(p.path) && p.lines.length === texts.find((x) => x.path === p.path).region.length ? "all lines" : `lines ${promptRanges(texts.find((x) => x.path === p.path).text, p.lines)}`}`),
    `Glossary (may be missing): ${glossary.join(", ")}`,
    ...(known.length ? [`Known to the reader (context, never flag what they introduce): ${known.join(", ")}`] : []),
    `Output: ${reviewFile(k)}`,
  ].join("\n"));
  const reviews = prompts.map((_, k) => reviewFile(k));
  await writeJsonAtomic(join(ctx.root, dir, "manifest.json"), { schema: "hitl.prose-snapshot/1", change: id, kind, files, review: PROSE_REVIEW, reviews });
  const nTitles = files.reduce((n, f) => n + f.titles.length, 0);
  if (!files.length) return { schema: "hitl.prose-snapshot/1", enabled: true, change: id, files, titles: 0, prompts: [], prompt: null, line: "nothing new to read" };
  return { schema: "hitl.prose-snapshot/1", enabled: true, change: id, files, titles: nTitles, prompts, prompt: prompts[0],
    line: `snapshot: ${files.map((f) => f.path).join(", ")} · id titles added: ${nTitles} · readers: ${prompts.length}\n${prompts.join("\n---\n")}` };
}

async function guard(ctx, id, dir, restore) {
  const man = await readJson(join(ctx.root, dir, "manifest.json"), null);
  if (!man) return { schema: "hitl.prose-guard/1", ok: false, code: 1, line: `❌ no snapshot for ${id} (run hitl-index prose snapshot first)` };
  const all = [];
  for (const r of man.reviews || [man.review || PROSE_REVIEW]) {
    const review = await readJson(join(ctx.root, r), null);
    if (Array.isArray(review?.findings)) all.push(...review.findings.map((x, k) => ({ ...x, id: x.id ?? k + 1 })));
  }
  const norm = (p) => String(p ?? "").replace(/^\.\//, "").replace(/^.*?(\.hitl\/)/, "$1");
  const out = [];
  for (const f of man.files) {
    const before = await readText(join(ctx.root, f.snapshot), null);
    let after = await readText(join(ctx.root, f.path), null);
    const titled = f.titled ? await readText(join(ctx.root, f.titled), null) : null;
    if (before === null || after === null) { out.push({ path: f.path, ok: false, errors: [{ code: "PROSE_MISSING", line: null, msg: "snapshot or file missing" }] }); continue; }
    const findings = all.filter((x) => norm(x.file) === f.path || norm(x.file).endsWith(`/${f.path.split("/").pop()}`))
      .map((x) => ({ id: x.id, line: Number(x.line) || null, quote: typeof x.quote === "string" ? x.quote : null }));
    // the CLI's own id titles are taken out first: the guard judges the main session's edits against the snapshot
    const g = guardText(before, stripIdTitles(after, f.titles || []), { region: fromRanges(f.region ?? f.lines), findings });
    let restored = false;
    if (!g.ok && restore) { after = titled ?? before; await writeTextAtomic(join(ctx.root, f.path), after); restored = true; }
    await writeTextAtomic(join(ctx.root, dir, `${f.path.split("/").pop()}.base.md`), after);
    const applied = restored ? 0 : g.findings.filter((x) => x.applied).length;
    out.push({ path: f.path, ok: g.ok, restored, errors: g.errors, changedLines: g.changed.length, titles: (f.titles || []).length, findings: findings.length, applied, skipped: findings.length - applied });
  }
  const ok = out.every((x) => x.ok);
  const tot = (k) => out.reduce((n, x) => n + (x[k] ?? 0), 0);
  const line = ok
    ? `✅ prose guard: ${out.length} file(s) ok · id titles ${tot("titles")} · findings ${tot("findings")} (applied ${tot("applied")}, skipped ${tot("skipped")})`
    : `⚠️ prose guard: ${out.filter((x) => !x.ok).map((x) => `${x.path} ${x.restored ? "restored" : "failed"} (${x.errors.slice(0, 3).map((e) => `${e.code}${e.line ? ` line ${e.line}` : ""}: ${e.msg}`).join("; ")})`).join(" · ")}`;
  return { schema: "hitl.prose-guard/1", change: id, ok, files: out, titles: tot("titles"), findings: tot("findings"), applied: tot("applied"), skipped: tot("skipped"), line };
}
