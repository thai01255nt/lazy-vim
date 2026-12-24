---
name: implement
description: Implements an approved task function by function in priority order. Agent-owned (@impl agent) functions go to the implementer subagent with a precise context slice and must turn their locked failing tests green; human-owned (@impl manual) functions are handed to the user with their context and verified after the user writes them. Low-risk tasks run the fast lane (auto skeleton, tests, implementation); the user may force it on a high-risk task with --lane fast (human override, flagged for human review). --feature <change-id> builds every task of a change in order and ends with one combined review (build-then-review). Use when the user says "implement PWR-T12", "làm PWR-T12", "fill <function>", "implement the whole feature".
argument-hint: "<task-id> [symbol] [--all] [--lane fast] | --feature <change-id> [--lane fast]"
disable-model-invocation: true
allowed-tools: Read Glob Grep Edit Agent Skill Bash(hitl-index *) Bash(node *hitl-index.mjs *)
---

# /hitl:implement

Follow `${CLAUDE_PLUGIN_ROOT}/shared/conventions.md` + `${CLAUDE_PLUGIN_ROOT}/shared/conventions-code.md` (conventions.md: language, CLI invocation, gate protocol, emoji; conventions-code.md: quality checklist).
Reply in the user's language. Code, tags and identifiers stay English.

Arguments: `$ARGUMENTS` → `<task-id> [symbol] [--all] [--lane fast]` or `--feature <change-id> [--lane fast]`
(a v0.5 tasks/planning file name still works).
No task id → take the first frontier task from `hitl-index status --json` (`.next`), say `_Assumed:_ <KEY>-T<n>`, continue
(`--lane fast` without a task id or `--feature` → _Stop:_ `--lane fast needs an explicit task: /hitl:implement <T> --lane fast`).
`--feature <change-id>` → follow `references/feature-run.md` instead of the steps below (it calls them per task).

## Iron rules

- **You (main thread) never write the body of an `@impl agent` function.** The `hitl:implementer` subagent does, from a context slice.
- **You never edit an `@impl manual` function body.** The human does (a hook denies it anyway).
- **Test support (`@impl test-author`: fixtures, fakes, builders, test helpers) is never implement work.** `/hitl:test`
  wrote it and the tests lock locked it; neither you nor the implementer edits it (a hook denies it).
- **You never edit tests, `@`-tags, locked signatures or docstrings.** If the contract or the plan looks wrong, stop and print
  the spec change proposal card (step 3). Only exception: after the user picks option 1 there and answers Y to the
  `_Delta:_` preview, edit per `${CLAUDE_PLUGIN_ROOT}/shared/amend-spec.md` (the change's spec delta / design.md, AC text,
  `@dec` lines — nothing else).
- **No completion claim without a fresh `hitl-index test` run in this turn** (verification-before-completion).
  "Implementer said green" is a claim, not evidence. Re-run.
- One function at a time. Each function ends with a fresh test result printed to the user.
- **Run no test twice on the same code.** After one function only its own tests (`--symbol <ref>`), the whole task once at
  the end. Several tasks → one command, `hitl-index test --task T1,T2` (a test they share runs once; `perTask` holds
  each result), never a loop over tasks. Nothing edited since a run of this turn → read that result, do not run again.
- Step comments the implementer writes state the current intent only, also on a symbol an amendment changed: no history
  words ("previously", "now returns", "no longer", "changed from … to"; drift `INTENT_HISTORY`); the history lives in
  the spec delta, design.md Changelog, the amend brief, tasks.md and git (`${CLAUDE_PLUGIN_ROOT}/shared/tag-grammar.md` §2).
- **`--lane fast` is the user's decision, never yours.** Use it only when the user typed it in `$ARGUMENTS`; never suggest
  it to get past a gate, never add it on a resume the user did not type.

## Lane override (`--lane fast` on a high-risk task)

The user typed `/hitl:implement <T> --lane fast`: the UserPromptSubmit hook issued an override token bound to `<T>`, and
the PreToolUse hook lets `hitl-index approve <T> --stage skeleton|tests --by human-override` through for this run.
1. Print once, before anything else (reasons from `tasks --json` `riskReasons`, plus `hitl-index risk <T> --json` reasons when symbols exist):
   ```
   ⚠️ HUMAN OVERRIDE — fast lane forced on high-risk PWR-T12 (security, public-api)
   Skeleton and tests are approved without gates (recorded as human-override in the lock).
   Manual functions still come to you. The review will route every function to you (L2).
   ```
2. Run `references/fast-lane.md` with `BY = human-override` (it says where). No other gates for agent symbols.
3. Low-risk task + `--lane fast` → no override needed: say `_Info:_ low risk: normal fast lane` and use `BY = auto`.
4. Hook denies with "override is human-only" (token expired after 3 h, or another slash command ended the run) →
   _Stop:_ `Override token missing. Type /hitl:implement <T> --lane fast again.` Stop. Never fall back to `--by human`.

## Step 1 — Load state and route

Run `hitl-index status <T> --json` and `hitl-index tasks --json` (task risk, symbols, `impl`, blocked-by).
If not initialized (exit 3): per conventions, stop.
`tasks[T].wait` set (T's change holds a note from another change that is not archived yet, or not taken in) →
_Stop:_ `<change> waits for <wait.for[].change> (<notes>)` or `_Take in:_ <wait.amend> first`, then `_Next:_` the status
JSON `.next`. Stop: no implement, no approval (the hook denies the implementer's edits anyway; the order is the user's
call — `/hitl:approve <change> dismiss N-k <reason>` ends a wait).
`tasks[T].tasksHold` set (TASKS_NOT_APPROVED: T's task set is draft, or T is new or edited in an open tasks
brief update) → _Stop:_ `<T> is in a task set the human has not approved yet` and `_Next:_ <tasksHold.apply>`. No
implement, no fast lane, no `--lane fast`, no `--feature` past it: the CLI refuses the skeleton and tests approvals and
the context packs of such a task.
`tasks[T].amendHold` set (an amend brief of T's change is open and touches T) → _Stop:_ `<T> waits for the amend
brief <amendHold.amend> (<amendHold.file>, via <amendHold.via>)` and `_Next:_ <amendHold.apply>` (answer the brief,
then approve it). No implement, no y/N override: building on a contract under discussion is the churn the brief
prevents. Untouched tasks go on (`hitl-index status --json` `.next`).
`tasks[T].status` `dropped` → `_Stop:_ <T> is dropped (<tasks[T].dropped>)`.
Work outside the task that is too big for this change → `_Tip:_ Out of scope for <change>: … → /hitl:go <X> --before
<change>` (`${CLAUDE_PLUGIN_ROOT}/shared/other-changes.md` §1); never build it here.

Route on task status (`tasks[T].status`) and risk:

| status | risk low | risk high |
|---|---|---|
| `todo` (no skeleton) | _Fast_ lane → `references/fast-lane.md` | _Stop:_ `Run /hitl:skeleton <T> first` |
| `skeleton` (not approved) | _Fast_ `hitl-index approve <T> --stage skeleton --by auto`, then as `approved` | _Stop:_ `Run /hitl:approve <T> first` |
| `approved` (tests not locked) | _Fast_ lane from the test step | _Stop:_ `Run /hitl:test <T>, then /hitl:approve <T> tests` |
| `red` / `wip` | go to step 2 | go to step 2 if tests are locked, else _Stop:_ as `approved` |
| `green` | ✅ already green → `_Next:_ /hitl:review <T>` | same |
| `review` / `verified` / `done` | print status and `next` from the CLI; stop | same |

High risk **with** `--lane fast` (Lane override above): use the low-risk column with `BY = human-override`.

Blocked by unfinished tasks → ⚠️ list them, GATE `Continue anyway? (y/N)`, end turn.
`tasks[T].notes` non-empty (an open note or a recheck touches T) → GATE `_Note_ <T> is touched by N-k (<title>): its
approvals are refused until the note is applied (<apply>), or you ack, dismiss or defer it. Implement anyway? (y/N)`,
end turn. `reopened` → print `_Reopen_ <T> reopened by <note>` and its `next` (`/hitl:skeleton <T>` or `/hitl:test <T>`); stop.
When unsure, trust `tasks[T].next` from the CLI over your own reading.

Ticket tracker (optional, fail-open): if `status --json` `tasks[T].linear` is non-null and `tasks[T].linear.onBranch` is false → print
`_Branch:_ git switch -c <tasks[T].linear.branch>` once. Run no git command yourself; `linear` null or missing → print nothing.

## Step 2 — Work list

Task symbols whose status for <T> ∈ {skeleton, red, wip} (`status <T> --json` `.symbols` is per task: a symbol an
earlier, done task built is judged on <T>'s own TODO steps and tests), in **work order**: `status <T> --json` → `tasks[T].workOrder`
(also `hitl-index status <T> --work-order`). Work order = callees before callers over the task's own `@calls` (cycles kept
together), then `@prio`, then the `### Symbols` row. Never reorder it by `@prio` alone: a caller implemented before its
callees only hits their sentinels.
Data symbols (`tasks[T].data`: constants, enums, classes without methods, written complete in the skeleton) are never
in the list either; a task with only data has nothing to implement (`tasks[T].next` says what follows).
`@impl test-author` symbols (`tasks[T].testSupport`) are never in the list and `workOrder` leaves them out. One that
is still a stub → _Stop:_ `Run /hitl:test <T>: it writes the test support`; one in `tasks[T].supportChanged` (changed
since the tests lock) → _Stop:_ `<symbol> changed since the tests lock: /hitl:approve <T> tests re-locks it`.
If `symbol` was given, the list is just that symbol (short ref is fine if unambiguous; otherwise ask via a gate).
**Remove rows** (`### Symbols` action `remove`; `status <T> --json` `tasks[T].removePending`): after every other
symbol of the list is green, you (main thread) delete each listed symbol and its uses that the task's ACs name, re-index
(`hitl-index index <file> --json`), run `hitl-index test --task <T> --json` and `hitl-index drift --task <T> --json`
(a `DELETED_REFERENCED` item → a caller still uses it: stop and show it). Deleting is not writing a body; a remove row of
an `@impl manual` symbol goes to the human like a manual function. The task is not finished while `removePending` lists
one (`REMOVE_STILL_PRESENT` at done).
**Temporary items** (merged or released amendments, `shared/formats/parallel-change.md`): a task with
`**Temp**: <name> (<type>) — <what>` lines adds those items (a dual write, a flag, a shim, an old API version kept) and
keeps them working; a `contract` task with `**Removes**: <name>, …` deletes each named item and every use of it (code,
config key, schema object through a migration file) the same way as a remove row. A task's `deploy: <n>` is the deploy
group it ships in: never fold the work of a later group into this task (a drop of data, an API or an event format
waits for its own deploy).

Print it like this, then start the first item without asking (the `/hitl:implement` call is the go-ahead):
```
PWR-T12 — 3 functions (risk high: security, public-api)
1. [ ] UserService.createUser  — agent  — red   — src/services/userService.ts
2. [ ] UserRepo.findByEmail    — manual — red   — src/repo/userRepo.ts
3. [x] PasswordHasher.hash     — agent  — green
_Assumed:_ starting with 1. UserService.createUser
```

Pacing:
- **High risk:** one symbol per turn, then the gate in step 4.
- **Low risk, `--lane fast` or `--all`:** loop over all **agent** symbols without gates. Manual symbols still stop at their hand-off gate.

## Step 3 — Per symbol

### `@impl manual` → human writes it
Follow `references/manual-handoff.md`. It ends at the GATE
`_Yours:_ implement <ref> in <file>. Reply "done" (I'll run its tests) or "agent" to hand it to me (you flip @impl yourself).`
On the reply (`done`, `agent`, `skip` or a question): `references/manual-handoff.md` §4 (a red run asks again, a green
one syncs the tags and continues with the next symbol).

### `@impl agent` → implementer subagent
1. `hitl-index context <ref> --out .hitl/index/contracts/<T>.impl.md`
   (current source, locked contract state, callers, declared callees with intents, tests, public types, rules).
2. Spawn **one** `hitl:implementer` agent (Agent tool, `subagent_type: hitl:implementer`). Prompt, nothing else:
   ```
   Task: <T> — implement <symbol id> in <file>.
   Context slice: .hitl/index/contracts/<T>.impl.md (read it first).
   Test patterns: ${CLAUDE_PLUGIN_ROOT}/shared/test-patterns.md (§4, §6: one failing test at a time, AC1 first)
   Test command: hitl-index test --symbol <ref> --json
   Max iterations: 3 (runs without progress). Return the JSON from your Output section.
   ```
   Never paste this session's history. Never run two implementers on the same file at once.
3. It returns `{symbol, result: "green"|"unreachable"|"stuck", via?, iterations, testsPassed, contractIssue?, specConflict?, notes}`.
   - `contractIssue` or `specConflict` → _Stop:_ stop the loop and print the **spec change proposal card** (spec links from
     `hitl-index context <ref> --json` / `hitl-index trace <T> --json`; omit the `conflicts with` line when none):
     ```
     _Delta:_ Spec change proposal — PWR-T12 UserService.createUser
     conflicts with: PWR-D1 "<text>" (changes/feat-auth/design.md) · ACC-R3.S1 "<text>"
     problem: <…>   proposal: <…>
     1. _Rec:_ amend spec (I draft the delta, you approve it, then you edit the skeleton + /hitl:approve PWR-T12)
     2. you implement it (flip @impl manual)   3. stop
     ```
     GATE, end turn. Option 1 → `shared/amend-spec.md` §1–§2 (route: wording only → `_Delta:_` preview + `_Impact:_`
     block + `Apply? (Y/n/edit)`, then the approve command; route `brief` → the amend brief: write it and stop the loop;
     the other routes: amend-spec.md §2 "Callers in the middle of a task"). The user only mentions a requirement change here → the note rule (`conventions.md`) instead.
     Never let the agent deviate from the contract, and never re-run it with a "work around it" hint.
   - `unreachable` (its tests enter through a task caller that is still a stub — `via`) → not a failure: print
     `_Skip:_ <ref> written, verified later through <via>` and go on (high risk: still the step-4 gate). The caller's turn
     verifies it; step 5 still needs every symbol green. `via` is not later in the work order → treat as `stuck`.
   - `stuck` → _Stop:_ print the last failing output, iterations used, and the implementer's hypothesis.
     _Tip:_ systematic debugging: reproduce with the single failing test, read the full error, check the TODO step it maps to.
     Offer: `1. I retry with your hint  2. you implement it (flip @impl manual)  3. revisit the skeleton`. GATE, end turn.
     One hinted retry per symbol: stuck again after it → the same _Stop:_ without option 1.
   - `green` → go to step 4 (do not trust it yet).

## Step 4 — Verify (fresh evidence) and report

After each symbol (low risk: after the batch, plus once per symbol in the summary):
1. A **fresh run**: `hitl-index test --symbol <ref> --json` while other agent symbols of the list are still to write;
   `hitl-index test --task <T> --json` after the last one and after a batch (it also shows a regression in an earlier
   symbol). Read `perSymbol` and `runs`. Any `unmatched` → ⚠️ list them.
2. `hitl-index drift --task <T> --json` — surface `warn`/`block` items (e.g. ORPHAN helper without tags, SIG_CHANGED).
   `CALLS_UNDECLARED` (info) is expected when the implementer marked `// REUSE:`; mention it once.
3. `hitl-index status <T> --sync-tags` (tooling rewrites `@status` and the tasks md boxes; you never do).
4. Print:
   ```
   ✅ UserService.createUser green (3/3 tests, fresh)        or   ❌ UserService.createUser red (1/3) — <first failure message>
   Steps: 1 normalize ✅ · 2 reject duplicate ✅ · 3 hash+save ✅   (from the `// n.` step comments)
   _Reuse:_ PasswordHasher.hash (src/security/hasher.ts)              (only if the implementer reported reuse)
   ```
   Show the new body (or its diff) compactly so the human can glance at it.
5. High risk: GATE `<symbol> green. Continue? (Y/n/<symbol>)` (after a `_Skip:_`: `<symbol> written, not tested yet.`). End turn.
   - Y → next symbol in the list. `<symbol>` → that one. n → stop with the `_Next:_` line.

Red after a `green` claim → treat as `stuck` (print both claims and evidence; never paper over it).

## Step 5 — Finish

When every task symbol is green in a fresh `--task` run **in this turn** (step 4's last run counts when nothing was edited after it): `✅ PWR-T12: all functions green (n tests)` and
`_Next:_ /hitl:review <T>`. A high-risk task with a mutation command configured (`hitl.config.json`
`commands.mutation`) needs mutation testing before its review passes (`mutationRequired: "high"`, the default):
`_Next:_ /hitl:test <T> mutate`, then `/hitl:review <T>`.
Otherwise list what is left (`manual pending`, `red`, `stuck`) and the next command. Never say "done" without the run.

## Never

- Write an agent body yourself "to save time", or merge two symbols into one implementer call.
- Edit tests to make them pass, skip tests, or weaken assertions.
- Mark checkboxes or `@status` by hand; invent quality scores or metrics.
- Run `hitl-index approve … --by human` (only `/hitl:approve`, typed by the user, does that), or `--by human-override`
  unless the user typed `--lane fast` for this task or feature.
