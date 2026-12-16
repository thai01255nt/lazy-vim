// Tasks markdown parser + checker (§E.4; design v3 §2.9, §5.3).
// Task docs live in `.hitl/changes/<id>/tasks.md` (active change), `.hitl/archive/<date>-<id>/tasks.md` (archived)
// and `.hitl/tasks/*.md` (quick tasks + v0.5 legacy files linked with `← Planning:`). A quick file (`← Change: none`)
// has its own key since 0.13.2: `← Change: none | key: QFLT`, task `QFLT-T1`.
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { paths } from "./project.mjs";
import { exists, readJson } from "./fsutil.mjs";
import { readPlanning, statusText } from "./planningmd.mjs";
import { HITL_PREFIX } from "./paths.mjs";
import { logicalLines } from "./mdlines.mjs";
import { checkCoveredAcRefs, checkTestPlan, parseTestCell } from "./testplan.mjs";
import { AC_ID_RE, AC_ID_SRC, ARCHIVE_DIR_RE, CHANGE_KEY_RE, DEC_ID_RE, LEGACY_DEC_RE, QUICK_KEY, SPECREF_SRC, TASK_ID_SRC, formatTaskId, isChangeId, parseId, parseTaskId } from "./specids.mjs";

const REF = `(?:${SPECREF_SRC}|R-\\d+)`;
/** 0.17 amendments: `<KEY>-A<n>` (shared/task-changes.md); the work kinds of an amend task set, in their order. */
export const AMEND_ID_SRC = "[A-Z]{2,5}-A\\d+";
export const AMEND_ID_RE = new RegExp(`^${AMEND_ID_SRC}$`);
export const TASK_KINDS = ["prep", "expand", "migrate", "switch", "contract", "revert"];
/** 0.18: kinds of a temporary item (`**Temp**: <name> (<type>) — <what>`); removing a data, api or event item needs a
 *  deploy boundary (`deploy:` later than the deploy of the task that added it) when the old behaviour is released. */
export const TEMP_TYPES = ["data", "api", "event", "flag", "shim"];
export const TEMP_NEEDS_DEPLOY = ["data", "api", "event"];
/** 0.21: a file under `.hitl/tasks/` that is a tasks doc (a quick file or a v0.5 file), not a quick file's tasks brief
 *  (`quick-<slug>-brief.md`). Every reader of `.hitl/tasks/*.md` filters with it. */
export const isTasksDocName = (n) => String(n).endsWith(".md") && !String(n).endsWith("-brief.md");
/** Task statuses the CLI writes into the meta line; `dropped` is written only by `hitl-index tasks drop`. */
export const DROPPED = "dropped";
const CHANGE_FILE_RE = new RegExp(`^${HITL_PREFIX.replace(".", "\\.")}changes/([^/]+)/tasks\\.md$`);
const ARCHIVE_FILE_RE = new RegExp(`^${HITL_PREFIX.replace(".", "\\.")}archive/([^/]+)/tasks\\.md$`);

const RXN = {
  heading: new RegExp(`^## (${TASK_ID_SRC}) (.+)$`),
  legacyHeading: /^## (T-\d+) (.+)$/,
  meta: new RegExp(`^- prio: (P[0-3]) \\| risk: (low|high)(?: \\(([^)]*)\\))? \\| impl: (agent|manual|mixed) \\| blocked-by: (none|${TASK_ID_SRC}(?:, ?${TASK_ID_SRC})*)(?: \\| amend: (${AMEND_ID_SRC}))?(?: \\| kind: ([a-z]+))?(?: \\| deploy: (\\d+))? \\| status: ([a-z-]+)$`),
  ac: new RegExp(`^- \\[( |x)\\] (${AC_ID_SRC})(?: \\((${REF}(?:, ?${REF})*)\\))? (.+)$`),
  why: /^\*\*Why\*\*: ?(.*)$/,
  dropped: /^\*\*Dropped\*\*: ?(.*)$/,
  // 0.18 (shared/formats/parallel-change.md): a temporary item an amend task introduces, and the items a contract removes
  temp: /^\*\*Temp\*\*: ?`?([\w.$:/#-]+)`? \((data|api|event|flag|shim)\)(?: [—–-] (.*))?$/,
  removes: /^\*\*Removes\*\*: ?(.+)$/,
  superseded: new RegExp(`^- superseded: (${AC_ID_SRC}) → (none|${TASK_ID_SRC}(?:\\.AC\\d+)?)(?: \\((${AMEND_ID_SRC})\\))?$`),
  // 0.30: an optional `notest` / `notest: <reason>` cell after impl (the human's order: no test for this symbol)
  symbol: /^(\d+)\. \[( |x)\] `([^`]+)` \| (new|modify|remove) \| `([^`]+)` \| impl: (agent|manual|test-author)( \| notest(?::\s*([^|]*?))?)? \| (.+)$/,
  planning: /^← Planning: (\S+)$/,
  change: /^← Change: (\S+)(?: \| key: (\S+))?$/,
  status: /^> status: (draft|approved)/,
};
/** 0.27: how a tasks file is read as logical lines (lib/mdlines.mjs): list items with their continuation lines, and a
 *  `**Why**:`/`**Temp**:`/`**Removes**:`/`**Dropped**:` line a formatter joined onto the list item above split off. */
export const TASKS_LINES = { list: true, split: [/\*\*(?:Why|Temp|Removes|Dropped)\*\*:/] };
const SYMREF = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)?$/;
/** A line that ends a **Why** paragraph (a block start: heading, list item, table, quote, comment, fence, `**X**:`). */
const WHY_END = /^(?:#|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|\||>|<!--|```|~~~|\*\*[A-Z][\w ]*\*\*:)/;
const decisionsOf = (why) => [...new Set(why.match(/\b(?:[A-Z]{2,5}-D\d+|D-\d+)\b/g) || [])];
// `migrate --specs` reads v0.5 task files whose ids are still pre-0.13 `T-n` (migrate --ids renumbers them later)
const LT = `(?:${TASK_ID_SRC}|T-\\d+)`;
const RX_LEGACY = { ...RXN,
  heading: new RegExp(`^## (${LT}) (.+)$`), legacyHeading: /^\0$/,
  meta: new RegExp(`^- prio: (P[0-3]) \\| risk: (low|high)(?: \\(([^)]*)\\))? \\| impl: (agent|manual|mixed) \\| blocked-by: (none|${LT}(?:, ?${LT})*)(?: \\| amend: (${AMEND_ID_SRC}))?(?: \\| kind: ([a-z]+))?(?: \\| deploy: (\\d+))? \\| status: ([a-z-]+)$`),
  ac: new RegExp(`^- \\[( |x)\\] (${LT}\\.AC\\d+)(?: \\((${REF}(?:, ?${REF})*)\\))? (.+)$`) };

/** Change id and archived flag implied by a tasks file location; {change:null} for `.hitl/tasks/*.md`. */
export function changeOfFile(file) {
  const f = String(file || "");
  let m;
  if ((m = CHANGE_FILE_RE.exec(f))) return { change: m[1], archived: false, dir: `${HITL_PREFIX}changes/${m[1]}` };
  if ((m = ARCHIVE_FILE_RE.exec(f))) return { change: ARCHIVE_DIR_RE.exec(m[1])?.[2] ?? m[1], archived: true, dir: `${HITL_PREFIX}archive/${m[1]}` };
  return { change: null, archived: false, dir: null };
}

/**
 * Archived change of task T, or null. The tasks docs decide first (an active doc holding T wins over an archived one);
 * a task in no doc falls back to the lock: `lock.tasks[T].change` with `archivedAt` (written by archive), else the
 * archive path of `lock.tasks[T].file`. A lock file still pointing at `.hitl/changes/<id>/` resolves through the docs.
 */
export function archivedChangeOf(lock, tasks, T) {
  if (!T) return null;
  const docs = (tasks || []).filter((t) => t.id === T);
  if (docs.length) {
    if (docs.some((t) => !t.archived)) return null;
    return docs[0].change || changeOfFile(docs[0].file).change || null;
  }
  const lt = lock?.tasks?.[T];
  if (!lt) return null;
  if (lt.archivedAt && lt.change) return lt.change;
  const loc = changeOfFile(lt.file || "");
  return loc.archived ? loc.change : null;
}
/** True when task T belongs to an archived change (frozen history). */
export const isArchivedTask = (lock, tasks, T) => !!archivedChangeOf(lock, tasks, T);

/**
 * parseTasksMd(text, file) -> {file, planning, change, archived, changeDir, status, tasks: Task[]}
 * `change` comes from `← Change: <id>` (else from the file location); `planning` only from the legacy `← Planning:`.
 * `key`: a quick file's own key (`← Change: none | key: QFLT`), also on each task as `quickKey`; `quick`: a tasks file
 * under `.hitl/tasks/` with no change and no planning link.
 * AC refs: `(ACC-R5.S1, ACC-BR1)` spec refs and legacy `(R-1)`; `ac.reqs` holds all of them. `line` (1-based) on a task
 * (its `## <id>` heading) and on an AC (its `- [ ]` line).
 */
export function parseTasksMd(text, file, { legacy = false } = {}) {
  const RX = legacy ? RX_LEGACY : RXN;
  const loc = changeOfFile(file);
  const doc = { file, planning: null, change: null, key: null, staleKey: null, quick: false, archived: loc.archived, changeDir: loc.dir, status: null, tasks: [], legacyIds: [] };
  let keyError = null;
  let task = null, section = null;
  // 0.27: logical lines — a record a formatter wrapped (meta line, AC, symbol row, **Why**/**Temp**…) is read whole
  for (const rec of logicalLines(text, TASKS_LINES)) {
    const n = rec.line;
    const line = rec.text;
    let m;
    if ((m = line.match(RX.heading))) {
      task = { id: m[1], title: m[2].trim(), file, line: n, planning: doc.planning, prio: null, risk: null, riskReasons: [], impl: null, blockedBy: [], status: null,
        amend: null, kind: null, deploy: null, dropped: null, superseded: [], temps: [], removes: [],
        why: null, decisions: [], acs: [], symbols: [], testPlan: [], parseErrors: [], _meta: false };
      doc.tasks.push(task);
      section = null;
      continue;
    }
    if ((m = line.match(RX.legacyHeading))) { doc.legacyIds.push(m[1]); task = null; section = null; continue; }
    if (/^## /.test(line)) { task = null; section = null; continue; }
    if (!task) {
      if ((m = line.match(RX.planning))) doc.planning = m[1];
      else if ((m = line.match(RX.change))) {
        doc.change = m[1] === "none" ? "none" : m[1];
        // a quick file moved into a change (`← Change: feat-x | key: QFLT`): the old key is ignored; its ids no
        // longer match the change key (TASK_KEY_MISMATCH) until `migrate --ids` renumbers them and drops the key
        if (m[2] && m[1] !== "none") doc.staleKey = m[2];
        else if (m[2] && !CHANGE_KEY_RE.test(m[2])) keyError = `quick-file key "${m[2]}" must be 2–5 upper-case letters (A–Z)`;
        else if (m[2]) doc.key = m[2];
      }
      else if ((m = line.match(RX.status)) && !doc.status) doc.status = m[1];
      continue;
    }
    // 0.21.2: a **Why** paragraph that wraps over several lines is one Why (its lines joined by a space)
    if (task._whyOpen) {
      const s = line.trim();
      if (!section && s && !WHY_END.test(s)) { task.why = `${task.why} ${s}`.trim(); task.decisions = decisionsOf(task.why); continue; }
      task._whyOpen = false;
    }
    if ((m = line.match(/^### (.+)$/))) { section = m[1].trim().toLowerCase(); continue; }
    if (!section && task.why === null && (m = line.trimStart().match(RX.why))) { // 0.14.1: a formatter indents it under the meta list
      task.why = m[1].trim();
      task.decisions = decisionsOf(task.why);
      task._whyOpen = true;
      continue;
    }
    if (!section && task.dropped === null && (m = line.trimStart().match(RX.dropped))) { task.dropped = m[1].trim() || ""; continue; }
    if (!section && (m = line.trimStart().match(RX.temp))) { task.temps.push({ name: m[1], type: m[2], what: (m[3] || "").trim() }); continue; }
    if (!section && /^\*\*Temp\*\*:/.test(line.trimStart())) { task.parseErrors.push(`malformed Temp line (want "**Temp**: <name> (${TEMP_TYPES.join("|")}) — <what>"): ${line.trim()}`); continue; }
    if (!section && (m = line.trimStart().match(RX.removes))) { task.removes.push(...m[1].split(",").map((x) => x.trim().replace(/^`|`$/g, "")).filter(Boolean)); continue; }
    if (!section && /^- prio:/.test(line)) {
      if ((m = line.match(RX.meta))) {
        Object.assign(task, { prio: m[1], risk: m[2], riskReasons: m[3] ? m[3].split(",").map((s) => s.trim()).filter(Boolean) : [], impl: m[4],
          blockedBy: m[5] === "none" ? [] : m[5].split(",").map((s) => s.trim()), amend: m[6] || null, kind: m[7] || null, deploy: m[8] ? Number(m[8]) : null, status: m[9], _meta: true });
      } else task.parseErrors.push(`malformed meta line: ${line}`);
      continue;
    }
    if (section === "acceptance criteria" && (m = line.match(RX.ac))) {
      const bad = !m[3] && /^\(([A-Za-z]\w*-[A-Za-z]*\d[\w.]*(?:, ?[A-Za-z]\w*-[A-Za-z]*\d[\w.]*)*)\) /.exec(m[4]);
      if (bad) task.parseErrors.push(`malformed AC ref (${bad[1]}) in ${m[2]}: use spec ids like PWR-R1.S1 (or legacy R-n)`);
      task.acs.push({ id: m[2], reqs: m[3] ? m[3].split(/, ?/) : [], text: m[4].trim(), done: m[1] === "x", line: n });
    }
    else if (section === "acceptance criteria" && /^- \[/.test(line)) task.parseErrors.push(`malformed AC line: ${line}`);
    else if (section === "acceptance criteria" && (m = line.match(RX.superseded))) task.superseded.push({ ac: m[1], by: m[2], amend: m[3] || null });
    else if (section === "acceptance criteria" && /^- superseded:/.test(line)) task.parseErrors.push(`malformed superseded line (want "- superseded: <AC id> → <new AC or task id | none> (<KEY>-A<n>)"): ${line}`);
    else if (section === "symbols" && (m = line.match(RX.symbol)))
      task.symbols.push({ order: Number(m[1]), ref: m[3], change: m[4], file: m[5], impl: m[6], purpose: m[9].trim(), done: m[2] === "x", ...(m[7] ? { notest: (m[8] || "").trim() } : {}) });
    else if (section === "symbols" && /^\d+\. /.test(line)) task.parseErrors.push(`malformed symbol line: ${line}`);
    else if (section === "test plan" && /^\|/.test(line)) {
      const cells = splitRow(line);
      if (cells[0]?.toLowerCase() === "ac") { task._cols = cells.map((c) => c.toLowerCase()); continue; }
      if (cells.length < 5 || /^:?-+:?$/.test(cells[0])) continue;
      task.testPlan.push(testPlanRow(cells, task._cols));
    }
  }
  if (doc.change === "none") doc.change = null;
  else if (!doc.change && loc.change && !doc.planning) doc.change = loc.change;
  doc.quick = !doc.change && !doc.changeDir && !doc.planning;
  if (!doc.quick) doc.key = null;
  for (const t of doc.tasks) {
    t.planning = doc.planning;
    t.change = doc.change;
    t.quick = doc.quick;
    t.quickKey = doc.key;
    t.docStatus = doc.status; // 0.21: the file header (`> status: draft|approved`); only `hitl-index tasks approve` sets approved
    if (keyError) t.parseErrors.push(keyError);
    t.archived = doc.archived;
    t.changeDir = doc.changeDir;
    if (!t._meta && !t.parseErrors.some((e) => e.startsWith("malformed meta"))) t.parseErrors.push("meta line missing");
    // 0.17: a superseded AC (a done task's AC an amendment replaced) carries its successor on the AC itself
    for (const x of t.superseded) { const ac = t.acs.find((a) => a.id === x.ac); if (ac) ac.superseded = { by: x.by, amend: x.amend }; }
    delete t._meta;
    delete t._cols;
    delete t._whyOpen;
  }
  return doc;
}

/** Cells of a markdown table row; `\|` stays a literal pipe inside a cell. */
function splitRow(line) {
  const cells = [];
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && line[i + 1] === "|") { cur += "|"; i++; continue; }
    if (ch === "|") { cells.push(cur); cur = ""; continue; }
    cur += ch;
  }
  cells.push(cur);
  return cells.slice(1, -1).map((c) => c.trim());
}

/**
 * One `### Test plan` row. 0.16: columns by the header names (`| ac | test | kind | oracle | seam | author |`); the
 * `test` cell holds the test decision (testplan.mjs). A table without a `test` column (before 0.16) reads each row as
 * `new` with no defect named (`legacy: true`), so old tasks files keep working unchanged.
 */
function testPlanRow(cells, cols) {
  const at = (name, pos) => { const i = cols ? cols.indexOf(name) : -1; return i >= 0 ? cells[i] ?? "" : cols ? "" : cells[pos] ?? ""; };
  const hasTest = !!cols && cols.includes("test");
  const base = { ac: at("ac", 0), kind: at("kind", 1), oracle: at("oracle", 2), seam: at("seam", 3), author: at("author", 4) };
  if (!hasTest) return { ...base, test: "new", detail: null, legacy: true };
  const p = parseTestCell(at("test", -1));
  return { ...base, test: p.test, detail: p.detail, ...(p.override ? { override: true, reason: p.reason } : {}), ...(p.bad ? { bad: true, raw: p.raw } : {}) };
}

const dirNames = async (dir) => (await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
  .filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();

// Every tasks doc: changes/<id>/tasks.md, then archive/<dir>/tasks.md, then tasks/*.md (quick + legacy).
export async function readTaskDocs(root) {
  const P = paths(root);
  const docs = [];
  const add = async (abs, rel) => { const t = await fs.readFile(abs, "utf8").catch(() => null); if (t !== null) docs.push(parseTasksMd(t, rel)); };
  for (const d of await dirNames(P.changes)) await add(join(P.changes, d, "tasks.md"), `${HITL_PREFIX}changes/${d}/tasks.md`);
  for (const d of await dirNames(P.archive)) await add(join(P.archive, d, "tasks.md"), `${HITL_PREFIX}archive/${d}/tasks.md`);
  const names = (await fs.readdir(P.tasks).catch(() => [])).filter(isTasksDocName).sort();
  for (const n of names) await add(join(P.tasks, n), `${HITL_PREFIX}tasks/${n}`);
  return docs;
}

/** True when a ref is a v3 spec id (not a legacy R-n). */
export const isSpecRef = (r) => !!parseId(r);

export async function readTasks(root) {
  return (await readTaskDocs(root)).flatMap((d) => d.tasks);
}

const acKey = (taskId, ac) => (AC_ID_RE.test(ac) ? ac : `${taskId}.${ac.replace(/^\./, "")}`);

/** Warnings of `tasks --check` (never fail it): 0.20 `none!`/`manual!` overrides → [{task, file, message}]. */
export function taskWarnings(tasks) {
  const out = [];
  for (const t of tasks) {
    if (t.status === DROPPED || t.archived) continue;
    const w = [];
    checkTestPlan(t, w);
    for (const message of w) out.push({ task: t.id, file: t.file ?? null, message });
  }
  return out;
}

/** checkTasks(root, tasks, index) -> errors [{task, file, message}] */
export async function checkTasks(root, tasks, index) {
  const errors = [];
  const err = (t, message) => errors.push({ task: t?.id ?? null, file: t?.file ?? null, message });
  const ids = new Map();
  const plannings = new Map();
  let specCtx = null;
  for (const t of tasks) ids.set(t.id, (ids.get(t.id) || 0) + 1);
  // 0.13: a task id carries its change's key (proposal meta); 0.13.2: a quick task carries its quick file's key
  // (`← Change: none | key: QFLT`). A keyless quick file still holds legacy `QT-T<n>` ids: current in a keyless
  // project (no key anywhere yet), IDS_LEGACY once the project has keys. v0.5 planning-linked files keep QT.
  let reg = null, keyed = null;
  const registry = async () => { if (!reg) { const { readKeyRegistry } = await import("./keys.mjs"); reg = await readKeyRegistry(root); } return reg; };
  const isKeyed = async () => { if (keyed === null) { const { isKeyedProject } = await import("./keys.mjs"); keyed = await isKeyedProject(root, await registry()); } return keyed; };
  for (const t of tasks) {
    const k = parseTaskId(t.id)?.key;
    if (!k) continue;
    if (t.change && (t.changeDir || !t.planning)) {
      const want = (await registry()).byChange.get(t.change) ?? null;
      if (want && k !== want) err(t, `TASK_KEY_MISMATCH: ${t.id} does not use the key ${want} of ${t.change}`);
    } else if (t.changeDir) continue;
    else if (!t.quick) { if (k !== QUICK_KEY) err(t, `TASK_KEY_MISMATCH: ${t.id} does not use the key ${QUICK_KEY} of a v0.5 planning-linked tasks file`); }
    else if (t.quickKey) { if (k !== t.quickKey) err(t, `TASK_KEY_MISMATCH: ${t.id} does not use the key ${t.quickKey} of its quick file`); }
    else if (k !== QUICK_KEY) err(t, `TASK_KEY_MISMATCH: ${t.id}: its quick file has no key (header "← Change: none | key: ${k}"; a new one: hitl-index next-id --quick <slug>)`);
    else if (await isKeyed()) err(t, `IDS_LEGACY: ${t.id} uses the legacy shared quick key ${QUICK_KEY} (each quick file has its own key since 0.13.2: run /hitl:migrate)`);
  }
  // a quick file's key is unique: not another quick file's, not a change's (active or archived), not a legacy key
  const quickFiles = new Map();
  for (const t of tasks) if (t.quick && t.quickKey && !quickFiles.has(t.file)) quickFiles.set(t.file, t);
  if (quickFiles.size) {
    const { describeOwner } = await import("./keys.mjs");
    for (const [file, t] of quickFiles) {
      const rel = file.replace(/^.*?tasks\//, "tasks/");
      const others = ((await registry()).byKey.get(t.quickKey) || []).filter((o) => o.source !== rel && o.source !== "lock");
      if (t.quickKey === QUICK_KEY) err(t, `QUICK_KEY_TAKEN: ${QUICK_KEY} is the legacy shared quick key; give ${rel} its own key (hitl-index next-id --quick <slug>)`);
      else if (others.length) err(t, `QUICK_KEY_TAKEN: key ${t.quickKey} of ${rel} is also used by ${others.map(describeOwner).join(", ")}`);
    }
  }
  for (const [id, n] of ids) if (n > 1) err(tasks.find((t) => t.id === id), `duplicate task id ${id} (${n}×)`);
  const allAcIds = new Set(tasks.flatMap((t) => t.acs.map((a) => a.id)));
  const lock = await readJson(paths(root).lock, null);
  for (const t of tasks) {
    for (const e of t.parseErrors) err(t, e);
    for (const b of t.blockedBy) if (!ids.has(b)) err(t, `blocked-by ${b} is not a known task`);
    // 0.17 (shared/task-changes.md): amend / kind meta, dropped tasks, superseded ACs, remove rows
    for (const e of checkTaskChanges(t, { lock, index, ids, allAcIds })) err(t, e);
    if (t.status === DROPPED) continue; // a dropped task is history: its refs, symbols and test plan are not checked
    for (const s of t.symbols) {
      if (!SYMREF.test(s.ref)) err(t, `symbol ref \`${s.ref}\` must be Name or Class.method`);
      if (s.change === "modify" && !(await exists(join(root, s.file)))) err(t, `modify target file ${s.file} does not exist`);
      const existing = index?.symbols?.[`${s.file}#${s.ref}`];
      if (s.change === "new" && existing && !(existing.tags?.task || []).includes(t.id)) err(t, `new symbol ${s.ref} already exists in ${s.file}`);
    }
    const planned = new Set(t.testPlan.map((r) => acKey(t.id, r.ac)));
    for (const ac of t.acs) if (!planned.has(ac.id)) err(t, `${ac.id} has no test-plan row`);
    // 0.16: the test decision of each row (new: <defect> | shared | covered | none | manual)
    for (const e of checkTestPlan(t)) err(t, e);
    for (const e of checkCoveredAcRefs(t, allAcIds)) err(t, e);
    // spec references (refs on ACs, D-n in **Why**) must resolve against the task's change (effective spec view +
    // design.md) or, for a v0.5 task file, against its planning file
    const hasReqs = t.acs.some((a) => (a.reqs || []).length);
    if (!hasReqs && !(t.decisions || []).length) continue;
    if (t.change || t.changeDir) {
      if (!specCtx) { const m = await import("./changes.mjs"); specCtx = { m, ctx: await m.loadSpecContext(root) }; }
      const { m, ctx } = specCtx;
      const c = m.changeForTask(ctx, t);
      if (!c) { err(t, `change ${t.change ?? "?"} not found (needed for spec/D- refs)`); continue; }
      const id = c.change.id;
      for (const ac of t.acs) for (const r of ac.reqs || []) {
        if (ac.superseded) continue; // 0.17: a superseded AC keeps the ref it had; an amendment may have removed it
        if (!isSpecRef(r)) { err(t, `${ac.id} references legacy ${r} (a change task refs spec ids such as PWR-R1.S1)`); continue; }
        const x = m.resolveSpecRef(c.view, r, c.change);
        if (x.status === "removed") err(t, `${ac.id} references ${r} which ${id} removes`);
        else if (x.status === "retired" && !c.change.archived) err(t, `${ac.id} references ${r} which is retired`);
        else if (x.status === "unknown") err(t, `${ac.id} references unknown ${r} (not in the spec view of ${id})`);
      }
      const D = new Set((c.change.design?.decisions || []).map((d) => d.id));
      for (const d of t.decisions || []) {
        if (LEGACY_DEC_RE.test(d)) err(t, `IDS_LEGACY: **Why** references ${d} (pre-0.13 decision id: run /hitl:migrate)`);
        else if (!D.has(d)) err(t, `**Why** references unknown ${d} (not in ${c.change.dir}/design.md)`);
      }
      continue;
    }
    const p = t.planning;
    if (!plannings.has(p)) plannings.set(p, p && p !== "none" ? await readPlanning(root, p) : null);
    const doc = plannings.get(p);
    if (!doc) { err(t, `planning file ${p ?? "none"} not found (needed for R-/D- refs)`); continue; }
    const R = new Map(doc.requirements.map((r) => [r.id, r]));
    const D = new Set(doc.decisions.map((d) => d.id));
    for (const ac of t.acs) for (const r of ac.reqs || []) {
      if (!R.has(r)) err(t, `${ac.id} references unknown ${r} (not in ${p})`);
      else if (["dropped", "superseded"].includes(R.get(r).status)) err(t, `${ac.id} references ${r} which is ${statusText(R.get(r))}`);
    }
    for (const d of t.decisions || []) if (!D.has(d)) err(t, `**Why** references unknown ${d} (not in ${p})`);
  }
  return errors;
}

/** True when the lock holds work of task T (an approved skeleton, locked tests or a done record). */
export const hasLockedTaskWork = (lock, T) => { const lt = lock?.tasks?.[T]; return !!(lt?.skeletonAt || lt?.testsAt || lt?.doneAt || Object.values(lock?.tests || {}).some((x) => x.task === T && x.stage === "locked")); };

/** Index ids of a task's `remove` rows that still exist ([] once every one is gone). */
export function removeStillPresent(index, t) {
  return (t?.symbols || []).filter((s) => s.change === "remove").map((s) => `${s.file}#${s.ref}`).filter((id) => index?.symbols?.[id]);
}

/**
 * 0.17 checks of one task (shared/task-changes.md): `amend:` carries the task's key, `kind:` is a known work kind,
 * a dropped task gives its reason and holds no locked work, a `superseded:` line names an AC of the task and a known
 * successor, a done task's `remove` rows are gone from the index (REMOVE_STILL_PRESENT). Returns messages.
 */
export function checkTaskChanges(t, { lock = null, index = null, ids = new Map(), allAcIds = new Set() } = {}) {
  const out = [];
  const key = parseTaskId(t.id)?.key;
  if (t.amend && key && t.amend.split("-")[0] !== key) out.push(`AMEND_KEY_MISMATCH: ${t.id} amend: ${t.amend} does not use the key ${key}`);
  if (t.kind && !TASK_KINDS.includes(t.kind)) out.push(`TASK_KIND_BAD: ${t.id} kind: ${t.kind} (want ${TASK_KINDS.join("|")})`);
  if (t.kind && !t.amend) out.push(`TASK_KIND_BAD: ${t.id} kind: ${t.kind} needs amend: <KEY>-A<n> (kinds order an amend task set)`);
  if (t.deploy != null && !(t.amend && t.kind)) out.push(`TASK_KIND_BAD: ${t.id} deploy: ${t.deploy} needs amend: and kind: (a deploy group orders an amend task set)`);
  if (t.deploy === 0) out.push(`TASK_KIND_BAD: ${t.id} deploy: 0 (deploy groups count from 1)`);
  if ((t.temps || []).length && !t.amend) out.push(`TASK_KIND_BAD: ${t.id} **Temp**: needs amend: <KEY>-A<n> (temporary items belong to an amend task set)`);
  if ((t.removes || []).length && t.kind !== "contract") out.push(`TASK_KIND_BAD: ${t.id} **Removes**: is for a contract task (kind: ${t.kind || "none"})`);
  if (t.status === DROPPED) {
    if (!t.dropped) out.push(`TASK_DROPPED_NO_REASON: ${t.id} is dropped without a "**Dropped**: <reason>" line (hitl-index tasks drop writes both)`);
    if (hasLockedTaskWork(lock, t.id)) out.push(`TASK_DROPPED_LOCKED: ${t.id} is dropped but has locked work (skeleton, tests or a done record): only a todo task is dropped; replace started work through a new task`);
  } else if (t.dropped !== null) out.push(`TASK_DROPPED_NO_REASON: ${t.id} has a **Dropped** line but status ${t.status} (hitl-index tasks drop sets both)`);
  const acIds = new Set(t.acs.map((a) => a.id));
  for (const x of t.superseded || []) {
    if (!acIds.has(x.ac)) out.push(`SUPERSEDED_UNKNOWN: ${t.id} superseded: ${x.ac} is not an AC of ${t.id}`);
    else if (x.by !== "none" && !allAcIds.has(x.by) && !ids.has(x.by)) out.push(`SUPERSEDED_UNKNOWN: ${x.ac} superseded by ${x.by}, which is not a known task or AC`);
    if (x.amend && key && x.amend.split("-")[0] !== key) out.push(`AMEND_KEY_MISMATCH: ${x.ac} superseded (${x.amend}) does not use the key ${key}`);
  }
  if (lock?.tasks?.[t.id]?.doneAt && index?.symbols) for (const id of removeStillPresent(index, t))
    out.push(`REMOVE_STILL_PRESENT: ${t.id} is done but its remove row ${id.slice(id.indexOf("#") + 1)} still exists in ${id.slice(0, id.indexOf("#"))}`);
  return out;
}

/**
 * Next task id of a change: `<KEY>-T<max+1>` over that key's tasks in every tasks doc and the lock (a number is never
 * reused within a key). `target` "quick" / null → the first task of a new quick file: a fresh key (`makeQuickKey` of
 * `slug`, free of the key registry and of every task id's key) and `<KEY>-T1`. Read the key back with parseTaskId.
 */
export async function nextTaskId(root, target = null, { slug = null, seed = null } = {}) {
  const K = await import("./keys.mjs");
  const reg = await K.readKeyRegistry(root);
  if (!target || target === "quick") {
    const taken = new Set(reg.byKey.keys());
    for (const t of await readTasks(root)) { const p = parseTaskId(t.id); if (p) taken.add(p.key); }
    return formatTaskId(K.makeQuickKey(slug || "", taken, { seed }), 1);
  }
  const key = reg.byChange.get(target);
  if (!key) throw Object.assign(new Error(`change ${target} has no key yet (proposal meta "| key: <KEY>"; a pre-0.13 project: run /hitl:migrate)`), { code: 1 });
  let max = 0;
  const bump = (id) => { const p = parseTaskId(id || ""); if (p && p.key === key) max = Math.max(max, p.n); };
  for (const t of await readTasks(root)) bump(t.id);
  const lock = await readJson(paths(root).lock, null);
  for (const id of Object.keys(lock?.tasks || {})) bump(id);
  for (const s of Object.values(lock?.symbols || {})) { bump(s.task); for (const x of s.tasks || []) bump(x); }
  for (const s of Object.values(lock?.tests || {})) bump(s.task);
  return formatTaskId(key, max + 1);
}

/** Keyless quick files holding legacy `QT-T<n>` ids: [{file, ids}] (legacy only in a keyed project: isKeyedProject). */
export async function legacyQuickDocs(root, docs = null) {
  return (docs || await readTaskDocs(root)).filter((d) => d.quick && !d.key).map((d) => ({ file: d.file, ids: d.tasks.map((t) => t.id).filter((id) => parseTaskId(id)?.key === QUICK_KEY) })).filter((d) => d.ids.length);
}

/** Pre-0.13 ids in the tasks docs: [{file, ids}] (empty when current). */
export async function legacyTaskDocs(root, docs = null) {
  return (docs || await readTaskDocs(root)).filter((d) => d.legacyIds.length).map((d) => ({ file: d.file, ids: d.legacyIds }));
}
