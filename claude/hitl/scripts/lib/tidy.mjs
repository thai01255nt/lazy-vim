// `hitl-index tidy` (0.31): the deterministic half of /hitl:tidy. start resolves targets and modes, says what is skipped
// and why, snapshots the files and removes argument blocks (non-args). When a symbol needs args or concise it stops there:
// the hitl:tidier agent rewrites (each edit guarded by the PreToolUse hook, tidycheck.mjs) and verify checks the run.
// Both end in finish: strip tags (clean-tags), delete the markers that are done, check drift and approvals, gate text. A
// failed check puts every file back. State: .hitl/index/.tidy/ (not committed). Where `--all` stands is never stored: it
// is read from the code and the lock on every start.
import { promises as fsp } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { h } from "./hash.mjs";
import { isTestFile, langOf } from "./config.mjs";
import { listFiles } from "./project.mjs";
import { readJson, writeJsonAtomic, writeTextAtomic } from "./fsutil.mjs";
import { computeDrift } from "./drift.mjs";
import { intentReport, reportSettings, scopeSymbols, touchingTasks } from "./intents.mjs";
import { argLines, pyParams, withoutArgs } from "./docargs.mjs";
import { strip } from "./strip.mjs";
import { AGENT_MODES, DEFAULT_MODES, MODES, modesError, needsAgent } from "./tidymark.mjs";
import { isTest, loadApi, planApproval, readLock } from "./lock.mjs";
import { readState } from "./state.mjs";
import { computeStatuses } from "./status.mjs";
import { changeOfFile } from "./tasksmd.mjs";
import { RUN_SCHEMA, fileProblems, problemText, runFile, tidyDir } from "./tidycheck.mjs";
import { attachMarkers, dropLines, findMarkers, readComments, withoutMarkers } from "./tidymarks.mjs";

export const TARGETS_REL = ".hitl/index/.tidy/targets.json";
const FN = new Set(["function", "method", "class"]), CALLABLE = new Set(["function", "method"]);
const uniq = (l) => [...new Set(l)];
const read = (root, rel) => fsp.readFile(join(root, rel), "utf8").catch(() => null);
const git = (root, args) => { const r = spawnSync("git", ["--no-optional-locks", ...args], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }); return r.status === 0 ? r.stdout : null; };
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

// ---------------------------------------------------------------- project state
async function load(root, config, { reindex = true, files = null } = {}) {
  const api = await loadApi();
  if (!api) throw new Error("hitl-index core (lib/api.mjs) not available");
  if (reindex) await api.updateIndex(root, files, files ? {} : { changedOnly: true });
  const index = (await api.readIndex(root)) || { symbols: {}, files: {} };
  const lock = await readLock(root), state = await readState(root);
  const tasks = (await api.readTasks(root).catch(() => [])) || [];
  return { api, index, lock, state, tasks, config, statuses: computeStatuses(index, lock, state, config, tasks) };
}

/** Uncommitted paths of the project outside .hitl/index: {path: content hash | null (deleted)}; null without git. */
async function workTree(root) {
  const out = git(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--", "."]);
  const prefix = git(root, ["rev-parse", "--show-prefix"])?.trim();
  if (out === null || prefix === undefined) return null;
  const tree = {};
  for (const e of out.split("\0").filter(Boolean)) {
    const rel = e.slice(3).slice(prefix.length);
    if (rel.startsWith(".hitl/index/")) continue;
    const t = await fsp.readFile(join(root, rel)).catch(() => null);
    tree[rel] = t === null ? null : h(t);
  }
  return tree;
}
/** Paths outside `mine` whose content differs from the snapshot `before` (a commit in between changes nothing). */
async function changedOutside(root, before, mine) {
  const now = await workTree(root), out = [];
  for (const p of uniq([...Object.keys(before), ...Object.keys(now || {})])) {
    if (mine.has(p)) continue;
    if (!(p in before)) { out.push(p); continue; }
    const t = await fsp.readFile(join(root, p)).catch(() => null);
    if ((t === null ? null : h(t)) !== before[p]) out.push(p);
  }
  return out.sort();
}
/** Only `hitl: tidy` marker lines tell the file from HEAD. */
async function onlyMarkersAdded(root, rel, config) {
  const head = git(root, ["show", `HEAD:./${rel}`]), text = await read(root, rel), lang = langOf(rel, config);
  const bare = (t) => withoutMarkers(t.replace(/\r\n/g, "\n"), lang);
  return head !== null && text !== null && bare(head) === bare(text);
}

// ---------------------------------------------------------------- targets
/** Code symbols a typed name can mean: `file#name` exactly, else every symbol with that name or ending in `.name`. */
export function candidates(index, ref) {
  if (ref.includes("#")) return index.symbols[ref] && index.symbols[ref].kind !== "suite" ? [ref] : [];
  const hit = Object.values(index.symbols).filter((s) => s.kind !== "suite" && (s.name === ref || s.name.endsWith(`.${ref}`)));
  const code = hit.filter((s) => !isTest(s));
  return (code.length ? code : hit).map((s) => s.id).sort();
}

/** Where a locked symbol is re-approved: {change} (`<change-id> intent`), or {task} for a quick task (no change). */
function approvalOf(ctx, id, change = null) {
  if (change) return { change };
  const owners = touchingTasks(ctx.index, ctx.lock, ctx.tasks, id, ctx.api);
  const T = ctx.lock.symbols[id]?.task ?? owners.at(-1);
  if (!T) return null;
  const c = ctx.tasks.find((t) => t.id === T)?.change ?? changeOfFile(ctx.lock.tasks[T]?.file || "").change;
  return c ? { change: c } : { task: T };
}
const planIntent = (ctx, by, symbols) => planApproval({ ...(by.change ? { changeId: by.change, stage: "intent" } : { taskId: by.task, stage: "skeleton", task: ctx.tasks.find((t) => t.id === by.task) }),
  symbols, by: "human", index: ctx.index, lock: ctx.lock, state: ctx.state, config: ctx.config, tasks: ctx.tasks, statuses: ctx.statuses, api: ctx.api });

/** Why the docstring of a symbol is not edited, or null. named: the user named or marked it, so unlocked code is fine. */
function docBlock(ctx, id, { named, change = null }) {
  const s = ctx.index.symbols[id], l = ctx.lock.symbols[id];
  if (!l && isTestFile(s.file, ctx.config)) return "it lives in a test file: tidy never edits tests";
  if ((l?.impl ?? s.tags?.impl) === "manual") return "human-owned (@impl manual), edit it yourself";
  const open = touchingTasks(ctx.index, ctx.lock, ctx.tasks, id, ctx.api).filter((t) => !ctx.lock.tasks[t]?.doneAt);
  if (open.length) return `${open.join(", ")} is not done (fix it in /hitl:skeleton ${open[0]})`;
  if (!readComments("", langOf(s.file, ctx.config))) return `no comment rules for the language of ${s.file}, so an edit cannot be checked`;
  if (!l) return named ? null : "not locked";
  const plan = planIntent(ctx, approvalOf(ctx, id, change), [id]);
  return plan.ok ? null : `its new docstring could not be approved: ${uniq(plan.reasons.map((r) => r.replace(`${s.name}: `, ""))).join("; ")} (see /hitl:sync)`;
}

/** The last thing a human approved here was an intent: findings that are still there are left on purpose. */
const reapproved = (ctx, r) => ctx.lock.symbols[r.id]?.intentLog?.at(-1)?.stage === "intent" && !r.intentChanged;
const proseFindings = (r) => r.ids.length + r.restates.length + r.history.length;

/** intentReport of exactly these symbols, also without a finding: Map id → row. */
async function report(ctx, root, only) {
  ctx.files ||= {};
  for (const f of uniq(only.map((id) => ctx.index.symbols[id].file))) ctx.files[f] ??= await read(root, f);
  ctx.settings ||= await reportSettings(root, ctx.config);
  const rows = intentReport({ index: ctx.index, lock: ctx.lock, tasks: ctx.tasks, api: ctx.api, files: ctx.files, only, keep: new Set(only), intentOnly: true, ...ctx.settings });
  return new Map(rows.map((x) => [x.id, x]));
}

/** Markers of the project with the symbol each stands before: [{file, line, modes, instruction, id, why?}]. */
export async function projectMarkers(root, config, index) {
  const out = [];
  for (const file of await listFiles(root, config)) {
    const text = await read(root, file);
    if (text === null) continue;
    const syms = Object.values(index.symbols).filter((s) => s.file === file);
    for (const m of attachMarkers(text, langOf(file, config), syms)) out.push({ file, ...m, ...(index.files[file]?.parseError ? { id: null, why: "the file does not parse" } : {}) });
  }
  return out;
}

/**
 * Symbols and modes a run asks for, before any skip: {ok, mode (kind of target), label, change?, ask: Map id → {modes,
 * instruction?, conflict?}, unattached?}. The modes of a marker win over the command's; without either: clean-tags.
 */
async function resolveTargets(ctx, root, { names, marked, all, modes = [], skip = [] }) {
  const kinds = [names.length > 0, marked, all].filter(Boolean).length;
  if (kinds !== 1) return fail(kinds ? "give one kind of target: a change id, symbols, --marked or --all" : "no target", { usage: true });
  if (skip.length && !all) return fail("--skip goes with --all", { usage: true });
  if (modesError(modes)) return fail(modesError(modes), { usage: true });
  const S = ctx.index.symbols, command = modes.length ? modes : DEFAULT_MODES;
  const each = (ids) => new Map(ids.map((id) => [id, { modes: command }]));
  if (marked) {
    const marks = await projectMarkers(root, ctx.config, ctx.index), ask = new Map();
    for (const m of marks.filter((x) => x.id)) { // several markers on one symbol add up
      const p = ask.get(m.id) ?? { modes: [], instruction: "" };
      ask.set(m.id, { modes: uniq([...p.modes, ...m.modes]), instruction: [p.instruction, m.instruction].filter(Boolean).join("; ") });
    }
    for (const a of ask.values()) { if (!a.modes.length) a.modes = command; a.conflict = modesError(a.modes); }
    return { ok: true, mode: "marked", label: "marked symbols", ask, unattached: marks.filter((x) => !x.id).map(({ file, line, why }) => ({ file, line, why })) };
  }
  if (all) return { ok: true, mode: "all", label: null, ask: each(tagged(ctx)) };
  const changes = uniq(ctx.tasks.map((t) => t.change).filter(Boolean)), hit = names.filter((n) => changes.includes(n));
  if (hit.length && names.length > 1) return fail(hit.length === names.length ? "one change per run" : `${hit[0]} is a change: do not mix it with symbols`, { usage: true });
  if (hit.length) return { ok: true, mode: "change", label: hit[0], change: hit[0], ask: each(scopeSymbols(ctx.index, ctx.lock, ctx.tasks.filter((t) => t.change === hit[0]), ctx.api)) };
  const picks = [], ambiguous = [], unknown = [];
  for (const n of names) { const c = candidates(ctx.index, n); if (c.length === 1) picks.push(c[0]); else if (c.length) ambiguous.push({ name: n, candidates: c }); else unknown.push(n); }
  if (unknown.length) return fail(`no change with tasks and no indexed symbol is named ${unknown.join(", ")}`, { unknown });
  if (ambiguous.length) return fail(ambiguous.map((x) => `${x.name} is ambiguous, name one of: ${x.candidates.join(", ")}`).join("\n"), { ambiguous });
  return { ok: true, mode: "symbols", label: uniq(picks).map((id) => S[id].name).join(", "), ask: each(uniq(picks)) };
}

/** Every symbol hitl knows: in a task, tagged @task, or locked (its tags may be stripped). Never a test. */
function tagged(ctx) {
  const S = ctx.index.symbols, out = new Set(scopeSymbols(ctx.index, ctx.lock, ctx.tasks, ctx.api));
  for (const s of Object.values(S)) if (!isTest(s) && s.kind !== "suite" && (s.tags?.task?.length || ctx.lock.symbols[s.id])) out.add(s.id);
  return [...out].sort();
}

/**
 * What each asked symbol gets: [{id, name, file, apply: [modes], blocked: [{mode, why}], idle: [{mode, why}], instruction}].
 * idle: nothing to do for that mode. For a change and --all only symbols that qualify count: args = an INTENT_ARGS
 * finding; concise = ids, restated contracts or history words in the prose, or args applies too; non-args = an argument
 * block; clean-tags = a bookkeeping tag. A named or marked symbol gets what was asked, finding or not.
 */
async function decide(ctx, root, t, dirty) {
  const S = ctx.index.symbols, ids = [...t.ask.keys()], named = t.mode === "marked" || t.mode === "symbols";
  const rows = await report(ctx, root, ids);
  const wantTags = ids.filter((id) => t.ask.get(id).modes.includes("clean-tags"));
  const tags = wantTags.length ? await strip(root, { symbols: wantTags, dryRun: true, config: ctx.config }) : { symbols: [], skipped: [] };
  const removable = new Set(tags.symbols.map((x) => x.id)), kept = new Map(tags.skipped.map((x) => [x.id, x.reason]));
  const leftOver = [], waiting = [], out = [];
  for (const id of ids) {
    const s = S[id], ask = t.ask.get(id), row = rows.get(id), x = { id, name: s.name, file: s.file, apply: [], blocked: [], idle: [], instruction: ask.instruction || null };
    out.push(x);
    const block = (modes, why) => { for (const mode of modes) x.blocked.push({ mode, why }); };
    if (ask.conflict) { block(ask.modes, ask.conflict); continue; }
    if (isTest(s)) { block(ask.modes, "a test: tidy never edits tests"); continue; }
    if (ctx.index.files[s.file]?.parseError) { block(ask.modes, `${s.file} does not parse`); continue; }
    if (x.instruction && !needsAgent(ask.modes)) { block(ask.modes, "its instruction needs args or concise"); continue; }
    const want = [];
    for (const mode of MODES.filter((m) => ask.modes.includes(m))) {
      const idle = (why) => x.idle.push({ mode, why });
      if (mode === "clean-tags") {
        if (removable.has(id)) want.push(mode); else if (kept.has(id)) block([mode], kept.get(id)); else idle("no hitl bookkeeping tag");
      } else if (mode === "non-args") {
        const a = withoutArgs(ctx.files[s.file] ?? "", s, langOf(s.file, ctx.config));
        if (a.text !== undefined) want.push(mode); else if (a.skip && (named || a.has)) block([mode], a.skip); else idle(a.idle ?? a.skip);
      } else if (mode === "args") {
        const none = !CALLABLE.has(s.kind) || (/\.pyi?$/.test(s.file) && pyParams(s.signature, s.name)?.length === 0);
        if (none) idle("it has no parameters");
        else if (named || row.args.length) want.push(mode); else idle("no INTENT_ARGS finding");
      } else if (named || proseFindings(row) || want.includes("args")) want.push(mode); else idle("no finding in its prose");
    }
    if (t.mode === "all" && ask.modes.some((m) => m !== "clean-tags")) {
      // rewritten and not approved yet; or approved with these findings left
      if (row.intentChanged) { waiting.push(s.name); want.splice(0, want.length, ...want.filter((m) => m === "clean-tags")); }
      else if (needsAgent(want) && reapproved(ctx, row) && !(want.includes("args") && row.args.some((a) => a.kind === "no-block"))) { leftOver.push(id); want.splice(0, want.length, ...want.filter((m) => !AGENT_MODES.includes(m))); }
    }
    const docModes = want.filter((m) => m !== "clean-tags"), why = docModes.length ? docBlock(ctx, id, { named, change: t.change }) : null;
    if (why) block(docModes, why);
    x.apply = want.filter((m) => m === "clean-tags" || !why);
    if (x.instruction && !needsAgent(x.apply)) x.apply = []; // the marker stays, so nothing of it is done
    if (x.apply.length && (await dirty(s.file))) { x.dirty = true; block(x.apply, `${s.file} has uncommitted changes${t.mode === "marked" ? " besides markers" : ""}: commit or stash them first`); x.apply = []; }
  }
  return { list: out, rows, leftOver, waiting };
}

/** One line per reason: "why", or "mode, mode: why" when the modes differ. */
function skipRow(x) {
  const by = new Map();
  for (const b of [...x.blocked, ...(x.apply.length || x.blocked.length ? [] : x.idle)]) by.set(b.why, [...(by.get(b.why) ?? []), b.mode]);
  const one = by.size === 1 && !x.apply.length;
  return { id: x.id, name: x.name, file: x.file, why: [...by].map(([why, m]) => (one ? why : `${m.join(", ")}: ${why}`)).join(" · ") };
}

// ---------------------------------------------------------------- start
/**
 * start(root, {names, marked, all, modes, skip, dryRun, config}) → {ok, state, mode, label, …}. state: "ready" (the run
 * is open and TARGETS_REL holds what the tidier reads), "done" (no agent needed: the result of finish), "clean" (nothing
 * to do) or "none" (every target skipped).
 */
export async function startTidy(root, opts) {
  const { config, dryRun = false } = opts;
  const tree = await workTree(root);
  if (!tree) return fail("not a git repository: tidy needs committed files as its revert point");
  const old = await readJson(runFile(root), null);
  if (old?.state === "open" && !dryRun) {
    for (const [f, x] of Object.entries(old.files)) if ((await read(root, f)) !== x.undo) return fail(`a tidy run (${old.label}) left unchecked edits in ${f}: hitl-index tidy verify, or hitl-index tidy revert`);
  }
  let ctx = await load(root, config);
  const t = await resolveTargets(ctx, root, { names: [], ...opts });
  if (!t.ok) return t;
  const cache = new Map(), dirty = async (f) => {
    if (!cache.has(f)) cache.set(f, f in tree && !(t.mode === "marked" && (await onlyMarkersAdded(root, f, config))));
    return cache.get(f);
  };
  const all = t.mode === "all", named = t.mode === "marked" || t.mode === "symbols";
  const { list, rows, leftOver, waiting } = await decide(ctx, root, t, dirty);
  const dirtyFiles = uniq(list.filter((x) => x.dirty).map((x) => x.file));
  if (dirtyFiles.length && !all && t.mode !== "marked") return fail(`commit or stash the changes in ${dirtyFiles.join(", ")} first (tidy needs a clean revert point)`, { dirty: dirtyFiles });

  let picked = list, extra = {};
  if (all) { // the first change, in the order of the tasks files, that has something to do
    const order = new Map(ctx.tasks.map((x, i) => [x.change ?? x.file, i]).reverse()), groups = new Map();
    const keyOf = (id) => { const by = approvalOf(ctx, id); return by?.change ?? ctx.tasks.find((x) => x.id === by?.task)?.file ?? "(no change)"; };
    for (const x of list.filter((y) => y.apply.length || y.blocked.length)) { const k = keyOf(x.id); groups.set(k, [...(groups.get(k) ?? []), x]); }
    const queue = [...groups].filter(([k]) => !(opts.skip ?? []).includes(k)).sort(([a], [b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || a.localeCompare(b));
    const at = queue.findIndex(([, l]) => l.some((x) => x.apply.length)), busy = (l) => l.filter((x) => x.apply.length).length;
    if (at >= 0) { t.label = queue[at][0]; t.change = ctx.tasks.some((x) => x.change === t.label) ? t.label : null; }
    picked = at >= 0 ? queue[at][1] : [];
    const left = new Map();
    for (const id of leftOver) { const k = keyOf(id); left.set(k, [...(left.get(k) ?? []), ctx.index.symbols[id].name]); }
    extra = { queue: at < 0 ? [] : queue.slice(at + 1).filter(([, l]) => busy(l)).map(([change, l]) => ({ change, symbols: busy(l) })),
      blocked: queue.filter(([, l], i) => i !== at && !busy(l)).map(([change, l]) => ({ change, skipped: l.map(skipRow) })),
      waiting, left: [...left].map(([change, names]) => ({ change, names })),
      untagged: Object.values(ctx.index.symbols).filter((s) => FN.has(s.kind) && !t.ask.has(s.id) && !isTestFile(s.file, config)).length };
  }
  const targets = picked.filter((x) => x.apply.length);
  const skipped = picked.filter((x) => x.blocked.length || (named && !x.apply.length)).map(skipRow);
  const out = { ok: true, state: targets.length ? "ready" : skipped.length || extra.blocked?.length || t.unattached?.length ? "none" : "clean", mode: t.mode, label: t.label, ...(t.change ? { change: t.change } : {}),
    modes: opts.modes?.length ? opts.modes : DEFAULT_MODES, targets: targets.map((x) => ({ id: x.id, name: x.name, file: x.file, line: rows.get(x.id).line, modes: x.apply, instruction: x.instruction, locked: rows.get(x.id).locked })),
    skipped, ...(t.unattached ? { unattached: t.unattached } : {}), ...(all ? extra : {}),
    stepComments: (all ? picked : list).reduce((n, x) => n + rows.get(x.id).steps.length, 0), dryRun };
  if (!targets.length || dryRun) return out;

  const files = {};
  for (const f of uniq(targets.map((x) => x.file))) { const text = await read(root, f); files[f] = { first: text, undo: text, base: text }; }
  const run = { schema: RUN_SCHEMA, state: "open", ...Object.fromEntries(["mode", "label", "modes", "skipped", "stepComments"].map((k) => [k, out[k]])), change: t.change ?? null, unattached: t.unattached ?? [], all: all ? extra : null,
    targets: Object.fromEntries(targets.map((x) => [x.id, { modes: x.apply, blocked: x.blocked.length > 0, intentHash: ctx.index.symbols[x.id].intentHash }])), files, tree, drift: await driftKeys(root, Object.keys(files)) };
  await saveRun(root, run);

  // non-args first: concise then works on a doc without the block
  const cutArgs = targets.filter((x) => x.apply.includes("non-args"));
  if (cutArgs.length) {
    const reasons = [];
    for (const f of uniq(cutArgs.map((x) => x.file))) {
      let text = files[f].first;
      for (const s of cutArgs.filter((x) => x.file === f).map((x) => ctx.index.symbols[x.id]).sort((a, b) => b.docSpan.start - a.docSpan.start)) text = withoutArgs(text, s, langOf(f, config)).text ?? text;
      for (const p of await fileProblems({ root, file: f, before: files[f].first, after: text, targets: Object.fromEntries(cutArgs.map((x) => [x.id, { modes: ["args"] }])), api: ctx.api, config })) reasons.push(`${f}: ${problemText(p)}`);
      files[f].base = text;
    }
    if (reasons.length) { await saveRun(root, { ...run, state: "reverted" }); return fail(`the argument blocks cannot be removed, nothing changed: ${reasons.join("; ")}`, { reasons }); }
    for (const [f, x] of Object.entries(files)) if (x.base !== x.first) await fsp.writeFile(join(root, f), x.base);
    await saveRun(root, run);
    ctx = await load(root, config, { files: Object.keys(files) });
  }
  const forAgent = targets.filter((x) => needsAgent(x.apply));
  if (!forAgent.length) { const r = await finish(root, run, config); return r.ok ? { ...r, state: "done" } : r; }
  const now = await report(ctx, root, forAgent.map((x) => x.id));
  await writeJsonAtomic(join(tidyDir(root), "targets.json"), { targets: forAgent.map((x) => {
    const { ids, restates, history, args, kind, line } = now.get(x.id), s = ctx.index.symbols[x.id], lang = langOf(x.file, config);
    const doc = s.docSpan ? ctx.files[x.file].split(/\r?\n/).slice(s.docSpan.start - 1, s.docSpan.end) : [];
    return { name: x.name, file: x.file, line, kind, modes: x.apply.filter((m) => AGENT_MODES.includes(m)), instruction: x.instruction, signature: s.signature, hasArgumentBlock: argLines(doc, lang).length > 0, ids, restates, history, args };
  }) });
  return { ...out, targetsFile: TARGETS_REL };
}
const saveRun = (root, run) => writeJsonAtomic(runFile(root), run);
const driftKey = (i) => `${i.code}|${i.symbol ?? i.file}`;
const driftKeys = async (root, files) => (await computeDrift(root, { files })).items.map(driftKey);

// ---------------------------------------------------------------- verify / reopen / revert
async function putBack(root, run, field, config) {
  const api = await loadApi(), saved = [];
  for (const [f, x] of Object.entries(run.files)) {
    const now = await read(root, f);
    if (now === x[field]) continue;
    if (now !== null) { await writeTextAtomic(join(tidyDir(root), "discarded", f), now); saved.push(`.hitl/index/.tidy/discarded/${f}`); }
    // written in place: the file keeps its mode and a symlink stays one
    await fsp.writeFile(join(root, f), x[field]);
  }
  await api.updateIndex(root, Object.keys(run.files), {});
  return saved;
}

const openRun = async (root) => { const run = await readJson(runFile(root), null); return run?.schema === RUN_SCHEMA && run.state !== "reverted" ? run : null; };

/** Undo the run: every file as it was at start, markers included. The text it replaces is kept under .tidy/discarded/. */
export async function revertTidy(root, { config }) {
  const run = await openRun(root);
  if (!run) return fail("no tidy run to revert");
  const saved = await putBack(root, run, "first", config);
  await saveRun(root, { ...run, state: "reverted" });
  return { ok: true, label: run.label, files: Object.keys(run.files), saved };
}

/** Before a change the human asked for at the gate: the files as they are now (their own edits too) become the revert point. */
export async function reopenTidy(root, { config }) {
  const run = await openRun(root);
  if (!run) return fail("no tidy run to go on with: start one");
  if (run.state === "open") return fail("the run is not verified yet: hitl-index tidy verify");
  const api = await loadApi();
  if (!Object.values(run.targets).some((x) => needsAgent(x.modes))) return fail("no docstring was rewritten in this run: start one with --args or --concise");
  for (const [f, x] of Object.entries(run.files)) { x.base = x.undo = await read(root, f); if (x.base === null) return fail(`${f} is gone`); }
  await api.updateIndex(root, Object.keys(run.files), {});
  run.tree = await workTree(root); run.drift = await driftKeys(root, Object.keys(run.files)); run.state = "open";
  await saveRun(root, run);
  return { ok: true, label: run.label, targets: Object.keys(run.targets).filter((id) => needsAgent(run.targets[id].modes)), targetsFile: TARGETS_REL };
}

/** The doc of a symbol as source lines, marker lines left out. */
function docText(text, sym, lang) {
  if (!sym?.docSpan) return [];
  const marks = new Set(findMarkers(text, lang).map((m) => m.line));
  return text.split(/\r?\n/).map((l, i) => [l, i + 1]).slice(sym.docSpan.start - 1, sym.docSpan.end).filter(([, n]) => !marks.has(n)).map(([l]) => l.trimEnd());
}
/** Line diff: ["  same", "- old", "+ new"]. */
function lineDiff(a, b) {
  const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0)), out = [];
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  for (let i = 0, j = 0; i < n || j < m;) {
    if (i < n && j < m && a[i] === b[j]) { out.push(`  ${a[i++]}`); j++; } else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) out.push(`- ${a[i++]}`); else out.push(`+ ${b[j++]}`);
  }
  return out;
}

/**
 * Check what the tidier did and finish the run. Fails, and puts every file back, when anything but the docstring prose and
 * argument blocks of the targets changed, or when finish fails.
 */
export async function verifyTidy(root, { config }) {
  const run = await openRun(root);
  if (!run) return fail("no tidy run to verify: start one");
  if (run.state !== "open") return fail("already verified: hitl-index tidy reopen before further edits");
  const api = await loadApi(), reasons = [];
  for (const [f, x] of Object.entries(run.files)) {
    const now = await read(root, f);
    if (now === null) { reasons.push(`${f} is gone`); continue; }
    for (const p of await fileProblems({ root, file: f, before: x.base, after: now, targets: run.targets, api, config })) reasons.push(`${f}: ${problemText(p)}`);
  }
  return finish(root, run, config, reasons);
}

/**
 * The end of every run: another file of the working tree changed → fail; strip tags; delete the markers that are done; any
 * new drift item other than INTENT_CHANGED of a target, or an approval that would be refused → fail. A failure puts every
 * file back to where this round started.
 * → {ok, label, rewritten: [{id, name, file, line, modes, diff, tags, left, …}], unchanged, approvals, …} | {ok: false, reasons}
 */
async function finish(root, run, config, reasons = []) {
  const files = Object.keys(run.files), ids = Object.keys(run.targets);
  const outside = await changedOutside(root, run.tree, new Set(files));
  if (outside.length) reasons.push(`files outside this run changed: ${outside.join(", ")} (left as they are: check them yourself)`);
  const undo = async () => {
    const saved = await putBack(root, run, "undo", config);
    await saveRun(root, { ...run, state: "reverted" });
    return fail(`tidy reverted: ${reasons.join("; ")}`, { reasons, saved, outside });
  };
  if (reasons.length) return undo();

  const cleaned = new Map(), forTags = ids.filter((id) => run.targets[id].modes.includes("clean-tags"));
  if (forTags.length) {
    await (await loadApi()).updateIndex(root, files, {});
    const s = await strip(root, { symbols: forTags, config });
    if (!s.ok) { reasons.push(`the tags could not be removed: ${s.error}`); return undo(); }
    for (const x of s.symbols) cleaned.set(x.id, x.removed);
  }
  let ctx = await load(root, config, { files });
  const symbolsOf = (f) => Object.values(ctx.index.symbols).filter((s) => s.file === f);
  const rewritten = [], unchanged = [], markers = [];
  for (const f of files) {
    const lang = langOf(f, config), [w] = await ctx.api.parseSources(root, [{ path: f, content: run.files[f].first }], config), old = new Map(w.symbols.map((s) => [s.id, s])), now = await read(root, f);
    for (const id of ids.filter((i) => old.has(i))) {
      const s = ctx.index.symbols[id], t = run.targets[id], l = ctx.lock.symbols[id];
      if (!s) { reasons.push(`${id} is gone`); continue; }
      const a = docText(run.files[f].first, old.get(id), lang), b = docText(now, s, lang);
      if (a.join("\n") === b.join("\n")) { unchanged.push({ id, name: s.name, file: f }); continue; }
      rewritten.push({ id, name: s.name, file: f, modes: t.modes, locked: !!l, intentChanged: !!l && l.intentHash !== s.intentHash && t.intentHash !== s.intentHash,
        tags: uniq([...(cleaned.get(id) ?? []), ...(t.tags ?? [])]), diff: lineDiff(a, b), proseChanged: old.get(id).intentHash !== s.intentHash });
      if (cleaned.has(id)) t.tags = cleaned.get(id); // a later round strips nothing: keep it for its gate
    }
    // a marker is done when its symbol changed and none of its modes was refused
    const done = new Set(rewritten.filter((r) => !run.targets[r.id].blocked).map((r) => r.id));
    const gone = attachMarkers(now, lang, symbolsOf(f)).filter((m) => done.has(m.id)).map((m) => m.line);
    if (gone.length) { await fsp.writeFile(join(root, f), dropLines(now, gone)); markers.push({ file: f, lines: gone.length }); }
  }
  if (markers.length) ctx = await load(root, config, { files: markers.map((m) => m.file) });
  const known = new Set(run.drift);
  for (const i of (await computeDrift(root, { files })).items)
    if (!known.has(driftKey(i)) && !(i.code === "INTENT_CHANGED" && run.targets[i.symbol])) reasons.push(`new drift ${i.code}: ${i.message}`);
  const approvals = reasons.length ? [] : approvalCommands(ctx, run, rewritten, reasons);
  if (reasons.length) return undo();

  const left = await report(ctx, root, rewritten.map((r) => r.id));
  for (const r of rewritten) {
    const x = left.get(r.id), has = (m) => r.modes.includes(m);
    r.line = x.line;
    r.left = [...(has("concise") ? [...x.ids.map((i) => `id ${i} in prose`), ...x.restates.map((m) => `restates ${m.collaboratorName}: ${m.sentence}`), ...x.history.map((y) => `history wording: "${y.phrase}"`)] : []),
      ...(has("args") || has("non-args") ? x.args.map((a) => `INTENT_ARGS: ${a.why}`) : [])];
  }
  await saveRun(root, { ...run, state: "verified" });
  return { ok: true, mode: run.mode, label: run.label, change: run.change, modes: run.modes, all: run.all, rewritten, unchanged, skipped: run.skipped, unattached: run.unattached, stepComments: run.stepComments, approvals, markers };
}

/** One approve command per affected change (quick tasks: per task); the symbol list only where it narrows the approval. */
function approvalCommands(ctx, run, rewritten, reasons) {
  const groups = new Map(), names = Object.values(ctx.index.symbols).map((s) => s.name);
  for (const r of rewritten.filter((x) => x.intentChanged)) {
    const by = approvalOf(ctx, r.id, run.change), key = by.change ?? by.task;
    if (!groups.has(key)) groups.set(key, { ...by, ids: [] });
    groups.get(key).ids.push(r.id);
  }
  const out = [];
  for (const g of groups.values()) {
    const plan = planIntent(ctx, g, g.ids);
    if (!plan.ok) { reasons.push(`the approval would be refused: ${plan.reasons.join("; ")}`); continue; }
    const whole = g.change ? planIntent(ctx, g, null) : null;
    const narrow = !whole?.ok || whole.changes.symbols.changed.length !== g.ids.length;
    const short = g.ids.map((id) => { const n = ctx.index.symbols[id].name; return names.filter((x) => x === n || x.endsWith(`.${n}`)).length === 1 ? n : id; });
    out.push({ ...(g.change ? { change: g.change } : { task: g.task }), symbols: short, command: `/hitl:approve ${g.change ? `${g.change} intent` : `${g.task} skeleton`}${narrow ? ` ${short.join(" ")}` : ""}` });
  }
  return out;
}

/** TIDY_MARKER warnings of a commit: markers in the staged text of source files. */
export async function stagedMarkers(root, config) {
  const out = [];
  for (const f of (git(root, ["diff", "--cached", "--name-only", "--relative", "--diff-filter=ACMR", "-z"]) || "").split("\0").filter(Boolean)) {
    const lang = langOf(f, config), text = lang && git(root, ["show", `:./${f}`]);
    for (const m of text ? findMarkers(text, lang) : [])
      out.push({ level: "warn", code: "TIDY_MARKER", symbol: null, file: f, line: m.line, task: null, message: `${f}:${m.line} still has a \`hitl: tidy\` marker: run /hitl:tidy --marked, or delete the line`, affected: [] });
  }
  return out;
}
