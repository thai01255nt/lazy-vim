// 0.28 — the project's code formatter, run by the PostToolUse hook on each file Claude writes, before hitl indexes it.
// Lock hashes are taken from formatted text, so a developer's format-on-save later is a no-op and never shows as drift.
// Config `commands.format`: "auto" (default: detect from the project's formatter config at hook time) | false or null
// (off) | {glob: "cmd with {file}"} (explicit; a glob mapped to false or null formats nothing). `formatTimeoutMs`
// bounds one run. Hashing (hash.mjs normalize) is unchanged, so locks written before 0.28 stay valid.
// 0.28.1: the markdown documents under `.hitl/` (briefs, proposal, specs, design, tasks, notes, docs) are formatted too,
// by a glob that matches them (a detected prettier adds `.hitl/**/*.md`; an explicit `**/*.md` counts), so the file
// Claude leaves is what the developer's format-on-save would write; hitl reads such files the same (lib/mdlines.mjs,
// specmd canonicalBlock).
// Kept light (no index or lock imports): the post-edit hook loads it on every edit.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { matchGlob } from "./glob.mjs";
import { HITL_PREFIX } from "./paths.mjs";

export const FORMAT_TIMEOUT_MS = 10000;
const JS_GLOB = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
/** 0.28.1: the markdown glob a detected prettier formats: hitl's own documents only (project docs stay as written). */
export const HITL_MD_GLOB = `${HITL_PREFIX}**/*.md`;
const PRETTIER_FILES = [".prettierrc", ...["json", "json5", "yaml", "yml", "toml", "js", "cjs", "mjs", "ts", "cts", "mts"].map((e) => `.prettierrc.${e}`),
  ...["js", "cjs", "mjs", "ts", "cts", "mts"].map((e) => `prettier.config.${e}`)];

const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const read = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** Project-local tool dirs put before PATH (as npm scripts do): node_modules/.bin, .venv/bin, venv/bin. */
export const localBins = (root) => ["node_modules/.bin", ".venv/bin", "venv/bin"].map((d) => join(root, d));

/**
 * Neovim Mason's bin dir, or null when it does not exist: $HITL_MASON_BIN, else $XDG_DATA_HOME/nvim/mason/bin, else
 * ~/.local/share/nvim/mason/bin. conform.nvim adds it to PATH inside Neovim only, so a shell PATH often lacks it.
 */
export function masonBin(env = process.env) {
  const d = env.HITL_MASON_BIN || join(env.XDG_DATA_HOME || join(homedir(), ".local/share"), "nvim/mason/bin");
  return isDir(d) ? d : null;
}

/** Tool search dirs in conform's order: project-local dirs, then PATH, then Mason's bin as a fallback. */
export function toolDirs(root, envPath = process.env.PATH || "", env = process.env) {
  const mason = masonBin(env);
  return [...localBins(root), ...envPath.split(delimiter).filter(Boolean), ...(mason ? [mason] : [])];
}

/** Is `bin` runnable from the project (local tool dirs, then PATH, then Mason's bin)? */
export function hasBin(root, bin, envPath = process.env.PATH || "") {
  return toolDirs(root, envPath).some((d) => isFile(join(d, bin)));
}

/**
 * The formatters a project declares, from its own config files only (a formatter that is merely installed is not used).
 * Returns [{tool, glob, cmd, source, available}] in priority order, one per glob.
 */
export function detectFormatters(root) {
  const out = [];
  const add = (tool, glob, cmd, source) => out.push({ tool, glob, cmd, source, available: hasBin(root, cmd.split(" ")[0]) });
  let pkg = null; try { pkg = JSON.parse(read(join(root, "package.json")) || "null"); } catch { pkg = null; }
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const prettierFile = PRETTIER_FILES.find((f) => isFile(join(root, f)));
  const biomeFile = ["biome.json", "biome.jsonc"].find((f) => isFile(join(root, f)));
  const prettier = prettierFile || pkg?.prettier || "prettier" in deps;
  if (prettier) add("prettier", JS_GLOB, "prettier --write {file}", prettierFile || "package.json");
  else if (biomeFile) add("biome", JS_GLOB, "biome format --write {file}", biomeFile);
  // 0.28.1: hitl's markdown, as the editor's prettier formats it on save (biome does not format markdown)
  if (prettier) add("prettier", HITL_MD_GLOB, "prettier --write {file}", prettierFile || "package.json");
  const pyproject = read(join(root, "pyproject.toml")) || "";
  const ruffToml = ["ruff.toml", ".ruff.toml"].find((f) => /^\s*\[format\]/m.test(read(join(root, f)) || ""));
  if (/^\s*\[tool\.ruff\.format\]/m.test(pyproject) || ruffToml) add("ruff", "**/*.py", "ruff format --quiet {file}", ruffToml || "pyproject.toml");
  else if (/^\s*\[tool\.black\]/m.test(pyproject)) add("black", "**/*.py", "black --quiet {file}", "pyproject.toml");
  const stylua = ["stylua.toml", ".stylua.toml"].find((f) => isFile(join(root, f)));
  if (stylua) add("stylua", "**/*.lua", "stylua {file}", stylua);
  if (isFile(join(root, "go.mod"))) add("gofmt", "**/*.go", "gofmt -w {file}", "go.mod");
  return out;
}

/** detectFormatters as the config value init writes: {glob: cmd}, or null when the project declares none. */
export function detectFormatMap(root) {
  const found = detectFormatters(root);
  return found.length ? Object.fromEntries(found.map((f) => [f.glob, f.cmd])) : null;
}

/** The {glob: cmd} map in effect: config.commands.format resolved ("auto"/undefined → detected; false/null → none). */
export function formatMap(root, config) {
  const v = config?.commands?.format;
  if (v === false || v === null) return {};
  if (v === undefined || v === "auto") return detectFormatMap(root) || {};
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

/**
 * 0.28.1: a markdown document under `.hitl/` (brief, proposal, spec, design, tasks, notes, docs) — formatted by any glob
 * that matches it. Not the tooling dirs: `.hitl/index/` and dot dirs or files (`.inbox/`, `.legacy/`).
 */
export const isHitlMarkdown = (rel) => String(rel).startsWith(HITL_PREFIX) && /\.md$/i.test(rel)
  && !String(rel).slice(HITL_PREFIX.length).split("/").some((seg, i) => seg.startsWith(".") || (i === 0 && seg === "index"));

/**
 * The command that formats `rel`, or null. A `.hitl/` file is formatted only by a glob that names `.hitl/` itself, or
 * (0.28.1) when it is a markdown document (isHitlMarkdown) by any glob that matches it; other `.hitl/` files (config,
 * state, index, snapshots) never otherwise. config.exclude (node_modules, dist, …) is never formatted; its `.hitl/`
 * entries are indexing excludes (the default `.hitl/**`) and do not apply here: a project keeps hitl files unformatted
 * with a `.hitl/…` glob mapped to false. First matching glob wins (config key order).
 */
export function formatCommandFor(root, rel, config) {
  if (!rel || rel.startsWith("../")) return null;
  if (matchGlob(rel, (config?.exclude || []).filter((g) => !g.startsWith(HITL_PREFIX)))) return null;
  const hitl = rel.startsWith(HITL_PREFIX), md = hitl && isHitlMarkdown(rel);
  for (const [glob, cmd] of Object.entries(formatMap(root, config))) {
    if (hitl && !md && !glob.startsWith(HITL_PREFIX)) continue;
    if (matchGlob(rel, [glob])) return cmd && typeof cmd === "string" ? { glob, cmd } : null;
  }
  return null;
}

/** Shell command for one file: `{file}` (project-relative, quoted) and `{root}`; no `{file}` → the file is appended. */
export function buildFormatCommand(cmd, rel, root) {
  const c = String(cmd);
  const withFile = c.includes("{file}") ? c : `${c} {file}`;
  return withFile.replace(/\{file\}/g, shq(rel)).replace(/\{root\}/g, shq(root));
}

/** Run a format command in the project root with a time limit (the whole process group is killed on timeout). */
export function runFormatCommand(root, shellCmd, { timeoutMs = FORMAT_TIMEOUT_MS } = {}) {
  return new Promise((res) => {
    const t0 = Date.now();
    let err = "", timedOut = false, child;
    const env = { ...process.env, PATH: toolDirs(root).join(delimiter) };
    try { child = spawn("sh", ["-c", shellCmd], { cwd: root, env, stdio: ["ignore", "ignore", "pipe"], detached: true }); }
    catch (e) { res({ code: 127, stderr: String(e.message), timedOut, ms: Date.now() - t0 }); return; }
    child.stderr.on("data", (d) => { if (err.length < 4000) err += d.toString(); });
    const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } } };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); res({ code: 127, stderr: err + e.message, timedOut, ms: Date.now() - t0 }); });
    child.on("close", (code) => { clearTimeout(timer); res({ code: timedOut ? null : code ?? 1, stderr: err, timedOut, ms: Date.now() - t0 }); });
  });
}

/**
 * Format one project file in place. Never throws.
 * Returns {status: "skipped"|"unchanged"|"formatted"|"error"|"timeout", rel, cmd?, before?, after?, message?}.
 */
export async function formatFile(root, rel, config, { timeoutMs } = {}) {
  try {
    const plan = formatCommandFor(root, rel, config);
    if (!plan) return { status: "skipped", rel };
    const abs = join(root, rel);
    const before = read(abs);
    if (before === null) return { status: "skipped", rel };
    const limit = Number(timeoutMs ?? config?.formatTimeoutMs) > 0 ? Number(timeoutMs ?? config.formatTimeoutMs) : FORMAT_TIMEOUT_MS;
    const r = await runFormatCommand(root, buildFormatCommand(plan.cmd, rel, root), { timeoutMs: limit });
    const after = read(abs);
    const base = { rel, cmd: plan.cmd, before, after };
    if (r.timedOut) return { ...base, status: "timeout", message: `formatter timed out after ${limit} ms` };
    if (r.code !== 0) {
      const why = r.code === 127 ? `${plan.cmd.split(" ")[0]} not found` : `exit ${r.code}`;
      const line = String(r.stderr || "").split("\n").map((s) => s.trim()).find(Boolean);
      return { ...base, status: "error", message: `${why}${line ? `: ${line.slice(0, 200)}` : ""}` };
    }
    return { ...base, status: after !== null && after !== before ? "formatted" : "unchanged" };
  } catch (e) {
    return { status: "error", rel, message: String(e?.message || e) };
  }
}

const HASH_KEYS = ["sigHash", "bodyHash", "intentHash", "todoHash"];
/** Every hash the lock (and the review records in state) holds for one symbol or test id. */
export function lockedHashes(lock, state, id) {
  const out = new Set();
  const put = (v) => { if (typeof v === "string" && v) out.add(v); };
  const s = lock?.symbols?.[id];
  if (s) { for (const k of HASH_KEYS) put(s[k]); put(s.acceptedBodyHash); put(s.support?.bodyHash); }
  for (const t of Object.values(lock?.tasks || {})) { put(t?.doneBodyHashes?.[id]); put(t?.skeletonBodyHashes?.[id]); } // 0.29: data bodies
  const t = lock?.tests?.[id];
  if (t) { put(t.bodyHash); put(t.intentHash); put(t.lockedBodyHash); }
  for (const r of Object.values(state?.reviews || {})) put(r?.bodyHashes?.[id]);
  return out;
}

/**
 * Locked symbols and tests the formatter would move off their lock: a hash of `before` (Claude's text) that the
 * lock holds, which `after` (formatted) no longer has. Such text was approved unformatted (before 0.28, or a human
 * wrote it without the formatter); formatting it here would itself raise drift. Pure.
 * before/after: index symbols of the file ({id, sigHash, bodyHash, intentHash, todoHash}). Returns [{id, name, fields}].
 */
export function formatBreaksLock(lock, state, before, after) {
  const now = new Map((after || []).map((s) => [s.id, s]));
  const out = [];
  for (const b of before || []) {
    const held = lockedHashes(lock, state, b.id);
    if (!held.size) continue;
    const a = now.get(b.id);
    const fields = HASH_KEYS.filter((k) => held.has(b[k]) && (!a || a[k] !== b[k]));
    if (fields.length) out.push({ id: b.id, name: b.name || b.id.slice(b.id.indexOf("#") + 1), fields: fields.map((k) => k.replace(/Hash$/, "")) });
  }
  return out;
}
