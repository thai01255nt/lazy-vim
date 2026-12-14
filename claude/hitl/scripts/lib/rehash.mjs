// 0.28 `hitl-index rehash`: stored markdown hashes taken before 0.27 (line breaks count) rewritten to the 0.27
// wrap-stable form, so a file a formatter rewrapped after the hash was stored no longer reads as changed (a false
// BASE_CHANGED at merge/archive, a spec note whose refs read as changed, a task held in an open tasks brief update).
// 0.28.1: the current form also drops markdown backslash escapes (`\_`, `\*` … that prettier adds; specmd unescapeMd),
// so hashes taken by 0.27–0.28.0 (escapes count) are rewritten too, and scenario/decision note refs hashed with their
// escapes (every form before 0.28.1).
// A stored hash `s` is rewritten only with a proof that it was taken over the same content:
//   there is a text Y with oldForm(Y) === s and newForm(Y) === newForm(current text)
// newForm is the current canonical form (canonicalBlock, canonTask), the one hashMatches/tasksHolds already compare new
// hashes in, so a rewrite never accepts more than a hash written now would have. Y comes from a few candidates built
// from the current text (as is; one logical line per physical line; paragraphs broken at sentence ends; `**x**` written
// back as `__x__`, what prettier makes of `__init__`; each also with its backslash escapes dropped); they only widen what
// can be proven, the two equalities decide.
// Stores: <change>/.base.json; notes' `<!-- hitl {"base":…} -->` (requirement/rule refs; scenario and decision refs hash
// parsed fields, the same in every wrap form); the `approved` part of `.tasks-round.json` / `tasks/.quick-<slug>-round.json`.
// Not rewritten: a round's own `tasks[T].lines` (compared after a second canonTask pass on both sides: already
// wrap- and escape-stable) and the `set:` of the tasks brief header (shown only; the next `tasks gate --write` sets it).
import { join } from "node:path";
import { readText, readJson, writeTextAtomic, writeJsonAtomic, stableJson, withIndexLock } from "./fsutil.mjs";
import { h } from "./hash.mjs";
import { logicalLines } from "./mdlines.mjs";
import { SPEC_KEYS, SPEC_SPLIT, blockHash, canonicalBlock, lineBlockHash, lineCanonicalBlock, legacyBlockHash, unescapeText, wrapBlockHash, wrapCanonicalBlock } from "./specmd.mjs";
import { BASE_SCHEMA, effectiveView, findInView, readActiveChanges, readLiving } from "./changes.mjs";
import { refHash, refKind, shortHash } from "./notes.mjs";
import { TASKS_LINES } from "./tasksmd.mjs";
import { canonTask, lineCanonTask, looseLines, setHash, setOf, taskSections, tasksTargets, wrapCanonTask } from "./tasksbrief.mjs";

export const REHASH_SCHEMA = "hitl.rehash/1";
const SPEC_OPTS = { list: true, quote: true, paragraphs: true, keys: SPEC_KEYS, split: SPEC_SPLIT, quoteSplit: [] };
const TASK_OPTS = { ...TASKS_LINES, quote: true, paragraphs: true, quoteSplit: [] };
const CAP = 256; // candidates tried per stored hash
const MAX_PARAS = 5, MAX_STARS = 4;
const SENTENCE = /([.!?])\s+(?=[A-Z(`*_[])/g;
const STAR = /\*\*([A-Za-z0-9]\w*)\*\*/g;

// ---------------------------------------------------------------- candidates
/** Texts Y the stored hash may have been taken over, built from the current text: [{via, text}] (lazy). */
export function* candidates(text, opts) {
  // 0.28.1: each also without its backslash escapes (a hash taken before a formatter escaped `_`, `*` …)
  const esc = /\\[!-/:-@[-`{-~]/.test(text);
  for (const y of baseCandidates(text, opts)) {
    yield y;
    if (esc) yield { via: `${y.via} + escapes dropped`, text: unescapeText(y.text) };
  }
}
function* baseCandidates(text, opts) {
  yield { via: "as is", text };
  yield* unwrapped(text, opts, null);
  if ((opts.split || []).length) yield* unwrapped(text, { ...opts, split: [] }, "keys kept joined");
}
function* unwrapped(text, opts, tag) {
  const recs = logicalLines(text, opts);
  const paras = recs.map((r, i) => ((r.kind === "para" || r.kind === "key") && new RegExp(SENTENCE.source).test(r.text) ? i : -1)).filter((i) => i >= 0).slice(0, MAX_PARAS);
  const nStar = Math.min([...String(text).matchAll(STAR)].length, MAX_STARS);
  let n = 0;
  for (let pm = 0; pm < 1 << paras.length; pm++) for (let sm = 0; sm < 1 << nStar; sm++) {
    if (++n > CAP) return;
    let y = recs.map((r, i) => { const p = paras.indexOf(i); return p >= 0 && pm & (1 << p) ? r.text.replace(SENTENCE, "$1\n") : r.text; }).join("\n");
    let k = 0;
    if (sm) y = y.replace(STAR, (m, w) => (k++ < nStar && sm & (1 << (k - 1)) ? `__${w}__` : m));
    yield { via: [pm ? "sentence breaks" : "unwrapped", sm ? "__x__" : null, tag].filter(Boolean).join(" + "), text: y };
  }
}

// ---------------------------------------------------------------- proofs
/** A `.base.json` hash (`sha256:…`) of a living block: {form, via} when proven, else null. */
export function proveBlock(stored, text) {
  const want = canonicalBlock(text);
  for (const y of candidates(text, SPEC_OPTS)) {
    if (canonicalBlock(y.text) !== want) continue;
    if (wrapBlockHash(y.text) === stored) return { form: "0.27–0.28.0", via: y.via };
    if (lineBlockHash(y.text) === stored) return { form: "0.14.1–0.26", via: y.via };
    if (legacyBlockHash(y.text) === stored) return { form: "≤ 0.14.0", via: y.via };
  }
  return null;
}
/** A note's `base` hash (12 hex) of a requirement or rule block. */
export function proveNote(stored, text) {
  const want = canonicalBlock(text);
  for (const y of candidates(text, SPEC_OPTS)) {
    if (canonicalBlock(y.text) !== want) continue;
    if (shortHash(wrapCanonicalBlock(y.text)) === stored) return { form: "0.27–0.28.0", via: y.via };
    if (shortHash(lineCanonicalBlock(y.text)) === stored) return { form: "0.14.1–0.26", via: y.via };
    if (shortHash(y.text) === stored) return { form: "≤ 0.14.0", via: y.via };
  }
  return null;
}
/** An approved task hash (16 hex; `loose` or full) of a `## <T>` section. */
export function proveTask(stored, sectionLines, id, loose) {
  const want = JSON.stringify(canonTask(sectionLines, id));
  for (const y of candidates(sectionLines.join("\n"), TASK_OPTS)) {
    const yl = y.text.split("\n");
    if (JSON.stringify(canonTask(yl, id)) !== want) continue;
    const wrap = wrapCanonTask(yl, id);
    if (h((loose ? looseLines(wrap) : wrap).join("\n")) === stored) return { form: "0.27–0.28.0", via: y.via };
    const old = lineCanonTask(yl, id);
    if (h((loose ? looseLines(old) : old).join("\n")) === stored) return { form: "≤ 0.26", via: y.via };
  }
  return null;
}

// ---------------------------------------------------------------- plan / apply
/**
 * planRehash(root, {change}) -> {items, writes: Map(rel file → text)}. item: {store: base|note|tasks, file, ref, status:
 * current|rehashed|changed|gone, form?, via?, why?}. `changed` = no proof (a real edit, or a rewrap the candidates do not
 * cover): kept, and reported as before.
 */
export async function planRehash(root, { change = null } = {}) {
  const items = [], writes = new Map();
  const add = (store, file, ref, status, extra = {}) => items.push({ store, file, ref, status, ...extra });
  const living = await readLiving(root);
  const livingBlock = (id) => { for (const l of living.specs.values()) { const b = l.doc.blocks.find((x) => x.id === id); if (b) return b; } return null; };
  const active = (await readActiveChanges(root)).filter((c) => !change || c.id === change);

  // 1. <change>/.base.json
  for (const ch of active) {
    const ids = Object.keys(ch.base || {}).sort();
    if (!ids.length) continue;
    const file = `${ch.dir}/.base.json`;
    const nb = { ...ch.base }; let dirty = false;
    for (const id of ids) {
      const lb = livingBlock(id), s = ch.base[id];
      if (!lb) { add("base", file, id, "gone"); continue; }
      const now = blockHash(lb.livingText);
      if (s === now) { add("base", file, id, "current"); continue; }
      const p = proveBlock(s, lb.livingText);
      if (!p) { add("base", file, id, "changed"); continue; }
      nb[id] = now; dirty = true; add("base", file, id, "rehashed", p);
    }
    if (dirty) writes.set(file, stableJson({ schema: BASE_SCHEMA, blocks: nb }));
  }

  // 2. notes: the `base` of each note's meta comment, rewritten in place (the rest of notes.md stays byte for byte)
  for (const ch of active) {
    const file = `${ch.dir}/notes.md`;
    const src = await readText(join(root, file), null);
    if (src === null || !/<!-- hitl \{.*"base"/.test(src)) continue;
    const ctx = { view: effectiveView(living, ch), findInView, design: ch.design };
    let note = null, dirty = false;
    const out = src.split("\n").map((line) => {
      const hm = /^## (N-\d+)\b/.exec(line);
      if (hm) note = hm[1];
      const m = /^<!-- hitl (\{.*\}) -->\r?$/.exec(line);
      if (!m || !note) return line;
      let meta; try { meta = JSON.parse(m[1]); } catch { return line; }
      if (!meta.base || typeof meta.base !== "object") return line;
      let changed = false;
      for (const [ref, s] of Object.entries(meta.base)) {
        const r = `${note} ${ref}`;
        const now = refHash(ref, ctx);
        if (now === null) { add("note", file, r, "gone"); continue; }
        if (s === now) { add("note", file, r, "current"); continue; }
        // 0.28.1: the same text hashed with its backslash escapes (a scenario or decision ref: every form before 0.28.1)
        if (refKind(ref) === "decision" || findInView(ctx.view, ref)?.scenario) {
          if (refHash(ref, ctx, { wrap: true }) === s) { meta.base[ref] = now; changed = true; add("note", file, r, "rehashed", { form: "≤ 0.28.0", via: "as is" }); continue; }
        }
        const hit = refKind(ref) === "spec" ? findInView(ctx.view, ref) : null;
        if (!hit || hit.scenario) { add("note", file, r, "changed", { why: refKind(ref) === "decision" ? "decision" : "scenario" }); continue; }
        const p = proveNote(s, hit.block.text || "");
        if (!p) { add("note", file, r, "changed"); continue; }
        meta.base[ref] = now; changed = true; add("note", file, r, "rehashed", p);
      }
      if (!changed) return line;
      dirty = true;
      return `<!-- hitl ${JSON.stringify(meta)} -->${line.endsWith("\r") ? "\r" : ""}`;
    });
    if (dirty) writes.set(file, out.join("\n"));
  }

  // 3. the `approved` part of each tasks round snapshot (change and quick files)
  for (const target of await tasksTargets(root)) {
    if (change && target.change !== change) continue;
    const snap = await readJson(join(root, target.snapFile), null);
    if (!snap?.approved?.tasks) continue;
    const text = await readText(join(root, target.tasksFile), null);
    if (text === null) continue;
    const sec = taskSections(text);
    const cur = setOf(text).tasks;
    const loose = snap.approved.mode === "loose"; // 0.21.0: full hashes
    const nt = { ...snap.approved.tasks }; let dirty = false, all = true;
    for (const id of Object.keys(nt).sort()) {
      const s = nt[id], c = cur[id];
      if (!c) { add("tasks", target.snapFile, id, "gone"); all = false; continue; }
      const now = loose ? c.loose : c.hash;
      if (s === now) { add("tasks", target.snapFile, id, "current"); continue; }
      const p = proveTask(s, sec.get(id) || [], id, loose);
      if (!p) { add("tasks", target.snapFile, id, "changed"); all = false; continue; }
      nt[id] = now; dirty = true; add("tasks", target.snapFile, id, "rehashed", p);
    }
    if (dirty) {
      const approved = { ...snap.approved, tasks: nt };
      // the approved set id follows only when every task of it is proven (else it keeps naming what was approved)
      if (all && Object.keys(cur).length === Object.keys(nt).length) approved.set = setHash(cur);
      writes.set(target.snapFile, { json: { ...snap, approved } });
    }
  }
  return { items, writes };
}

/** rehash(root, {dryRun, change}) -> {schema, ok, dryRun, written, counts, items}. Writes under the index lock. */
export async function rehash(root, { dryRun = false, change = null } = {}) {
  const run = async () => {
    const { items, writes } = await planRehash(root, { change });
    if (!dryRun) for (const [f, t] of writes) {
      if (typeof t === "string") await writeTextAtomic(join(root, f), t);
      else await writeJsonAtomic(join(root, f), t.json);
    }
    const count = (st) => items.filter((i) => i.status === st).length;
    return { schema: REHASH_SCHEMA, ok: true, dryRun, written: dryRun ? [] : [...writes.keys()], pending: dryRun ? [...writes.keys()] : [],
      counts: { rehashed: count("rehashed"), current: count("current"), changed: count("changed"), gone: count("gone") }, items };
  };
  return dryRun ? run() : withIndexLock(root, run);
}

/** Chat lines of a rehash result: one per entry that is not current, then the `_Rehash:_` summary. */
export function rehashLines(r) {
  const L = [];
  for (const i of r.items.filter((x) => x.status !== "current")) {
    if (i.status === "rehashed") L.push(`${r.dryRun ? "→" : "✅"} ${i.file} ${i.ref} — ${i.form} hash of the same text${i.via === "as is" ? "" : ` (${i.via})`}: ${r.dryRun ? "to rewrite" : "rewritten"}`);
    else if (i.status === "changed") L.push(`⚠️ ${i.file} ${i.ref} — differs from what was stored${i.why ? ` (${i.why}: not a hash form)` : ""}: kept`);
    else L.push(`· ${i.file} ${i.ref} — no such block or task now: kept`);
  }
  const c = r.counts;
  L.push(`_Rehash:_ ${c.rehashed} ${r.dryRun ? "to rewrite" : "rewritten"} · ${c.current} current · ${c.changed} kept (content differs) · ${c.gone} kept (gone)${r.dryRun ? " · dry run, nothing written" : ` · ${r.written.length} file(s) written`}`);
  return L;
}
