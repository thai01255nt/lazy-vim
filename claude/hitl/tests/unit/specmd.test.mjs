// v3 spec layer — parsers (lib/specmd.mjs) and ids (lib/specids.mjs): templates parse clean, each parse-level code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLivingSpec, parseDelta, parseGlossary, parseProposal, parseDesign, blockHash, legacyBlockHash, hashMatches, bizLint, glossaryNames, findClarifications, artifactDecision, usedIds,
  canonicalBlock, wrapBlockHash, lineBlockHash, unescapeMd, unescapeText } from "../../scripts/lib/specmd.mjs";
import { parseId, compareIds, allocate, rewriteIds, isChangeId, SPECREF_RE, today } from "../../scripts/lib/specids.mjs";

const TPL = join(dirname(fileURLToPath(import.meta.url)), "../../shared/templates");
const FILL = { "change-id": "feat-sample", capability: "accounts", KEY: "ACC", OTHER: "LACC", "YYYY-MM-DD": "2026-01-01", n: "3", m: "1", r: "2", k: "1", p: "4" };
const fill = (t) => t.replace(/\{([^{}]+)\}/g, (_, k) => FILL[k] ?? "sample words");
const tpl = (name) => fill(readFileSync(join(TPL, name), "utf8"));
const codes = (doc) => doc.items.map((i) => i.code);
const errors = (doc) => doc.items.filter((i) => i.level === "error");
const has = (doc, code, level) => doc.items.some((i) => i.code === code && (!level || i.level === level));

const LIVING = `<!-- audience: business · generated -->
# Accounts
> capability: accounts | updated: 2026-10-20

## Purpose
Who can sign in.

## Requirements

### Requirement: ACC-R1 Sign in
When a user signs in, the system SHALL check the password.
Quality: security
Rules: ACC-BR1

#### Scenario: ACC-R1.S1 Correct password
- GIVEN a user
- WHEN they sign in
- THEN they see home
  and a greeting

## Rules

### Rule: ACC-BR1 Lockout
Five wrong passwords lock the account.

## Retired IDs
- ACC-R2 Remember me — removed by feat-x (2026-10-01): unsafe

## Change History
- 2026-10-01 feat-x: +ACC-R1 -ACC-R2
`;

const delta = (body, meta = "> capability: accounts | change: feat-y") => `# Delta: Accounts\n${meta}\n\n${body}`;
const REQ = (id, extra = "") => `### Requirement: ${id} Title\nWhen x, the system SHALL y.\n${extra}\n#### Scenario: ${id}.S1 Ex\n- WHEN a\n- THEN b\n`;

test("templates parse to zero errors after placeholder fill", () => {
  const spec = parseLivingSpec(tpl("spec.md"), "spec.md");
  assert.deepEqual(errors(spec), []);
  assert.equal(spec.key, null, "0.13: no capability key in the meta");
  assert.deepEqual(spec.blocks.map((b) => b.id), ["ACC-R3", "ACC-BR3", "ACC-UC3"]);
  const d = parseDelta(tpl("spec-delta.md"), "delta.md");
  assert.deepEqual(errors(d), []);
  assert.deepEqual(d.blocks.map((b) => `${b.op} ${b.id}`), ["ADDED ACC-R3", "ADDED ACC-R4", "MODIFIED LACC-R1", "REMOVED LACC-R2", "ADDED ACC-BR3", "ADDED ACC-BR1", "ADDED ACC-UC3"]);
  assert.equal(d.change, "feat-sample");
  const p = parseProposal(tpl("proposal.md"), "proposal.md");
  assert.deepEqual(errors(p), []);
  assert.equal(p.status, "draft");
  assert.equal(p.capabilities[0].capability, "accounts");
  assert.equal(artifactDecision(p, "design"), "included");
  const g = parseGlossary(tpl("glossary.md"), "glossary.md", { delta: true });
  assert.deepEqual(errors(g), []);
  assert.equal(g.terms[0].op, "ADDED");
  assert.equal(g.terms.length, 1, "the rules comment creates no term");
  const ds = parseDesign(tpl("design.md"), "design.md");
  assert.deepEqual(errors(ds), []);
  assert.equal(ds.decisions[0].id, "ACC-D1");
  for (const f of ["proposal.md", "spec.md", "spec-delta.md", "glossary.md", "design.md", "data-model.md"])
    assert.match(readFileSync(join(TPL, f), "utf8").split("\n")[0], /^<!-- audience: (business|dev)\b/, f);
});

test("living spec: fields, priority, quality, rules, scenarios, retired, history", () => {
  const d = parseLivingSpec(LIVING, "s.md");
  assert.deepEqual(errors(d), []);
  assert.equal(d.title, "Accounts");
  assert.equal(d.updated, "2026-10-20");
  assert.equal(d.purpose, "Who can sign in.");
  const r = d.blocks[0];
  assert.equal(r.priority, "must");
  assert.equal(r.quality, "security");
  assert.deepEqual(r.rules, ["ACC-BR1"]);
  assert.equal(r.statement, "When a user signs in, the system SHALL check the password.");
  assert.deepEqual(r.scenarios[0].steps.at(-1), { kw: "THEN", text: "they see home and a greeting" });
  assert.deepEqual(d.retired.map((x) => [x.id, x.title]), [["ACC-R2", "Remember me"]]);
  assert.equal(d.history.length, 1);
  const u = usedIds(d);
  assert.deepEqual([...u.R].sort(), [1, 2]);
  assert.deepEqual([...u.S.get("ACC-R1")], [1]);
});

test("priority from the RFC 2119 keyword; mixed keywords warn", () => {
  const p = (stmt) => parseDelta(delta(`## ADDED Requirements\n### Requirement: ACC-R1 T\n${stmt}\n#### Scenario: ACC-R1.S1 E\n- WHEN a\n- THEN b\n`), "d").blocks[0];
  assert.equal(p("The system SHOULD x.").priority, "should");
  assert.equal(p("The system MAY x.").priority, "could");
  assert.equal(p("The system MUST x.").priority, "must");
  const d = parseDelta(delta(`## ADDED Requirements\n### Requirement: ACC-R1 T\nThe system SHALL x and MAY y.\n#### Scenario: ACC-R1.S1 E\n- WHEN a\n- THEN b\n`), "d");
  assert.ok(has(d, "REQ_MULTI_KEYWORD", "warn"));
});

test("parse-level error and warning codes", () => {
  const cases = [
    ["SPEC_UNKNOWN_SECTION", parseLivingSpec(LIVING + "\n## Notes\nx\n", "s"), "error"],
    ["SPEC_UNKNOWN_SECTION", parseDelta(delta("## Notes\nx\n"), "d"), "warn"],
    ["SPEC_PARSE", parseLivingSpec("# A\n## Requirements\n", "s"), "error"],
    ["SPEC_PARSE", parseLivingSpec(LIVING.replace("### Rule: ACC-BR1 Lockout", "### Rul ACC-BR1"), "s"), "error"],
    ["SPEC_PARSE", parseLivingSpec(LIVING.replace("Quality: security", "Quality: speed"), "s"), "error"],
    ["SPEC_PARSE", parseLivingSpec(LIVING.replace("- WHEN they sign in", "- When they sign in"), "s"), "error"],
    ["SPEC_PARSE", parseDelta(delta(`## ADDED Rules\n${REQ("ACC-R1")}`), "d"), "error"],
    ["ID_BAD_FORMAT", parseDelta(delta("## ADDED Requirements\n### Requirement: ACC-BR1 T\nThe system SHALL x.\n"), "d"), "error"],
    ["ID_BAD_FORMAT", parseDelta(delta("## ADDED Requirements\n### Requirement: R-1 T\nThe system SHALL x.\n"), "d"), "error"],
    ["ID_DUP", parseLivingSpec(LIVING.replace("## Rules", REQ("ACC-R1") + "\n## Rules"), "s"), "error"],
    ["ID_DUP", parseLivingSpec(LIVING.replace("## Rules", REQ("ACC-R2") + "\n## Rules"), "s"), "error"],
    ["REQ_NO_KEYWORD", parseDelta(delta("## ADDED Requirements\n### Requirement: ACC-R1 T\nThe system sends x.\n#### Scenario: ACC-R1.S1 E\n- WHEN a\n- THEN b\n"), "d"), "error"],
    ["REQ_NO_SCENARIO", parseDelta(delta("## ADDED Requirements\n### Requirement: ACC-R1 T\nThe system SHALL x.\n"), "d"), "error"],
    ["REQ_NO_SCENARIO", parseDelta(delta("## ADDED Requirements\n### Requirement: ACC-R1 T <!-- migrated -->\nThe system SHALL x.\n"), "d"), "warn"],
    ["REQ_NO_SCENARIO", parseLivingSpec(LIVING.replace("## Rules", "### Requirement: ACC-R3 T\nThe system SHALL x.\n\n## Rules"), "s"), "warn"],
    ["REQ_TOO_LONG", parseDelta(delta(`## ADDED Requirements\n### Requirement: ACC-R1 T\nThe system SHALL ${"x".repeat(520)}.\n#### Scenario: ACC-R1.S1 E\n- WHEN a\n- THEN b\n`), "d"), "warn"],
    ["SCN_NO_WHEN_THEN", parseDelta(delta("## ADDED Requirements\n### Requirement: ACC-R1 T\nThe system SHALL x.\n#### Scenario: ACC-R1.S1 E\n- GIVEN a\n- THEN b\n"), "d"), "error"],
    ["SCN_ID_MISMATCH", parseDelta(delta("## ADDED Requirements\n### Requirement: ACC-R1 T\nThe system SHALL x.\n#### Scenario: ACC-R2.S1 E\n- WHEN a\n- THEN b\n"), "d"), "error"],
    ["DELTA_RENAMED_UNSUPPORTED", parseDelta(delta("## RENAMED Requirements\n- FROM: a\n- TO: b\n"), "d"), "error"],
    ["DELTA_CONFLICT", parseDelta(delta(`## ADDED Requirements\n${REQ("ACC-R1")}\n## REMOVED Requirements\n### Requirement: ACC-R1 T\nReason: x\n`), "d"), "error"],
    ["ID_DUP", parseDelta(delta(`## ADDED Requirements\n${REQ("ACC-R1")}\n${REQ("ACC-R1")}`), "d"), "error"],
    ["MODIFIED_NO_CHANGED_LINE", parseDelta(delta(`## MODIFIED Requirements\n${REQ("ACC-R1")}`), "d"), "error"],
    ["REMOVED_NO_REASON", parseDelta(delta("## REMOVED Requirements\n### Requirement: ACC-R1 T\n"), "d"), "error"],
    ["SPEC_UNKNOWN_SECTION", parseDelta(delta("## Retired IDs\n- ACC-R9 x\n"), "d"), "error"],
    ["SPEC_PARSE", parseDelta(delta(REQ("ACC-R1"), "> capability: accounts"), "d"), "error"],
  ];
  for (const [code, doc, level] of cases) assert.ok(has(doc, code, level), `${code}/${level}: got ${JSON.stringify(doc.items.map((i) => [i.code, i.level]))}`);
});

test("delta: Changed:/Reason: lines are kept out of the living text; comments stripped", () => {
  const d = parseDelta(delta(`## MODIFIED Requirements\n${REQ("ACC-R1")}Changed: now case-insensitive <!-- one line -->\n\n## REMOVED Requirements\n### Requirement: ACC-R2 Old\nReason: unused\n`), "d");
  const [m, r] = d.blocks;
  assert.equal(m.changed, "now case-insensitive");
  assert.doesNotMatch(m.livingText, /Changed:|<!--/);
  assert.match(m.text, /Changed:/);
  assert.equal(r.reason, "unused");
  assert.deepEqual(errors(d), []);
});

test("migrated delta may carry ## Retired IDs", () => {
  const d = parseDelta(delta(`## ADDED Requirements\n${REQ("ACC-R1")}\n## Retired IDs <!-- migrated -->\n- ACC-R2 Old — dropped\n`), "d");
  assert.deepEqual(errors(d), []);
  assert.deepEqual(d.retired.map((r) => r.id), ["ACC-R2"]);
});

test("headers inside fenced code are ignored", () => {
  const d = parseLivingSpec(LIVING.replace("Five wrong passwords lock the account.", "Five wrong.\n```\n## Notes\n### Requirement: nope\n```"), "s");
  assert.deepEqual(errors(d), []);
  assert.match(d.blocks[1].livingText, /## Notes/);
});

test("glossary: living + delta, case-folded identity, duplicates", () => {
  const g = parseGlossary("# Glossary\n> updated: 2026-01-01\n### Term: Reset link\nA link.\n_Avoid_: token, magic link\n", "G");
  assert.deepEqual(errors(g), []);
  assert.deepEqual(g.terms[0].avoid, ["token", "magic link"]);
  assert.equal(g.terms[0].key, "reset link");
  const dup = parseGlossary("# Glossary\n### Term: Reset link\nA.\n### Term: reset LINK\nB.\n", "G");
  assert.ok(has(dup, "ID_DUP"));
  const d = parseGlossary("# G\n## ADDED Terms\n### Term: A\nx\n## REMOVED Terms\n### Term: a\nReason: y\n", "g", { delta: true });
  assert.ok(has(d, "DELTA_CONFLICT"));
  assert.ok(has(parseGlossary("# G\n## RENAMED Terms\n", "g", { delta: true }), "DELTA_RENAMED_UNSUPPORTED"));
});

test("proposal: required sections, capabilities table, none, artifacts", () => {
  const p = parseProposal("# T\n> change: docs-x | status: approved\n## Why\nx\n## Capabilities\nnone (no behaviour change)\n", "p");
  assert.deepEqual(p.items.filter((i) => i.code === "PROPOSAL_SECTION_MISSING").map((i) => i.ref), ["What changes", "Artifacts"]);
  assert.equal(p.noBehaviourChange, true);
  assert.equal(p.capabilities.length, 0);
  const q = parseProposal("# T\n> change: feat-x | status: draft\n## Why\n## What changes\n## Capabilities\n| capability | key | change | requirements |\n|---|---|---|---|\n| billing | BIL | retired | -BIL-R1 |\n## Artifacts\n| artifact | decision | why |\n|---|---|---|\n| design | asked → skipped | small |\n## Deferred\n- later\n", "p");
  assert.deepEqual(q.capabilities.map((c) => [c.capability, c.key, c.change]), [["billing", "BIL", "retired"]]);
  assert.equal(artifactDecision(q, "design"), "skipped");
  assert.deepEqual(q.deferred, ["later"]);
  assert.ok(has(parseProposal("# T\n> change: feat-x\n", "p"), "SPEC_PARSE"));
});

test("design: decisions table with alternatives, bad status, bad serves, contracts", () => {
  const d = parseDesign(`# Design: X\n> change: feat-x | status: approved\n## Decisions\n| id | decision | why | alternatives | cost if wrong | serves | status |\n|---|---|---|---|---|---|---|\n| ACC-D1 | a | b | c | d | ACC-R1, ACC-BR1 | accepted |\n| ACC-D2 | a | b | c | d | foo | maybe |\n| ACC-D3 | a | b | c | d | — | superseded by ACC-D1 |\n## Contracts\n- contracts/api.yaml — public HTTP\n`, "d");
  assert.deepEqual(d.decisions[0].serves, ["ACC-R1", "ACC-BR1"]);
  assert.equal(d.decisions[0].alternatives, "c");
  assert.equal(d.decisions[2].supersededBy, "ACC-D1");
  assert.ok(has(d, "DESIGN_DEC_STATUS"));
  assert.ok(has(d, "DESIGN_SERVES_UNKNOWN"));
  const legacy = parseDesign("# Design: X\n> change: feat-x | status: draft\n## Decisions\n| id | decision | why | serves | status |\n|---|---|---|---|---|\n| D-1 | a | b | — | accepted |\n", "d");
  assert.ok(has(legacy, "IDS_LEGACY") && !legacy.decisions.length, "a pre-0.13 D-n points to /hitl:migrate");
  assert.match(legacy.items.find((i) => i.code === "IDS_LEGACY").message, /run \/hitl:migrate/);
  assert.deepEqual(d.contracts, [{ file: "contracts/api.yaml", boundary: "public HTTP", line: 10 }]);
});

test("blockHash (0.14.1) is formatter-stable: blank lines, padding, table cells, bullets, emphasis; the ≤ 0.14.0 hash still matches", () => {
  assert.equal(blockHash("a  \n\n\n\nb\n\n"), blockHash("a\n\nb"));
  assert.equal(blockHash("a\nb"), blockHash("a\n\nb"), "a blank line added after a heading changes nothing");
  assert.equal(blockHash("### R\nx *y*\n| a | b |\n|---|---|\n| 1 | 2 |\n* z\n- THEN q\nChanged: c"),
    blockHash("### R\n\nx _y_\n\n| a   | b   |\n| --- | --- |\n| 1   | 2   |\n\n- z\n- THEN q\n  Changed: c"));
  assert.notEqual(blockHash("a b"), blockHash("a c"));
  assert.match(blockHash("x"), /^sha256:[0-9a-f]{64}$/);
  assert.equal(legacyBlockHash("a  \n\n\nb"), legacyBlockHash("a\n\nb"));
  assert.ok(hashMatches(legacyBlockHash("a\n\nb"), "a\n\nb") && hashMatches(blockHash("a\nb"), "a\n\nb") && !hashMatches(blockHash("a"), "b"));
});

// 0.28.1: prettier adds markdown backslash escapes (`a % or \_ in`, `SyncOrder\*Request`, `"\*"`) that render the same
test("0.28.1 canonical form: backslash escapes of ASCII punctuation are dropped outside code spans and fences", () => {
  const same = (a, b) => assert.equal(blockHash(a), blockHash(b), `${a} ≠ ${b}`);
  const req = (t) => `### Requirement: FX-R1 Values\n\nThe system SHALL accept ${t}.`;
  same(req("a % or \\_ in the value"), req("a % or _ in the value"));
  same(req("a SyncOrder\\*Request"), req("a SyncOrder*Request"));
  same(req('If-None-Match "\\*"'), req('If-None-Match "*"'));
  same(req("\\[x\\] and \\<tag\\> and 1\\. and \\#5"), req("[x] and <tag> and 1. and #5"));
  same("- \\+ one\n- two", "- + one\n- two");
  // `\\` is one backslash; a backslash before anything else stays
  assert.equal(unescapeMd("a \\\\_ b"), "a \\_ b");
  assert.equal(unescapeMd("C:\\Users\\x and \\d+"), "C:\\Users\\x and \\d+");
  assert.notEqual(blockHash(req("C:\\Users")), blockHash(req("C:Users")));
  // inside a code span or a fence the backslash is content
  assert.equal(unescapeMd("`a\\_b` and a\\_b"), "`a\\_b` and a_b");
  assert.notEqual(blockHash(req("`a\\_b`")), blockHash(req("`a_b`")));
  const fence = (t) => `### Requirement: FX-R1 Values\n\nThe system SHALL parse:\n\n\`\`\`\n${t}\n\`\`\``;
  assert.notEqual(blockHash(fence("a\\_b")), blockHash(fence("a_b")));
  assert.equal(unescapeText("x\\_y\n```\nx\\_y\n```\n<!-- x\\_y -->"), "x_y\n```\nx\\_y\n```\n<!-- x\\_y -->");
  // a table cell's `\\|` stays a pipe inside the cell
  assert.notEqual(canonicalBlock("| a \\| b |"), canonicalBlock("| a | b |"));
  assert.equal(canonicalBlock("| a \\_ b |"), canonicalBlock("| a _ b |"));
  // the known trade-off: `\\*b\\*` (literal stars) and `*b*` (emphasis) hash alike
  same(req("a \\*b\\* c"), req("a *b* c"));
});

test("0.28.1 compatibility: a block without escapes keeps its hash; a 0.27–0.28.0 hash of a block with escapes still matches", () => {
  for (const t of ["The system SHALL x.", "- WHEN a\n- THEN b __init__", "| a | b |\n|---|---|\n| 1 | 2 |", "a `x\\_y` b", "C:\\Users"]) {
    assert.equal(blockHash(t), wrapBlockHash(t), t);
  }
  const esc = "### Requirement: FX-R1 Values\n\nThe system SHALL accept a % or \\_ in the value.";
  assert.notEqual(blockHash(esc), wrapBlockHash(esc), "escapes counted in 0.27–0.28.0");
  assert.ok(hashMatches(wrapBlockHash(esc), esc), "a base hash 0.28.0 stored over the escaped text");
  assert.ok(hashMatches(blockHash(esc.replace("\\_", "_")), esc), "a hash stored before prettier escaped the text");
  assert.ok(hashMatches(lineBlockHash(esc), esc) && hashMatches(legacyBlockHash(esc), esc));
  assert.ok(!hashMatches(wrapBlockHash(esc), esc.replace("value", "values")));
});

test("0.28.1 glossary: an _Avoid_ label prettier wrote as \\_Avoid_: or *Avoid*: still lists the words to avoid", () => {
  const g = (avoid) => parseGlossary(`# Glossary\n> updated: 2026-12-01\n\n### Term: Wildcard\nA key with a _ inside.\n${avoid} star, \\_ glob\n`, "GLOSSARY.md");
  for (const a of ["_Avoid_:", "\\_Avoid_:", "*Avoid*:"]) assert.deepEqual(g(a).terms[0].avoid, ["star", "_ glob"], a);
  // joined onto the definition by a wrapping formatter
  const j = parseGlossary("# Glossary\n> updated: 2026-12-01\n\n### Term: Wildcard\nA key with a _ inside. \\_Avoid_: star\n", "GLOSSARY.md");
  assert.deepEqual(j.terms[0].avoid, ["star"]);
});

test("0.28.1 living spec: a Retired IDs or Change History item a formatter wrapped keeps its continuation lines", () => {
  const text = (retired, history) => `# Accounts\n\n> capability: accounts | updated: 2026-10-20\n\n## Requirements\n\n### Requirement: ACC-R1 Sign in\n\nThe system SHALL let a user sign in.\n\n#### Scenario: ACC-R1.S1 Signs in\n\n- WHEN a user signs in\n- THEN it works\n\n## Retired IDs\n\n${retired}\n\n## Change History\n\n${history}\n`;
  const one = parseLivingSpec(text("- ACC-R4 Security questions — removed by feat-2fa (2026-10-20): replaced by two-factor sign-in\n- ACC-R5 Hints — removed by feat-2fa (2026-10-20): gone",
    "- 2026-10-20 feat-2fa: +TFA-R1 -ACC-R4 (two-factor sign-in replaces security questions)\n- 2026-09-01 feat-signin: +ACC-R1"), "x");
  const wrapped = parseLivingSpec(text("- ACC-R4 Security questions — removed by feat-2fa (2026-10-20): replaced by\n  two-factor sign-in\n- ACC-R5 Hints — removed by feat-2fa (2026-10-20): gone",
    "- 2026-10-20 feat-2fa: +TFA-R1 -ACC-R4 (two-factor sign-in replaces security\n  questions)\n- 2026-09-01 feat-signin: +ACC-R1"), "x");
  assert.deepEqual(wrapped.retired.map((r) => [r.id, r.title, r.raw]), one.retired.map((r) => [r.id, r.title, r.raw]));
  assert.deepEqual(wrapped.history, one.history);
  assert.equal(one.retired[0].raw, "- ACC-R4 Security questions — removed by feat-2fa (2026-10-20): replaced by two-factor sign-in");
});

test("bizLint flags code tokens, skips fences/meta/rule tables and glossary terms", () => {
  const text = "# T\n> change: feat_x | status: draft\nUse `resetToken` and sendMail() via user_id in src/a/b.ts with POST /reset.\nThe ResetLink is fine.\n```\nfooBar()\n```\n### Rule: ACC-BR1 X\n| user_id | out |\n";
  const hits = bizLint(text, { terms: ["resetlink"] });
  assert.deepEqual([...new Set(hits.map((h) => h.rule))].sort(), ["backtick", "call", "camelCase", "http", "path", "snake_case"]);
  assert.ok(hits.every((h) => h.line === 3));
});

test("0.20 bizLint: a proper noun the glossary uses (term name word or definition) is not a code token; code tokens still are", () => {
  const g = parseGlossary("# Glossary\n\n### Term: Alpha\n\nA formula a researcher submits to WorldQuant BRAIN for scoring.\n_Avoid_: AlphaExpr\n\n### Term: PayPal account\n\nA payment account.\n", "G.md");
  const names = glossaryNames(g.terms);
  assert.deepEqual(names, ["WorldQuant", "PayPal"], "not the _Avoid_ word");
  const text = "The WorldQuant score of an Alpha.\nPaid by PayPal.\nUse AlphaExpr, alphaId, userId and DataLoader.\n";
  const hits = bizLint(text, { terms: g.terms.map((t) => t.term), names });
  assert.deepEqual(hits.map((h) => h.token), ["AlphaExpr", "alphaId", "userId", "DataLoader"]);
  assert.deepEqual(bizLint("The WorldQuant score.", {}).map((h) => h.token), ["WorldQuant"], "not in the glossary: still flagged");
  assert.deepEqual(bizLint("`WorldQuant` is set in world_quant.", { names }).map((h) => h.rule), ["backtick", "snake_case"], "names cover the camelCase rule only");
});

test("findClarifications", () => {
  assert.deepEqual(findClarifications("a [NEEDS CLARIFICATION: who?]\n```\n[NEEDS CLARIFICATION: no]\n```\n<!-- [NEEDS CLARIFICATION: no] -->"), [{ line: 1, text: "[NEEDS CLARIFICATION: who?]" }]);
});

test("specids: parse, compare, allocate, rewrite, change ids", () => {
  assert.deepEqual(parseId("ACC-R3.S2"), { id: "ACC-R3.S2", key: "ACC", kind: "S", n: 3, k: 2, req: "ACC-R3" });
  assert.equal(parseId("ACC-BR1").kind, "BR");
  assert.equal(parseId("R-1"), null);
  assert.deepEqual(["ACC-R10", "ACC-BR1", "ACC-R2", "ACC-R2.S1"].sort(compareIds), ["ACC-R2", "ACC-R2.S1", "ACC-R10", "ACC-BR1"]);
  assert.deepEqual(allocate(new Set([1, 4]), 2), [5, 6]);
  assert.deepEqual(allocate([], 1), [1]);
  assert.equal(rewriteIds("ACC-R7 ACC-R7.S1 ACC-R70 XACC-R7 ACC-R8", { "ACC-R7": "ACC-R8", "ACC-R8": "ACC-R9" }), "ACC-R8 ACC-R8.S1 ACC-R70 XACC-R7 ACC-R9");
  assert.ok(isChangeId("feat-password-reset"));
  assert.ok(!isChangeId("feature-x") && !isChangeId("feat-" + "a".repeat(50)));
  assert.ok(SPECREF_RE.test("ACC-UC1") && !SPECREF_RE.test("ACC-S1"));
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
});
