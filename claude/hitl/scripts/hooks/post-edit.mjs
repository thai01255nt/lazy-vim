// PostToolUse(Edit|Write|MultiEdit) hook (design §D.4): format the file (0.28), record touched symbols, reindex the file,
// and report warn/block drift (and formatter warnings) as additionalContext. Always exits 0.
import fs from "node:fs";
import path from "node:path";
import { run, role, toolPath, projectRootOrExit, relPath, silent, context, api, optionalLib, updateSession, driftKey, formatDriftItem } from "./common.mjs";
import { HITL_RE } from "../lib/paths.mjs";

// formatter run + reindex must fit in the hook's 30 s (hooks.json), next to the 28 s watchdog
const FORMAT_CAP_MS = 20000;

/** Warn once per session per key (a missing formatter would otherwise repeat on every edit). */
async function once(root, sid, key, line) {
  let fresh = true;
  await updateSession(root, sid, (s) => {
    s.formatWarned = s.formatWarned || {};
    fresh = !s.formatWarned[key];
    s.formatWarned[key] = new Date().toISOString();
    return s;
  });
  return fresh ? [line] : [];
}

const lockedIn = (lock, rel) => {
  const mine = (id) => id.startsWith(`${rel}#`);
  return Object.keys(lock.symbols || {}).some(mine) || Object.keys(lock.tests || {}).some(mine)
    || Object.values(lock.tasks || {}).some((t) => Object.keys(t?.doneBodyHashes || {}).some(mine) || Object.keys(t?.skeletonBodyHashes || {}).some(mine));
};

/**
 * 0.28: run the project's formatter on the file before it is indexed, so lock hashes come from formatted text and a
 * developer's format-on-save is a no-op. Runs here, not in a hook of its own: PostToolUse hooks run in parallel and the
 * reindex below must read the formatted file. Never fails the tool call; returns warning lines. When formatting would
 * move a locked symbol or test off its lock (it was approved unformatted), the file is put back as Claude wrote it.
 */
async function formatStep(root, rel, config, sid, a, agent) {
  const F = await optionalLib("format.mjs");
  if (!F) return [];
  const limit = Math.min(Number(config.formatTimeoutMs) > 0 ? Number(config.formatTimeoutMs) : F.FORMAT_TIMEOUT_MS, FORMAT_CAP_MS);
  const r = await F.formatFile(root, rel, config, { timeoutMs: limit });
  if (r.status === "skipped" || r.status === "unchanged") return [];
  const off = "set commands.format in .hitl/hitl.config.json (false = off)";
  if (r.status !== "formatted") return once(root, sid, `${r.status}|${r.cmd}`, `⚠️ HITL format: \`${r.cmd || "formatter"}\` on ${rel}: ${r.message}; the file is indexed as written. Fix the formatter or ${off}.`);
  if (!a.langOf(rel, config)) return [];
  // 0.31: the tidier changes docs only; a file that was not formatted before stays so (else its code would move)
  if (agent === "tidier") {
    const T = await optionalLib("tidycheck.mjs"), run = T && await a.readJson(T.runFile(root), null);
    if (!T || await T.guardEdit({ root, file: rel, next: r.after, run, api: a, config })) { fs.writeFileSync(path.join(root, rel), r.before); return []; }
  }
  const lock = await a.readJson(a.paths(root).lock, null);
  if (!lock || !lockedIn(lock, rel)) return [];
  const state = await a.readJson(a.paths(root).state, null);
  const [pre] = await a.parseSources(root, [{ path: rel, content: r.before }], config);
  const [post] = await a.parseSources(root, [{ path: rel, content: r.after }], config);
  const broken = F.formatBreaksLock(lock, state, pre?.symbols, post?.symbols);
  if (!broken.length) return [];
  fs.writeFileSync(path.join(root, rel), r.before);
  const what = broken.map((b) => `${b.name} (${b.fields.join(", ")})`).join(", ");
  return once(root, sid, `locked|${rel}`, `⚠️ HITL format: left ${rel} unformatted: \`${r.cmd}\` would also change locked ${what}, approved before it was formatted. Tell the user: format the file, then re-approve what moved, or a later format-on-save shows the same drift.`);
}

async function main(input) {
  const tool = input.tool_name;
  if (!["Edit", "Write", "MultiEdit"].includes(tool)) silent();
  const abs = toolPath(input);
  if (!abs) silent();
  const root = projectRootOrExit(input);
  const rel = relPath(root, abs);
  if (!rel) silent();
  const a = await api();
  const config = await a.loadConfig(root);
  const sid = input.session_id;
  const notes = await formatStep(root, rel, config, sid, a, role(input)).catch(() => []);
  const done = () => (notes.length ? context("PostToolUse", notes.join("\n")) : silent());
  const isTasksMd = new RegExp(`^${HITL_RE}(?:tasks/[^/]+|changes/[^/]+/tasks)\\.md$`).test(rel);
  if (!a.langOf(rel, config) && !isTasksMd) done();

  const R = role(input);
  let drift;
  if (isTasksMd) {
    drift = await a.computeDrift(root, { files: [rel] });
  } else {
    // record pre-edit state from the (not yet updated) index
    const prev = await a.readIndex(root);
    const prevIds = (prev && prev.files && prev.files[rel] && prev.files[rel].symbols) || [];
    const res = await a.updateIndex(root, [rel], {});
    await updateSession(root, sid, (s) => {
      s.touched = s.touched || {};
      for (const id of prevIds) {
        const S = prev.symbols && prev.symbols[id];
        if (!S) continue;
        if (!s.touched[id]) s.touched[id] = { beforeBodyHash: S.bodyHash ?? null, beforeStub: !!S.stub, role: R };
        else s.touched[id].role = R;
      }
      for (const id of (res && res.added) || []) {
        if (!s.touched[id]) s.touched[id] = { beforeBodyHash: null, beforeStub: false, role: R };
      }
      return s;
    });
    drift = (res && res.drift) || await a.computeDrift(root, { files: [rel] });
  }
  const items = ((drift && drift.items) || []).filter((it) => it && (it.level === "warn" || it.level === "block"));
  if (!items.length) done();
  // Mark as reported so the prompt-submit safety net does not repeat them.
  try {
    const index = await a.readIndex(root);
    await updateSession(root, sid, (s) => {
      s.reportedDrift = s.reportedDrift || {};
      for (const it of items) s.reportedDrift[driftKey(it, index)] = new Date().toISOString();
      return s;
    });
  } catch { /* best effort */ }
  context("PostToolUse", [...notes, ...items.map(formatDriftItem)].join("\n"));
}

run(main, { watchdogMs: 28000 });
