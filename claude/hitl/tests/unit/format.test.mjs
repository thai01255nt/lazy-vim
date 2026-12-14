// 0.28 — auto-format: the post-edit hook runs the project's formatter on each file Claude writes, before hitl hashes it,
// so a developer's format-on-save is a no-op and never shows as drift. Detection (lib/format.mjs, init), the hook with a
// fake formatter (format, error, timeout, locked text approved unformatted, .hitl/ state left alone; 0.28.1: .hitl/
// markdown formatted), and hashing (unchanged: locks taken before 0.28 stay valid).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeProject, write, SVC } from "./_project.mjs";
import { detectFormatters, detectFormatMap, formatMap, formatCommandFor, buildFormatCommand, formatFile, formatBreaksLock, lockedHashes, masonBin, toolDirs } from "../../scripts/lib/format.mjs";
import { DEFAULTS, loadConfig, detectCommands } from "../../scripts/lib/config.mjs";
import { h, normalize } from "../../scripts/lib/hash.mjs";
import { parseSources } from "../../scripts/lib/indexer.mjs";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = path.join(PLUGIN, "scripts/hitl-index.mjs");
const HOOK = path.join(PLUGIN, "scripts/hooks/post-edit.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-format-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// fake formatter: single quotes → double quotes; FAKE_FMT=fail exits 2, FAKE_FMT=sleep hangs
const FAKE = path.join(TMP, "fakefmt.mjs");
fs.writeFileSync(FAKE, `import fs from "node:fs";
const f = process.argv[2];
if (process.env.FAKE_FMT === "fail") { process.stderr.write("SyntaxError: Unexpected token (3:1)\\n"); process.exit(2); }
if (process.env.FAKE_FMT === "sleep") setTimeout(() => {}, 30000);
else fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/'/g, '"'));
`);
const fakeCmd = `node ${FAKE} {file}`;

const dir = (files = {}) => {
  const root = fs.mkdtempSync(path.join(TMP, "p-"));
  for (const [rel, text] of Object.entries(files)) write(root, rel, text);
  return root;
};
const cli = (root, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: "utf8" });
const hook = (root, rel, { env = {}, sid = "fmt" } = {}) => {
  const f = path.join(root, rel);
  const input = { session_id: sid, cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: f, content: fs.readFileSync(f, "utf8") }, tool_response: { filePath: f, success: true } };
  const r = spawnSync(process.execPath, [HOOK], { cwd: root, input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout.trim(), ctx: r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "" };
};
const setFormat = (root, format, extra = {}) => {
  const p = path.join(root, ".hitl/hitl.config.json");
  const c = JSON.parse(fs.readFileSync(p, "utf8"));
  c.commands = { ...(c.commands || {}), format };
  fs.writeFileSync(p, JSON.stringify({ ...c, ...extra }));
};
const index = (root) => JSON.parse(fs.readFileSync(path.join(root, ".hitl/index/index.json"), "utf8"));

// ------------------------------------------------------------------ detection
test("detectFormatters: the project's own formatter config decides; an installed tool alone does not", () => {
  const tools = (files) => detectFormatters(dir(files)).map((f) => `${f.tool} ${f.glob} ${f.cmd} (${f.source})`);
  // 0.28.1: a declared prettier also formats hitl's own markdown (.hitl/**/*.md), as the editor's prettier does on save
  assert.deepEqual(tools({ ".prettierrc": "{}" }), ["prettier **/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs} prettier --write {file} (.prettierrc)",
    "prettier .hitl/**/*.md prettier --write {file} (.prettierrc)"]);
  assert.deepEqual(tools({ "package.json": JSON.stringify({ prettier: { singleQuote: true } }) }).map((s) => s.split(" ")[0]), ["prettier", "prettier"]);
  assert.deepEqual(tools({ "package.json": JSON.stringify({ devDependencies: { prettier: "^3" } }) }).map((s) => s.split(" ")[0]), ["prettier", "prettier"]);
  assert.deepEqual(tools({ "biome.json": "{}" }).map((s) => s.split(" ")[0]), ["biome"], "biome formats no markdown");
  assert.deepEqual(tools({ ".prettierrc.json": "{}", "biome.json": "{}" }).map((s) => s.split(" ")[0]), ["prettier", "prettier"]); // one per glob
  assert.deepEqual(tools({ "pyproject.toml": "[tool.black]\nline-length = 100\n" }), ["black **/*.py black --quiet {file} (pyproject.toml)"]);
  assert.deepEqual(tools({ "pyproject.toml": "[tool.black]\n[tool.ruff.format]\nquote-style = \"single\"\n" }).map((s) => s.split(" ")[0]), ["ruff"]);
  assert.deepEqual(tools({ "ruff.toml": "[format]\nindent-style = \"tab\"\n" }).map((s) => s.split(" ")[0]), ["ruff"]);
  assert.deepEqual(tools({ "pyproject.toml": "[tool.ruff]\nline-length = 100\n" }), [], "ruff as a linter only is not a formatter signal");
  assert.deepEqual(tools({ "stylua.toml": "indent_type = \"Spaces\"\n" }), ["stylua **/*.lua stylua {file} (stylua.toml)"]);
  assert.deepEqual(tools({ "go.mod": "module x\n" }).map((s) => s.split(" ")[0]), ["gofmt"]);
  assert.deepEqual(tools({ "package.json": JSON.stringify({ devDependencies: { vitest: "1" } }), "pyproject.toml": "[project]\nname = \"x\"\n" }), []);
  assert.equal(detectFormatMap(dir({})), null);
  // availability: a local node_modules/.bin tool counts
  const root = dir({ ".prettierrc": "{}", "node_modules/.bin/prettier": "#!/bin/sh\n" });
  assert.equal(detectFormatters(root)[0].available, true);
});

test("formatMap / formatCommandFor: auto, explicit map, off, .hitl/ and excluded paths", async () => {
  const root = dir({ ".prettierrc": "{}", "pyproject.toml": "[tool.black]\n" });
  const cfg = (format) => ({ ...structuredClone(DEFAULTS), commands: { ...DEFAULTS.commands, format } });
  assert.equal(DEFAULTS.commands.format, "auto");
  assert.deepEqual(Object.entries(formatMap(root, cfg("auto"))), [["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "prettier --write {file}"],
    [".hitl/**/*.md", "prettier --write {file}"], ["**/*.py", "black --quiet {file}"]]);
  assert.deepEqual(formatMap(root, cfg(false)), {});
  assert.deepEqual(formatMap(root, cfg(null)), {});
  assert.equal(formatCommandFor(root, "src/a.ts", cfg(false)), null);
  assert.equal(formatCommandFor(root, "src/a.ts", cfg("auto")).cmd, "prettier --write {file}");
  assert.equal(formatCommandFor(root, "a.py", cfg("auto")).cmd, "black --quiet {file}");
  assert.equal(formatCommandFor(root, "README.md", cfg("auto")), null, "no glob for the project's own markdown");
  // 0.28.1: hitl's markdown documents are formatted (auto: the detected prettier's .hitl/**/*.md); its state is not
  assert.deepEqual(formatCommandFor(root, ".hitl/changes/x/tasks.md", cfg("auto")), { glob: ".hitl/**/*.md", cmd: "prettier --write {file}" });
  for (const rel of [".hitl/state.json", ".hitl/hitl.config.json", ".hitl/index/state.json", ".hitl/changes/x/.tasks-round.json", ".hitl/.inbox/route.json"])
    assert.equal(formatCommandFor(root, rel, cfg("auto")), null, rel);
  assert.equal(formatCommandFor(root, "node_modules/x/a.ts", cfg("auto")), null, "config.exclude is never formatted");
  // explicit: first matching glob wins; a glob mapped to false formats nothing
  const ex = cfg({ "src/gen/**": false, "**/*.ts": "dprint fmt {file}", "**/*.md": "prettier --write {file}" });
  assert.equal(formatCommandFor(root, "src/gen/a.ts", ex), null);
  assert.equal(formatCommandFor(root, "src/a.ts", ex).cmd, "dprint fmt {file}");
  assert.equal(formatCommandFor(root, "docs/a.md", ex).cmd, "prettier --write {file}");
  // 0.28.1: a markdown glob also formats hitl's markdown documents (as format-on-save does); other .hitl/ files only
  // by a glob that names .hitl/ itself
  assert.deepEqual(formatCommandFor(root, ".hitl/changes/x/tasks.md", ex), { glob: "**/*.md", cmd: "prettier --write {file}" });
  assert.equal(formatCommandFor(root, ".hitl/tasks/quick-fix-typo.md", ex).cmd, "prettier --write {file}");
  assert.equal(formatCommandFor(root, ".hitl/state.json", cfg({ "**/*": "x {file}" })), null, ".hitl/ state stays as hitl writes it");
  for (const rel of [".hitl/index/index.md", ".hitl/.inbox/prose/x/plan-brief.md.before.md", ".hitl/changes/x/.legacy/planning.md"])
    assert.equal(formatCommandFor(root, rel, cfg({ "**/*": "x {file}" })), null, `${rel}: tooling markdown`);
  assert.equal(formatCommandFor(root, ".hitl/changes/x/proposal.md", cfg({ ".hitl/**/*.md": "prettier --write {file}" })).glob, ".hitl/**/*.md");
  assert.equal(formatCommandFor(root, ".hitl/hitl.config.json", cfg({ ".hitl/*.json": "x {file}" })).cmd, "x {file}", "a glob that names .hitl/ itself");
  assert.equal(formatCommandFor(root, ".hitl/changes/x/tasks.md", cfg({ ".hitl/changes/**": false, "**/*.md": "prettier --write {file}" })), null, "a .hitl/ glob mapped to false keeps it");
  assert.equal(formatCommandFor(root, ".hitl/changes/x/tasks.md", { ...ex, exclude: [".hitl/**", "node_modules/**"] }).cmd, "prettier --write {file}", "the indexer's .hitl/** exclude does not apply");
  // a pre-0.28 config file has no commands.format: loadConfig fills "auto"
  const old = dir({ ".hitl/hitl.config.json": JSON.stringify({ schema: "hitl.config/1", commands: { test: { ts: "x" }, lint: null, typecheck: null } }) });
  assert.equal((await loadConfig(old)).commands.format, "auto");
});

test("buildFormatCommand: {file} quoted project-relative, {root}; no placeholder appends the file", () => {
  assert.equal(buildFormatCommand("prettier --write {file}", "src/it's a.ts", "/r"), "prettier --write 'src/it'\\''s a.ts'");
  assert.equal(buildFormatCommand("black -q", "a.py", "/r"), "black -q 'a.py'");
  assert.equal(buildFormatCommand("x --root {root} {file}", "a.py", "/r"), "x --root '/r' 'a.py'");
});

test("init: writes the detected formatter into commands.format and prints it; none declared keeps auto", () => {
  const a = dir({ ".prettierrc": "{}" });
  const r = cli(a, "init");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /format: \*\*\/\*\.\{ts,.*\} → prettier --write \{file\} · \.hitl\/\*\*\/\*\.md → prettier --write \{file\}/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a, ".hitl/hitl.config.json"), "utf8")).commands.format, { "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}": "prettier --write {file}", ".hitl/**/*.md": "prettier --write {file}" });
  const b = dir({});
  const rb = cli(b, "init");
  assert.match(rb.stdout, /format: auto \(no formatter declared\)/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(b, ".hitl/hitl.config.json"), "utf8")).commands.format, "auto");
});

test("detectCommands returns the formatters next to test/lint/typecheck", async () => {
  const d = await detectCommands(dir({ "stylua.toml": "" }));
  assert.deepEqual(d.commands.format, { "**/*.lua": "stylua {file}" });
  assert.equal(d.format[0].tool, "stylua");
  assert.equal((await detectCommands(dir({}))).commands.format, undefined);
});

// ------------------------------------------------------------------ formatFile with a fake formatter
test("formatFile: formatted, unchanged, error, missing tool, timeout — never throws", async () => {
  const root = dir({ "a.ts": "export const a = 'x';\n" });
  const cfg = { ...structuredClone(DEFAULTS), commands: { format: { "**/*.ts": fakeCmd } } };
  const r1 = await formatFile(root, "a.ts", cfg);
  assert.equal(r1.status, "formatted");
  assert.equal(fs.readFileSync(path.join(root, "a.ts"), "utf8"), 'export const a = "x";\n');
  assert.equal(r1.before, "export const a = 'x';\n");
  assert.equal((await formatFile(root, "a.ts", cfg)).status, "unchanged");
  assert.equal((await formatFile(root, "b.py", cfg)).status, "skipped");
  process.env.FAKE_FMT = "fail";
  try {
    const r2 = await formatFile(root, "a.ts", cfg);
    assert.equal(r2.status, "error");
    assert.match(r2.message, /exit 2: SyntaxError/);
  } finally { delete process.env.FAKE_FMT; }
  const r3 = await formatFile(root, "a.ts", { ...cfg, commands: { format: { "**/*.ts": "no-such-formatter-xyz {file}" } } });
  assert.equal(r3.status, "error");
  assert.match(r3.message, /no-such-formatter-xyz not found/);
  process.env.FAKE_FMT = "sleep";
  try {
    const t0 = Date.now();
    const r4 = await formatFile(root, "a.ts", cfg, { timeoutMs: 300 });
    assert.equal(r4.status, "timeout");
    assert.ok(Date.now() - t0 < 5000, "killed at the time limit");
  } finally { delete process.env.FAKE_FMT; }
});

test("Mason's bin is a fallback after PATH: a formatter found only there runs; a project-local one wins", async () => {
  // a tool named so that no PATH dir holds it; the Mason copy and the local copy mark the file differently
  const bin = "hitl-fake-mason-fmt";
  const tool = (d, mark, name = bin) => {
    fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, name);
    fs.writeFileSync(f, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e 'const fs=require("fs");fs.appendFileSync(process.argv[1],${JSON.stringify(mark)})' "$1"\n`);
    fs.chmodSync(f, 0o755);
  };
  const mason = path.join(TMP, "mason-bin");
  tool(mason, "// mason\n");
  const cfg = { ...structuredClone(DEFAULTS), commands: { format: { "**/*.ts": `${bin} {file}` } } };
  const prev = process.env.HITL_MASON_BIN;
  process.env.HITL_MASON_BIN = mason;
  try {
    assert.equal(masonBin(), mason);
    assert.equal(masonBin({ HITL_MASON_BIN: path.join(TMP, "no-such-dir") }), null, "used only if the dir exists");
    assert.equal(masonBin({ XDG_DATA_HOME: path.join(TMP, "xdg") }), null);
    fs.mkdirSync(path.join(TMP, "xdg/nvim/mason/bin"), { recursive: true });
    assert.equal(masonBin({ XDG_DATA_HOME: path.join(TMP, "xdg") }), path.join(TMP, "xdg/nvim/mason/bin"));
    const dirs = toolDirs("/r", "/a:/b");
    assert.deepEqual(dirs.slice(-3), ["/a", "/b", mason], "after PATH");
    // only in Mason's bin: found and run
    const a = dir({ ".prettierrc": "{}", "a.ts": "export const a = 1;\n" });
    const r1 = await formatFile(a, "a.ts", cfg);
    assert.equal(r1.status, "formatted", r1.message);
    assert.equal(fs.readFileSync(path.join(a, "a.ts"), "utf8"), "export const a = 1;\n// mason\n");
    // detection counts a Mason tool as available
    tool(mason, "", "prettier");
    assert.equal(detectFormatters(a)[0].available, true);
    // project-local node_modules/.bin wins over Mason
    const b = dir({ "a.ts": "export const a = 1;\n" });
    tool(path.join(b, "node_modules/.bin"), "// local\n");
    const r2 = await formatFile(b, "a.ts", cfg);
    assert.equal(r2.status, "formatted", r2.message);
    assert.equal(fs.readFileSync(path.join(b, "a.ts"), "utf8"), "export const a = 1;\n// local\n");
  } finally {
    if (prev === undefined) delete process.env.HITL_MASON_BIN; else process.env.HITL_MASON_BIN = prev;
  }
});

// ------------------------------------------------------------------ the lock guard (pure)
test("formatBreaksLock: only hashes the lock holds, and only when formatting moves them", () => {
  const lock = { symbols: { "a.ts#f": { sigHash: "S1", intentHash: "I1", todoHash: "T1" }, "a.ts#g": { sigHash: "S2", intentHash: "I2", todoHash: "T2" } },
    tests: { "t.ts#x": { bodyHash: "B9", intentHash: "I9" } }, tasks: { "QT-T1": { doneBodyHashes: { "a.ts#g": "B2" } } } };
  const state = { reviews: { "QT-T1": { bodyHashes: { "a.ts#f": "B1r" } } } };
  assert.deepEqual([...lockedHashes(lock, state, "a.ts#g")].sort(), ["B2", "I2", "S2", "T2"]);
  assert.deepEqual([...lockedHashes(lock, state, "a.ts#f")].sort(), ["B1r", "I1", "S1", "T1"]);
  const sym = (id, o) => ({ id, name: id.split("#")[1], sigHash: "s", bodyHash: "b", intentHash: "i", todoHash: "t", ...o });
  // f: body under implementation (not locked) moves → fine; g: done body moves → breaks; new symbol → fine
  const before = [sym("a.ts#f", { sigHash: "S1", bodyHash: "B1" }), sym("a.ts#g", { sigHash: "S2", bodyHash: "B2" }), sym("a.ts#h")];
  const after = [sym("a.ts#f", { sigHash: "S1", bodyHash: "B1x" }), sym("a.ts#g", { sigHash: "S2", bodyHash: "B2x" }), sym("a.ts#h", { bodyHash: "bx" })];
  assert.deepEqual(formatBreaksLock(lock, state, before, after), [{ id: "a.ts#g", name: "g", fields: ["body"] }]);
  // a signature approved unformatted
  assert.deepEqual(formatBreaksLock(lock, state, [sym("a.ts#f", { sigHash: "S1" })], [sym("a.ts#f", { sigHash: "S1x" })]), [{ id: "a.ts#f", name: "f", fields: ["sig"] }]);
  // a reviewed body (state.reviews) counts too
  assert.equal(formatBreaksLock(lock, state, [sym("a.ts#f", { bodyHash: "B1r" })], [sym("a.ts#f", { bodyHash: "zz" })]).length, 1);
  assert.deepEqual(formatBreaksLock(null, null, before, after), []);
});

// ------------------------------------------------------------------ hook (real index core)
test("post-edit hook: formats the file before indexing; the index holds the formatted hashes; a second format is a no-op", async () => {
  const root = makeProject();
  setFormat(root, { "**/*.ts": fakeCmd });
  const rel = "src/services/userService.ts";
  const claude = SVC.replace('throw new Error("TODO(impl): UserService.createUser");', "throw new Error('TODO(impl): UserService.createUser');");
  write(root, rel, claude);
  const r = hook(root, rel);
  assert.equal(r.code, 0);
  const now = fs.readFileSync(path.join(root, rel), "utf8");
  assert.equal(now, SVC, "the hook ran the formatter on Claude's file");
  const S = index(root).symbols[`${rel}#UserService.createUser`];
  const [pf] = await parseSources(root, [{ path: rel, content: SVC }], await loadConfig(root));
  assert.equal(S.bodyHash, pf.symbols.find((s) => s.name === "UserService.createUser").bodyHash);
  // the developer's format-on-save: no change, no drift
  spawnSync("node", [FAKE, path.join(root, rel)]);
  assert.equal(fs.readFileSync(path.join(root, rel), "utf8"), now);
  assert.equal(hook(root, rel).ctx.includes("HITL format"), false);
});

test("post-edit hook: a failing or hanging formatter warns once per session and never fails the tool call", () => {
  const root = makeProject();
  setFormat(root, { "**/*.ts": fakeCmd }, { formatTimeoutMs: 300 });
  const rel = "src/http/authController.ts";
  const before = fs.readFileSync(path.join(root, rel), "utf8");
  const r1 = hook(root, rel, { env: { FAKE_FMT: "fail" }, sid: "e1" });
  assert.equal(r1.code, 0);
  assert.match(r1.ctx, /HITL format: `node .*fakefmt\.mjs \{file\}` on src\/http\/authController\.ts: exit 2: SyntaxError/);
  assert.match(r1.ctx, /commands\.format/);
  assert.equal(fs.readFileSync(path.join(root, rel), "utf8"), before);
  assert.equal(hook(root, rel, { env: { FAKE_FMT: "fail" }, sid: "e1" }).ctx.includes("HITL format"), false, "same session: not repeated");
  const t0 = Date.now();
  const r2 = hook(root, rel, { env: { FAKE_FMT: "sleep" }, sid: "e2" });
  assert.equal(r2.code, 0);
  assert.match(r2.ctx, /timed out after 300 ms/);
  assert.ok(Date.now() - t0 < 10000);
  assert.ok(index(root).symbols[`${rel}#register`], "the file is still indexed");
});

test("post-edit hook: .hitl/ markdown is formatted (0.28.1), .hitl/ state is not; commands.format false leaves files alone", () => {
  const root = makeProject({ ".hitl/changes/x/proposal.md": "# 'x'\n", ".hitl/changes/x/.tasks-round.json": "{\"a\": 'x'}\n" });
  setFormat(root, { "**/*": fakeCmd });
  const md = ".hitl/changes/x/proposal.md";
  assert.equal(hook(root, md).code, 0);
  assert.equal(fs.readFileSync(path.join(root, md), "utf8"), '# "x"\n', "formatted as format-on-save would");
  const snap = ".hitl/changes/x/.tasks-round.json";
  hook(root, snap);
  assert.equal(fs.readFileSync(path.join(root, snap), "utf8"), "{\"a\": 'x'}\n", "hitl's own state is never formatted");
  setFormat(root, false);
  const rel = "src/a.ts";
  write(root, rel, "export const a = 'x';\n");
  assert.equal(hook(root, rel).code, 0);
  assert.equal(fs.readFileSync(path.join(root, rel), "utf8"), "export const a = 'x';\n");
});

test("post-edit hook: locked text approved unformatted is not reformatted (the file stays as Claude wrote it)", () => {
  // findByEmail is locked (and its body recorded at done) with single quotes, before the project formatted on edit
  const repo = (body) => `export interface User { id: string; email: string }

export class UserRepo {
  users: User[] = [];
  /**
   * Finds a user by email.
   * @task QT-T1 @impl manual @status skeleton @prio 2
   */
  findByEmail(email: string): User | undefined {
    return this.users.find((u) => u.email === email.toLowerCase() + '');
  }
  save(user: User): User { ${body} }
}
`;
  const root = makeProject({ "src/repo/userRepo.ts": repo("this.users.push(user); return user;") });
  setFormat(root, false);
  assert.equal(cli(root, "index", "--all").status, 0);
  const a = cli(root, "approve", "QT-T1", "--stage", "skeleton", "--by", "human", "--symbols", "UserRepo.findByEmail");
  assert.equal(a.status, 0, a.stdout + a.stderr);
  const lockPath = path.join(root, ".hitl/index/skeleton.lock.json");
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const id = "src/repo/userRepo.ts#UserRepo.findByEmail";
  lock.tasks["QT-T1"].doneBodyHashes = { [id]: index(root).symbols[id].bodyHash };
  fs.writeFileSync(lockPath, JSON.stringify(lock));
  // the project turns the formatter on; Claude edits save() in the same file
  setFormat(root, { "**/*.ts": fakeCmd });
  const rel = "src/repo/userRepo.ts";
  const claude = repo("this.users.push(user); return user; // saved");
  write(root, rel, claude);
  const r = hook(root, rel, { sid: "g1" });
  assert.equal(r.code, 0);
  assert.equal(fs.readFileSync(path.join(root, rel), "utf8"), claude, "put back as Claude wrote it");
  assert.match(r.ctx, /HITL format: left src\/repo\/userRepo\.ts unformatted: .* would also change locked UserRepo\.findByEmail \(body\)/);
  assert.equal(index(root).symbols[id].bodyHash, lock.tasks["QT-T1"].doneBodyHashes[id], "no drift from the hook");
  // a file without locked text is formatted as usual
  write(root, "src/b.ts", "export const b = 'y';\n");
  hook(root, "src/b.ts", { sid: "g1" });
  assert.equal(fs.readFileSync(path.join(root, "src/b.ts"), "utf8"), 'export const b = "y";\n');
});

// ------------------------------------------------------------------ hashing stays as it was
test("hashing is unchanged in 0.28: lock hashes taken before stay valid (pinned values)", () => {
  assert.equal(normalize("  return a + 'x' ;  // c\n", "ts"), "return a + 'x';");
  assert.equal(h(normalize("foo( a , b )\n", "ts")), h("foo(a,b)"));
  assert.equal(h("foo(a,b)"), "2dfe2081f7b10a12");
  assert.equal(h(normalize("def f(a):\n    return 'x'  # c\n", "py")), h("def f(a):return 'x'"));
});
