// SessionStart hook (design §D.6): housekeeping, cheap reindex, ≤5 plain-stdout lines (status summary, drift, tickets queue, v0.5 planning notice, commands).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { run, projectRootOrExit, emit, api, sessionDir, newLockedDrift, driftLine, SCRIPTS_DIR } from "./common.mjs";
import { HITL_DIR } from "../lib/paths.mjs";

const WEEK_MS = 7 * 24 * 3600 * 1000;

function housekeeping(root) {
  const dir = sessionDir(root);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  const now = Date.now();
  for (const n of names) {
    if (!n.endsWith(".json") && !n.endsWith(".lock") && !n.endsWith(".tmp")) continue;
    const f = path.join(dir, n);
    try { if (now - fs.statSync(f).mtimeMs > WEEK_MS) fs.rmSync(f, { force: true }); } catch {}
  }
}

function statusLine(root) {
  try {
    const out = execFileSync(process.execPath, [path.join(SCRIPTS_DIR, "hitl-index.mjs"), "status", "--brief", "--soft", "--root", root],
      { cwd: root, encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] });
    return out.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";
  } catch { return ""; }
}

/** One line when tracker updates are queued (design v2 §A.5.6, v4 providers): plain file reads, no module import, no network. */
const QUEUE_LABELS = { linear: "Linear", jira: "Jira", github: "GitHub" };
function ticketsQueueLine(root) {
  const parts = [];
  for (const [name, label] of Object.entries(QUEUE_LABELS)) {
    try {
      const q = JSON.parse(fs.readFileSync(path.join(root, HITL_DIR, "index", `${name}.queue.json`), "utf8"));
      const n = q && Array.isArray(q.items) ? q.items.length : 0;
      if (n > 0) parts.push(`${n} ${label}`);
    } catch { /* no queue for this provider */ }
  }
  return parts.length ? `⚠️ HITL: ${parts.join(", ")} update(s) queued — /hitl:tickets push` : "";
}

/** design v3 §5.3: one line while v0.5 planning files remain (plain readdir, no module import). */
function legacyPlanningLine(root) {
  try {
    return fs.readdirSync(path.join(root, HITL_DIR, "planning")).some((n) => n.endsWith(".md"))
      ? "⚠️ HITL: v0.5 planning files — run hitl-index migrate --specs" : "";
  } catch { return ""; }
}

/** 0.28: one line while stored hashes in an older form (before 0.27; 0.28.1: also 0.27–0.28.0 with escapes) can be
 *  rewritten (hitl-index rehash). Runs a dry run until it finds nothing to rewrite, then writes the marker
 *  index/rehash.json (as `hitl-index rehash` does) and never again. */
async function rehashLine(root) {
  const marker = path.join(root, HITL_DIR, "index", "rehash.json");
  if (fs.existsSync(marker)) return "";
  try {
    const { rehash } = await import("../lib/rehash.mjs");
    const r = await rehash(root, { dryRun: true });
    if (!r.counts.rehashed) {
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, JSON.stringify({ at: new Date().toISOString().slice(0, 10), counts: r.counts, schema: "hitl.rehash-marker/1" }, null, 2) + "\n");
      return "";
    }
    return `⚠️ HITL: ${r.counts.rehashed} stored hash(es) predate 0.28.1 and their files were reformatted — run hitl-index rehash`;
  } catch { return ""; }
}

async function main(input) {
  const root = projectRootOrExit(input, { useToolPath: false, legacyNotice: true });
  housekeeping(root);
  const a = await api();
  let res = null;
  try {
    const hasIndex = fs.existsSync(a.paths(root).indexJson);
    res = hasIndex
      ? await a.updateIndex(root, null, { changedOnly: true, budgetMs: 4000 })
      : await a.updateIndex(root, null, { full: true, budgetMs: 10000 });
  } catch { res = null; }

  const lines = [];
  const status = statusLine(root);
  if (status) lines.push(status);
  let drift = null;
  try { drift = await a.computeDrift(root, {}); } catch { drift = res && res.drift; }
  if (drift) {
    try {
      const lock = await a.readJson(a.paths(root).lock, {});
      const index = await a.readIndex(root);
      const fresh = await newLockedDrift(root, input.session_id, drift, lock, index);
      if (fresh.length) lines.push(driftLine(fresh));
    } catch {}
  }
  const lq = ticketsQueueLine(root);
  if (lq) lines.push(lq);
  const lp = legacyPlanningLine(root);
  if (lp) lines.push(lp);
  const rh = await rehashLine(root);
  if (rh) lines.push(rh);
  lines.push("HITL commands: /hitl:flow");
  emit(lines.join("\n"));
}

run(main, { watchdogMs: 14000 });
