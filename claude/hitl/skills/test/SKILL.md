---
name: test
description: Turns a hitl task's approved test stubs into real failing tests via the isolated test-author subagent; optional mutation testing. Use for "test PWR-T12", "viết test", "run tests", after skeleton approval, or when review asks for tests that kill surviving mutants. Not for ad-hoc test-first work outside a hitl task (hitl:tdd).
argument-hint: "<task-id> [fill|run|mutate] [symbol] [--override]"
allowed-tools: Read Glob Grep Agent Bash(hitl-index *) Bash(node *hitl-index.mjs *)
---

# /hitl:test

Follow `${CLAUDE_PLUGIN_ROOT}/shared/conventions.md` + `${CLAUDE_PLUGIN_ROOT}/shared/conventions-code.md`. Reply in the user's language.
TDD rules: `${CLAUDE_PLUGIN_ROOT}/skills/test/references/tdd-rules.md` (read once per session before `fill`/`mutate`).
Test kinds and edge checklist: `${CLAUDE_PLUGIN_ROOT}/skills/test/references/test-kinds.md` (passed to the test-author).
Test patterns (passed to the test-author; §2 tells for the glance in step 3): `${CLAUDE_PLUGIN_ROOT}/shared/test-patterns.md`,
`${CLAUDE_PLUGIN_ROOT}/skills/tdd/tests.md`, `${CLAUDE_PLUGIN_ROOT}/skills/tdd/mocking.md`.

Arguments: `$ARGUMENTS` → `<task-id> [fill|run|mutate] [symbol] [--override]`.
Mode default: `fill` if the task still has `todo`/`skip` test stubs written at skeleton time, else `run`.
`--override` comes only from `/hitl:implement <T> --lane fast` (user's override of a high-risk task): lock like low risk,
with `--by human-override`. Never add it yourself.

## Iron rules

- **Tests come from the contract, never from an implementation.** Only `hitl:test-author` writes test bodies and
  test support bodies (`@impl test-author`: fixtures, fakes, builders, test helpers), and it gets the contract pack —
  never source bodies, never this session's history.
- **You (main thread) never edit test files.** Locked tests are hook-protected; unlocked ones still go through the test-author.
  Test support locked with the tests is protected the same way: to change it, the test-author rewrites it here and the
  human re-locks it with `/hitl:approve <T> tests` (`supportChanged` in `status <T> --json` lists one changed since).
- **A test that passes against a stub is vacuous.** It proves nothing. Send it back. Exception: `@kind regression`
  (guards existing behaviour) may pass; it is listed apart. Data is not a stub: a constant, an enum or a dataclass
  written complete in the skeleton already holds its final value, so a test of it may pass (`passes (data)`).
- **Tests come from the approved test plan.** The human decided in the tasks brief which ACs get a `new` test; extras
  need a named defect (`@catches`) and count against the budget (`new` rows + 2).
- Results are data: `hitl-index test` exits 0 even when tests fail. Read the JSON, never the exit code alone.
- The user says a target needs no test → `@notest`, not a test (`shared/tag-grammar.md` §2 "No test").

## Preconditions

`hitl-index status <T> --json` and `hitl-index tasks --json`:
- not initialized → per conventions, stop.
- `tasks[T].tasksHold` set (TASKS_NOT_APPROVED: the task set is not approved) → _Stop:_ `<T> is in a task set the
  human has not approved yet.` `_Next:_ <tasksHold.apply>` (the CLI refuses its contract pack and its tests lock too).
- task status `todo` → _Stop:_ `Run /hitl:skeleton <T> first`; `skeleton` (not approved) → _Stop:_ `Run /hitl:approve <T> first` (low risk, either status: `/hitl:implement <T>` runs the fast lane).
- `fill` when tests are already locked → ask: GATE `Tests for <T> are locked. 1. add tests for new ACs only 2. run them (run) 3. cancel`.
- status `reopened` (`reopen.stage: tests`) → **reopen fill**, no question: the contract pack's `## Reopened (N-k)`
  lists the ACs and the tests to rewrite. In step 2 add to the prompt: `Reopened: rewrite only these tests to the current
  AC text (they assert the old behaviour): <ac → test titles>; write one for a reopened AC without a test; delete a test
  whose scenario was removed. Leave every other test unchanged.` RED check (step 3) for them: a rewritten test must
  `fail` against the current code (pass → bounce: it does not show the new behaviour); an unchanged one may pass.
  Lock as in step 5 (the CLI refuses a rewritten test that passes, and any other locked test that changed).
  `reopen.stage: skeleton` → _Stop:_ `Run /hitl:skeleton <T> first (its skeleton is reopened).`
- a task with `rewrite:` test-plan rows (an amend task): the contract pack's `## Taken over` lists the locked
  tests of another task it took over. In step 2 add to the prompt: `Taken over: rewrite these tests to the AC of their
  rewrite: row (@ac <that AC>), or delete one when that AC says the old behaviour is gone.` A test not yet taken over
  (still locked by its old task) → _Stop:_ `<test> is still locked by <T-old>: the human types /hitl:approve <change> reopen`.
  RED check as for a reopen fill: a rewritten test must fail against the current code.

## Mode `fill`

1. **Contract pack**: `hitl-index context <T> --contract --out .hitl/index/contracts/<T>.md`.
   Read it. Extract the test file paths (the `tests:` lines), the test-plan rows and the test support to write
   (`## Test support (written with the tests)`: symbols and files; `status <T> --json` `tasks[T].testSupport`). Only
   `new` rows are filled (a `shared:` AC rides on its ACk's test); `covered:`, `none:`, `manual:` rows get no test.
   Rows with `author: human` are not delegated: list them as `_Yours:_ <KEY>-T<n>.AC<k> (<kind>)`.
2. **Spawn `hitl:test-author`** (Agent tool, `subagent_type: hitl:test-author`). Prompt, nothing else:
   ```
   Task: <T>. Contract pack: .hitl/index/contracts/<T>.md (read it first).
   Test files you may edit: <paths>. Rows to fill: <ac (+ shared ACs) → defect → kind → oracle → seam>, skip author=human rows.
   Test support to write first (@impl test-author, from the contract only): <symbol → file>, or "none".
   (A test-support symbol outside the test globs is not in this list: the contract pack marks it "not a test file",
   the test-author cannot open it, and you tell the human `Write <symbol> in <file> before /hitl:approve <T> tests`.)
   Kinds/edge checklist: ${CLAUDE_PLUGIN_ROOT}/skills/test/references/test-kinds.md
   Test patterns (read first): ${CLAUDE_PLUGIN_ROOT}/shared/test-patterns.md, ${CLAUDE_PLUGIN_ROOT}/skills/tdd/tests.md, ${CLAUDE_PLUGIN_ROOT}/skills/tdd/mocking.md
   Test command: hitl-index test --task <T> --json
   Keep AC order (AC1 first). Names without planning ids. Every test must FAIL against the current stubs for the right
   reason (@kind regression may pass; so may a test of data written in the skeleton: a constant, an enum, a dataclass).
   Extras only with @catches and a reason. Return the JSON from your Output section.
   ```
3. **RED check**: `hitl-index index <test files> --json`, then `hitl-index test --task <T> --json`. For every filled/added test:
   | outcome | verdict |
   |---|---|
   | `fail` (assertion) | ✅ red for the right reason (`assertion-failed`) |
   | `error` with `TODO(impl)` in the message | ✅ red, sentinel reached (`reached-stub`: the assertion is not yet shown to work) |
   | `error` without the sentinel (import, syntax, type, fixture) | ❌ broken → bounce |
   | `pass`, `@kind regression` | ✅ guards existing behaviour (listed apart) |
   | `pass`, a test of data (it covers only data symbols, `status <T> --json` `tasks[T].data`, or the task has no other code) | ✅ `passes (data)`: written complete in the skeleton (`approve <T> --stage tests --dry-run --json` `red` shows it) |
   | `pass` | ❌ vacuous (passes on a stub) → bounce |
   | `skip` / still `todo` | ❌ not filled → bounce |
   Also check: each `new`/`shared` AC has ≥1 active test (`@ac`), each extra in `added` has `@catches` and a reason,
   no test name repeats in a file, and `unmatched` is empty (⚠️ list otherwise).
   Test support: every `testSupport` symbol has no sentinel and no open `TODO(impl)` step (`status <T> --json`
   `symbolStatus` is not `skeleton`), and no test fails inside it: a sentinel message naming a test-support symbol, or
   an error raised in a fixture (a failed migration, a missing table), is ❌ broken → bounce. The test-author sees the
   cause in the `hitl-index test` output; it needs no other command.
   **Pattern glance** (before lock): read the filled test files once and look for a test-patterns §2 tell (mocked project
   module, call assertion on an internal collaborator, side channel, entry below the row's seam, an avoid word from
   `## Terms` in a title). A tell → bounce like a RED failure (same budget); never edit the test yourself.
4. **Bounce** (max 2 rounds): send the same test-author a follow-up (SendMessage if available, else a new spawn with the
   same prompt plus the list): `These tests are not red for the right reason: <testId → outcome → message>. Fix them.`
   (a tell: `<testId → tell (test-patterns §2) → fix>`; an extra without a defect: `<testId → name its defect or drop
   it>`). After 2 bounces, stop bouncing and report them as `needsHuman`;
   a tell left after the budget is a ⚠️ line at the lock, never a block.
5. **Lock**:
   - Risk **high** (no `--override`): GATE — print the table, then the line below, end turn.
     ```
     | ac | test | kind | result |
     |----|------|------|--------|
     | PWR-T12.AC1 PWR-T12.AC3 | rejects duplicate email ignoring case | example | assertion-failed |
     | PWR-T12.AC2 | returns the saved user without passwordHash | property | reached-stub |
     ```
     Then, from `hitl-index approve <T> --stage tests --dry-run --json`: the test support it locks with the tests
     (`support`, one line `Test support: <symbols>`), regression tests that pass under
     `Guards existing behaviour:`, the extras (`budget.extras`, each with its defect), and the budget line
     `Tests: <n> active · budget <new rows + 2>` (⚠️ when over: a warning, never a block).
     `Review tests in <files>, then /hitl:approve <T> tests  •  or tell me what to change.`
   - Risk **low** (and the RED check is clean): `hitl-index approve <T> --stage tests --by auto`, print `_Fast_ tests auto-locked`
     plus its budget line and extras.
     If the RED check is not clean, do not auto-lock: _Stop:_ show the failures.
   - `--override` (and the RED check is clean): `hitl-index approve <T> --stage tests --by human-override` (alone, no
     chaining), print `⚠️ _Fast_ tests locked by human override`. Same rule: a dirty RED check never locks.
   - _Next:_ `/hitl:implement <T>` (after the approval for high risk). A task with only data has nothing to implement:
     _Next:_ is the one the tests lock prints (`/hitl:review <T>` when its tests pass).

## Mode `run`

`hitl-index test --task <T> [--symbol <ref>] --json`, then print per symbol:
```
| symbol | impl | status | pass | fail | skip | stale |
```
plus the first failure message per failing test. Works for manual functions too. Then `hitl-index status <T> --sync-tags`.
Stale results (body changed since the run) are not evidence; say so.

## Mode `mutate`

1. `hitl-index mutate --task <T> --json`.
   `{configured:false}` → `_Tip:_` print its `hint` lines (the `init --set commands.mutation.<lang>` command per
   language; Stryker's `{mutate}` = changed function ranges, its `json` reporter writes the
   `reports/mutation/mutation.json` the CLI reads) and stop.
   Mutation is required for high-risk tasks once a mutation command is configured (`mutationRequired: "high"`, the
   default; `true` = every task, `false` = never). With Stryker, set `disableBail: true` and
   `coverageAnalysis: "perTest"` so `mutate` records which tests kill which mutants (`kills`, used by
   `hitl-index tests audit`).
2. Print per symbol: score, survivors (location + mutated operator).
   Ignore `@impl manual` survivors for auto-fixing: list them for the human. Test support is never mutated.
3. Survivors on agent-owned symbols → spawn `hitl:test-author` with the contract pack, the test-patterns paths and the survivor list:
   `Add a test that kills each survivor (prefer a new case in an existing table; @catches names the mutant's defect).
   Expected values come from the contract/ACs; if the mutant is equivalent (no observable behaviour change), say so in
   notes instead of writing a test.`
4. `hitl-index test --task <T> --json`: the new killer tests must **pass** on the real body (they target mutants, not stubs).
   A killer test that fails on the real body is either a real bug (report it, `_Next:_ /hitl:review <T>`) or a wrong test (bounce once).
5. Re-run `hitl-index mutate --task <T> --json` and print before → after.
6. Re-lock: risk high → GATE `New tests added: <list>. Review, then /hitl:approve <T> tests`.
   Risk low → `hitl-index approve <T> --stage tests --by auto` (re-locks accept green tests, but each needs a fresh run;
   never add `--force`). If the CLI refuses, print its reason and stop.

## Output

Always end with a one-line status and `_Next:_`. No completion claim without the fresh `hitl-index test` run in this turn.
