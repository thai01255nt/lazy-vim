---
name: sync
description: Reconciles manual edits with the HITL index — reindexes the project, shows the full drift report against approved skeletons (signature/intent changes with affected callers, orphan symbols, deleted-but-referenced symbols, edited locked tests, stale @status tags), flags broken requirement/decision links (trace), walks the user through re-reviewing each change (accept, revert, defer, or accept + amend the change's spec delta / design decision), regenerates CODEBASE-MAP, and offers approval. Run by the user after editing code outside Claude.
argument-hint: "[--files <paths...>] [<task-id>] | context <task-id|ref>"
disable-model-invocation: true
allowed-tools: Read Glob Grep Edit Bash(hitl-index *) Bash(node *hitl-index.mjs *)
---

# /hitl:sync

Follow `${CLAUDE_PLUGIN_ROOT}/shared/conventions.md` + `${CLAUDE_PLUGIN_ROOT}/shared/conventions-spec.md`. Reply in the user's language.

Arguments: `$ARGUMENTS` → `[--files <paths...>] [<task-id>]`, or `context <task-id|ref>`.
- `context <ref>` → run `hitl-index context <ref>` and print its markdown as-is. Done (no gate).

## Iron rules

- The user's code is the source of truth. You only **report**, then act on the user's explicit choice.
- Approval stays human-only: for "accept" you tell the user to type `/hitl:approve …`. You never run `approve --by human`.
- Never edit generated files (index, lock, state, CODEBASE-MAP AUTO block, review reports).
- A revert touches only the signature and docstring of the named symbol, never its body.

## Step 1 — Reindex and diff

1. `hitl-index index [<files>] --json` (no files → incremental over all changed files). Print
   `Reindexed n files: +a added, -r removed, ~m modified`.
2. `hitl-index drift --json [--task <T>] [--files <files>]` (items on locked symbols may carry a `spec` block).
3. `hitl-index trace --json` (all; `trace <T> --json` when a task was given). Keep its `block` items and
   `DEC_SUPERSEDED_REF` warns; ignore the other gaps here.
4. `hitl-index map-md` (regenerates CODEBASE-MAP AUTO block + index.md).
Not initialized (exit 3) → per conventions, stop.

## Step 2 — Drift report (grouped by task)

```
## PWR-T12 Register user with unique email
_Block:_ DELETED_REFERENCED UserRepo.findByEmail — src/repo/userRepo.ts — still called by UserService.createUser
⚠️ SIG_CHANGED UserService.createUser — src/services/userService.ts — callers: AuthController.register
   approved: createUser(email: string, passwordHash: string): User
   current : createUser(email: string, passwordHash: string, role: string): User
   spec: PWR-D1 (Duplicate check before saving) · ACC-R1.S1, ACC-R1.S2 (change feat-user-register)
⚠️ INTENT_CHANGED …   approved: "<intent>"  →  current: "<intent>"
⚠️ RENAMED UserService.createUser → UserService.registerUser (sig changed) — update the tasks md Symbols row + @covers
⚠️ TEST_CHANGED tests/userService.test.ts "rejects a duplicate email in any letter case"
⚠️ ORPHAN UserService.helper — no @task
_Info:_ STATUS_TAG_STALE UserService.createUser — source says green, computed red
_Block:_ DEC_UNKNOWN PWR-D9 — UserService.createUser @dec PWR-D9 not in changes/feat-user-register/design.md   (trace)
_Block:_ SCN_UNKNOWN ACC-R1.S4 — PWR-T12.AC3 refs a scenario not in the change's spec view               (trace)
⚠️ DEC_SUPERSEDED_REF PWR-D1 — superseded by PWR-D4                                                  (trace)
## refactor-lua-const-mirror (archived)
⚠️ ARCHIVED_BODY_CHANGED beginGranting — done in RLCM-T1; test runs stale (run hitl-index test)
⚠️ INTENT_CHANGED beginGranting — approved: "<intent>"  →  current: "<intent>"
⚠️ TEST_CHANGED tests/test_wallet.py "grant starts only from a pending wallet"
## (no task)
⚠️ ORPHAN src/util/email.ts#normalize
```
- Order: `_Block:_` block, ⚠️ warn, `_Info:_` info. Collapse info rows into one count line per task unless there are ≤5.
- For SIG_CHANGED / INTENT_CHANGED show `approved → current` from the drift item's `approved`/`current` fields.
- For DELETED_LOCKED with a MOVED info item, say where it moved.
- Items with `spec` → one extra line `   spec: PWR-D1 (<decision text, ≤60 chars>) · <scenario/requirement ids> (change <id>)`.
- Trace items go under their `task` group (no task → `## (no task)`), marked `(trace)`.
- Items with `task: null` and a `change` (an archived change's symbol or locked test: ARCHIVED_BODY_CHANGED, SIG_CHANGED,
  INTENT_CHANGED, TODO_FLOW_CHANGED, TEST_CHANGED, TEST_DELETED, TEST_SKIPPED) go under `## <change> (archived)`. An
  archived change is frozen history: its tasks stay done, and each item carries a `fix` (claim / accept) for Step 3.

No drift warn/block items and no trace block items → `✅ in sync` plus `hitl-index status --brief` output, then run `hitl-index status --sync-tags`
(fixes stale `@status` tags) and stop.

## Step 3 — GATE

```
For each changed contract: 1. accept (re-approve)  2. revert (I restore the approved signature/doc)  3. defer
                            4. accept + amend spec (only items with spec: <symbols>)
Orphans: tag with task? (task id / ignore). Locked tests changed: accept (re-lock) / revert by hand / defer.
Trace `_Block:_` items: I fix the reference (spec id / <KEY>-D<n> / @dec / @ac / @covers) unless you say otherwise.
Archived (<change>): claim <T> (into an open task) / accept / revert / defer — accept is not offered for SIG_CHANGED.
Reply e.g. "1 all", "2 UserService.createUser", "4 UserService.createUser", "orphans PWR-T12".
```
`_Rec:_` per item in one line (e.g. revert when callers would break and no caller was updated; accept when the user
clearly intended the change and callers were updated too; accept + amend spec when the change contradicts a linked
decision or requirement; for an archived item: claim when an open task is changing that symbol on purpose, accept when the
edit is a small follow-up the archived contract still describes and its tests pass fresh). End turn.

## Step 4 — Apply the reply

| choice | action |
|---|---|
| accept (contract) | Print the exact command for the user to type: `/hitl:approve <T> skeleton <symbols…>`. Mention affected callers that may need updating first. |
| accept (locked test, SUPPORT_CHANGED) | Print `/hitl:approve <T> tests` for the user to type. A changed test-support body (`@impl test-author`) is re-locked with the tests. |
| accept (RENAMED) | Update the tasks md `### Symbols` row and any `@covers`/`@calls` naming the old ref first, then print `/hitl:approve <T> skeleton <new>` for the user to type: approve moves the lock entry to the new id. |
| accept (DELETED_LOCKED / TEST_DELETED) | Same commands: `/hitl:approve <T> skeleton [<symbols…>]` / `/hitl:approve <T> tests`. Approve prunes the task's locked items that no longer exist in the index (refused while a deleted symbol is still referenced — see DELETED_REFERENCED). |
| revert | For each symbol: show a compact diff `current → approved` of the signature/docstring (from the lock's `signature`/`intent`), then Edit only those lines back (no second gate). Keep the body and the `@task/@impl/@status/@prio` tags. Then `hitl-index index <file> --json` and confirm the item disappeared from `hitl-index drift --files <file> --json`. If the body no longer fits the old signature, say so (it will show as red tests). |
| accept + amend spec | Follow `${CLAUDE_PLUGIN_ROOT}/shared/amend-spec.md` §1–§2 with the item's `spec` block. Route `chat · gate` (wording only): show the `_Delta:_` preview and the `_Impact:_` block, GATE `Apply? (Y/n/edit)`, END THE TURN; on Y apply it, then print `/hitl:approve <T> skeleton <symbols…>` for the user to type. Route `brief`: write the amend brief (amend-spec.md §4.1) and print `_Next:_ answer <file>, then /hitl:plan <id> amend`. Routes `chat · tasks-update` and `chat · mini-change`: amend-spec.md §2 "Callers in the middle of a task". |
| defer | Leave it; it stays in drift and in `/hitl:flow`. |
| orphan → task id | Add `@task <T> @impl <agent|manual> @status skeleton` to the symbol's docstring (create a minimal docstring if none; ask nothing — default `@impl manual` because the human wrote it; untagged code in a test file is never an orphan). Reindex. Tell the user it joins the task at the next `/hitl:approve <T> skeleton <symbol>`. |
| orphan → ignore | Nothing (orphans are warnings only). |
| trace `_Block:_` (DEC_UNKNOWN, REQ_UNKNOWN, SCN_UNKNOWN, RULE_UNKNOWN, REQ_INACTIVE, SPEC_STALE, AC_UNKNOWN, …) | Fix the dangling reference: Edit the `@dec`/`@ac`/`@covers` tag line or the tasks md AC ref group `(ACC-R3.S1)`/Why text to an id in the change's spec view (never status or boxes; never `.hitl/specs/**` — a missing behaviour goes through accept + amend spec). `@dec` is not hashed. Reindex, re-run `hitl-index trace --json`; if drift now shows TEST_CHANGED/INTENT_CHANGED for it, print the matching `/hitl:approve` command. |
| claim (archived item) → open task `<T>` | Add a `modify` row for the symbol to `<T>`'s `### Symbols` and `@task <T>` to its docstring (a test: tag it `@ac <T>.ACn` or `@task <T>`). Reindex, then print the command for the user to type: `/hitl:approve <T> skeleton <symbol>` (a test: `/hitl:approve <T> tests`). The lock entry moves to `<T>` (history keeps the archived task, which stays done). |
| accept (archived item) | Needs fresh passing tests: if the item says stale/failing, run `hitl-index test` first. Preview with `hitl-index approve --change <change> --stage accept [--symbols a,b] --by human --dry-run`, then print the command for the user to type: `/hitl:approve <change> accept [<symbols…>]`. It records the current intent/TODO/body (tests: their hashes) as accepted on the archived change; task records stay. Signature changes are refused there: claim them. |
| revert (archived item) | As revert above; for a body edit, the user restores the body by hand (you never touch bodies). |
| DELETED_REFERENCED | Not auto-fixable. Show the referencing symbols; the user restores the symbol or updates the callers/@calls/@covers. |

Finally: `hitl-index status --sync-tags`, re-run `hitl-index drift --json [--task <T>]` and print the remaining counts
(`_Block_ b · ⚠️ w · _Info_ i`) plus `_Next:_` (the approve command the user must type, or `hitl-index status --json` `.next.command`).
