---
name: approve
description: Human approval gate that locks a task's reviewed skeleton (signatures, intents, TODO flow, test stubs), its red tests, or its final verified result into skeleton.lock.json and advances its status; "<change-id> intent" re-locks the tidied intents of a done change; "<change-id> accept" accepts later drift on an archived change; "<change-id> reopen" unlocks what an amendment changed and moves taken-over tests to their new task; "dismiss|defer N-k" and "--ack N-k" decide a blocking note (dismissing a note from another change ends its wait). Only the human runs this.
argument-hint: "<task-id> [skeleton|tests|done] [symbols...] [--ack N-k] | <change-id> intent|accept [symbols...] | <change-id> reopen [N-k] | <change-id> dismiss N-k <reason> | <change-id> defer N-k <change>"
disable-model-invocation: true
allowed-tools: Read Skill Bash(hitl-index *) Bash(node *hitl-index.mjs *)
---

# /hitl:approve — human approval

Follow `${CLAUDE_PLUGIN_ROOT}/shared/conventions.md`.

The user typing `/hitl:approve` IS the approval. There is no extra question. The UserPromptSubmit hook has issued a
one-time approve token for this turn; the PreToolUse hook lets exactly one `--by human` approve through. The token is
bound to what the user typed: a `<KEY>-T<n>` token never approves a change, a `<change-id> intent|accept|reopen|dismiss|defer`
token never approves a task, and one change stage never runs another. `--ack`, `reopen`, `dismiss` and `defer` are bound
to the note ids (and defer target) the user typed.

Arguments: `$ARGUMENTS`

## 1. Build the command
Parse the arguments (whitespace or comma separated). The first token decides the form:
- first token not `<KEY>-T<n>` and second token `intent` → **change form** (intent re-approval of a done change, e.g. after
  `/hitl:tidy <id> --concise`): change id = first token; remaining tokens → `--symbols a,b`.
  `CMD = hitl-index approve --change <id> --stage intent [--symbols a,b] --by human` (exactly this shape; never `--force`,
  never `--by auto` or `human-override`: the hook refuses them). Go to step 2, skip step 3 and step 5.
- first token not `<KEY>-T<n>` and second token `accept` → **change form, accept** (later drift on an archived change, from
  `/hitl:sync`): change id = first token; remaining tokens → `--symbols a,b` (symbols or locked test titles).
  `CMD = hitl-index approve --change <id> --stage accept [--symbols a,b] --by human` (same shape rules as intent: never
  `--force`, never `--by auto` or `human-override`). Go to step 2, skip step 3 and step 5.
- first token not `<KEY>-T<n>` and second token `reopen` → **change form, reopen** (the human confirms what an amendment
  reopens — the recheck note's list, and the tests a new task takes over): optional third token `N-k` → `--note N-k`.
  `CMD = hitl-index approve --change <id> --stage reopen [--note N-k] --by human`. Go to step 2, skip step 3; step 5
  pushes each reopened task.
- first token not `<KEY>-T<n>` and second token `dismiss` → **note decision**: third token `N-k` (required), the rest is the
  reason (required; drop `` ` ``, `$`, `;`, `&`, `|`, `<`, `>` and quotes from it).
  `CMD = hitl-index approve --change <id> --stage dismiss --note N-k --reason "<reason>" --by human`. Step 2 only.
- first token not `<KEY>-T<n>` and second token `defer` → **note decision**: third token `N-k`, fourth token the target change
  id (both required). `CMD = hitl-index approve --change <id> --stage defer --note N-k --to <target> --by human`. Step 2 only.
- first token `<KEY>-T<n>` → task form:
  - next token ∈ {skeleton, tests, done} → `--stage <it>` (omitted → the CLI picks the first stage not yet done);
  - `--ack` and the token after it (`N-k` or `N-k,N-m`) → `--ack <ids>` (releases those notes for this task: all its
    stages; the note stays open for other tasks and archive). Never add `--ack` yourself;
  - other tokens starting with `--` (e.g. `--force`) → passed through as flags;
  - remaining tokens → `--symbols a,b` (short refs).
  `CMD = hitl-index approve <T> [--stage S] [--symbols a,b] --by human`
- any other first token (none, or a token that matches no form above and is not `<KEY>-T<n>`) → `❌ Usage: /hitl:approve <task-id> [skeleton|tests|done] [symbols...] [--ack N-k] | <change-id> intent|accept|reopen|dismiss|defer …`, stop.

## 2. Lock (one call)
Run `CMD --json` once, as a plain single command (no `;`, `&&`, pipes, `2>&1` or `echo $?`: the hook refuses chained
approve commands). No separate `--dry-run` preview is needed: the real call returns the same `changes`, and the
CLI checks preconditions before writing and writes nothing when they fail. (`--dry-run` does not consume the token.)
- Exit 1 (preconditions failed) → print `_Stop:_ Cannot approve <T> <stage>:` + each reason + the CLI's suggested command
  (e.g. `/hitl:skeleton PWR-T12`, `/hitl:test PWR-T12`, `/hitl:review PWR-T12`). Stop. Change form: the CLI refuses unless every
  owning task is done and only intents moved (signature, TODO steps and the done or accepted body unchanged); print the
  reasons. Accept: the CLI refuses unless the change is archived, no open task owns, tags or lists the symbol, the
  signature is unchanged and the covering tests ran fresh and passed (else `hitl-index test`); print the reasons.
- Exit 3 → not initialized, per conventions. Stop.
- Denied by the hook with "Approval is human-only" → the token is missing (expired after 10 min, or already used).
  Print `_Stop:_ Approval token missing or used. Type /hitl:approve <args> again.` Stop. Never retry or work around it.
- Never add `--force` unless the user typed `--force` in the arguments.
- Refused with `_Note N-k_ (…) touches <T> via …` → print each reason and the three ways out from it: apply the note
  (`/hitl:plan <id> amend N-k`: a chat gate when wording only, else an amend brief), `/hitl:approve <T> <stage> --ack
  N-k`, or `/hitl:approve <id> dismiss|defer N-k …`. Stop.
- Refused with `REMOVE_STILL_PRESENT` (done stage) → the task's remove rows still exist in the code: `/hitl:implement <T>`. Stop.
- A preview without locking is available to the user as `hitl-index approve <T> --dry-run` in their own shell.

## 3. Sync tags
On success: `hitl-index status <T> --sync-tags`.

## 4. Report
```
✅ Approved <T> — stage: <stage> (by human)
Locked: <n> symbols (<new> new, <changed> re-approved) · <m> tests (<stage: stub|locked>)
<re-approved items: Symbol — sig ⚠️→✅ / intent ⚠️→✅>
Removed from lock: <ids>
Renamed in lock: <old → new>
Linked <symbol>: PWR-D1, ACC-R1.S1 — if the decision changed, amend the spec (/hitl:sync offers it)
```
The `Removed from lock` line: only when the JSON `changes.symbols.removed` / `changes.tests.removed` is non-empty (locked items of the task deleted or renamed in code).
The `Renamed in lock` line: one entry per JSON `changes.symbols.renamed` item (`from → to`); empty → no line.
The `Linked` line: one per entry of the JSON `specLinks` (skeleton re-approvals only); no `specLinks` → no line.
Tests stage: from the JSON `red` (`ac · test · kind · result`, result `assertion-failed` | `reached-stub` |
`passes (data)`: a test of data written in the skeleton),
`Guards existing behaviour:` for `passes (regression)` rows, and `Tests: <budget.tests> active · budget
<budget.limit> (<budget.newRows> new rows + 2)` with the extras and their defects (⚠️ over budget: a warning, never a
refusal). Deleted tests appear in `Removed from lock` (the approve path for a prune the human chose).
Done stage: each JSON `manual` item as `- <ac>: <check>` (a `manual!` one adds ` (⚠️ override: <override>)`) under
`Manual checks (confirm each):` — ask nothing more; the human typed the approval.
Change form:
```
✅ Re-approved intents of <change-id> (by human): <n> symbol(s)
<Symbol — intent ⚠️→✅, one per JSON changes.symbols.changed>
```
Accept form:
```
✅ Accepted drift on <change-id> (by human): <n> symbol(s), <m> test(s)
<Symbol — intent/todo/body ⚠️→✅, one per JSON changes.symbols.changed; test — re-recorded / dropped (deleted)>
```
Reopen form (JSON `reopened`, `nothing`, `empty`):
```
✅ N-4 reopened (confirmed by human):
_Reopen_ PWR-T12 tests: 2 test(s) (PWR-T12.AC2) — rewrite them to the new AC
_Reopen_ PWR-T14 skeleton: 1 symbol (ResetService.request) + 1 test
_Reopen_ PWR-T15 takes over 1 test(s) from PWR-T12 (issues a link valid for one hour): rewrite them to its AC
```
A `takeover` item (an amend set's `rewrite:` row) moves a locked test of a done task (or of an archived change)
to the new task; the done task keeps its done record.
`empty: true` → exactly `✅ N-4 closed: wording only, nothing to unlock (confirmed by human)` (it confirms no impact; it
reopens nothing). _Next:_ the JSON `next` (`/hitl:skeleton
<T>`, `/hitl:test <T>`, or `/hitl:flow <T>` for a take-over).
Dismiss / defer: `✅ N-3 (<title>) dismissed: <reason>` · `✅ N-3 (<title>) deferred → <target> N-k (open there)`, plus a
`⚠️` line for refs dropped because the target change does not have them. _Next:_ `hitl-index status --json` `.next.command`.
Dismissing a note from another change (`source: <other>`) also ends the wait it caused; the human may do it at
any time (the order is the user's call).
Refused with a `_Waits:_ … waits for <other>` or `_From <other>:_ N-k` reason (a task approval of a change that waits for
another change): print it as is. `--ack` and `--force` do not release it; the ways out are in the reason
(archive `<other>` first, take the note in, or the human dismisses it). Stop.
Task approvals print `_Note_ acked for <T>: N-k` (JSON `acked`) and one `⚠️` line per JSON `warnings` item.
`_Next:_` (change form): commit, then `/hitl:tidy <change-id>` (removes the tags of the done tasks; the user runs it).
`_Next:_` (accept): `hitl-index status --json` `.next.command`.
_Next:_
- skeleton → `/hitl:test <T>`
- tests → `/hitl:implement <T>`; a task with only data (constants, enums, dataclasses) has nothing to implement: the
  JSON `next` (`/hitl:review <T>` when its tests pass)
- done → the next frontier task from `hitl-index status --json` (`.next`), e.g. `/hitl:skeleton PWR-T13`

## 5. Ticket tracker (optional, fail-open; Linear, Jira or GitHub)
`hitl-index tickets status --json`. If `enabled && configured && autoPush.onApprove` → invoke the Skill `hitl:tickets`
with `push <T> --auto` (reopen: once per task in the JSON `reopened`, so its ticket goes back to started). Its output is informational; any error or missing command → skip silently. It never changes
this skill's result.

Do not edit any file in this skill. Do not run anything else except the optional tickets push above.
`--by human-override` is not this skill: it belongs to `/hitl:implement <T> --lane fast` (separate token). An override
task's `done` still comes here, after its review.
