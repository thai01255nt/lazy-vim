# Fix loop: receiving review findings

> Adapted from obra/superpowers (MIT) — `skills/receiving-code-review`, Copyright (c) 2025 Jesse Vincent — see NOTICE.md.
> Changes: findings come from HITL lens reviewers + verifier; fix ownership follows `@impl`; fixes are test-first via the
> test-author/implementer subagents; decisions are recorded with `hitl-index review-decide`.

## 1. The response pattern (per finding)

```
1. READ      the whole finding: evidence, file:line, suggested fix
2. RESTATE   the technical requirement in one line (to yourself / the user)
3. VERIFY    against the code: open file:line, the contract (intent, TODO steps, ACs), the tests
4. EVALUATE  is it real, in scope, caused by this task, right for THIS codebase?
5. RESPOND   technical acknowledgment, or reasoned pushback with evidence
6. FIX       one finding at a time, test each (fresh run)
```

No performative agreement ("You're absolutely right!", "Great catch!", thanks). State the fix or the pushback.
If any finding in a batch is unclear → GATE with the unclear findings **before** fixing any of them (items may be
related).

## 2. Push back when

- the suggestion breaks behaviour required by an AC or by a caller's expectations
- the reviewer lacked context (e.g. the behaviour is in the plan's Out of scope, or a decision `<KEY>-D<n>` chose it —
  unless the finding shows that decision is wrong: then propose `amend F-n`)
- it adds unused "proper" features (YAGNI: grep for real usage first)
- it is wrong for this stack/version
Push back = tell the user, propose `reject F-n` with a one-line reason; the human decides. Never silently skip a finding.
If you pushed back and were wrong, say so in one line and fix it.

## 3. Ownership routing

| finding | owner | action |
|---|---|---|
| `@impl agent` symbol, reproducible behaviour (wrong result, missing error path, leak, race) | agent, **test first** | see §4 |
| `@impl agent` symbol, not reproducible by a test (naming, structure, perf without a measurable trigger) | agent | implementer fixes; existing tests must stay green |
| category `structure` (refactor suggestion) | agent (manual symbol: human card) | refactor pass, §6 |
| `@impl manual` symbol | human | print a `_Yours:_` card: file:line, evidence, suggested fix, test to run. Never edit it. |
| `@impl test-author` symbol (test support: a fixture, fake or builder that lets wrong code pass, or is wrong itself) | test-author, human re-lock | the test-author rewrites it from the contract pack plus the finding (`/hitl:test <T>` prompt with the finding), a fresh run shows which tests now fail, the human re-locks with `/hitl:approve <T> tests`; then the code fix (if any) goes the agent or manual way. The implementer never edits it. |
| category `intent`, `todo-flow` (contract wrong), `scope` needing a new public symbol, or any change to a locked signature/docstring | human | explain what would change in the skeleton; the human edits it and runs `/hitl:approve <T>` — or `amend F-n` (accept + amend spec, `shared/amend-spec.md`) when the plan's decision/requirement is what is wrong |
| test weakened / edited locked test | human | the human approves the new test (`/hitl:approve <T> tests`) or reverts it |

## 4. Test-first fix (agent-owned)

1. `hitl-index context <T> --contract --out .hitl/index/contracts/<T>.md`.
2. Spawn `hitl:test-author`: contract pack path, test file paths, the test-patterns paths (as in `/hitl:test` fill), the finding (title, evidence, trigger — not the code),
   `Write one failing test that reproduces F-n (tag @ac with the closest AC, @kind per behaviour, @origin test-author,
   @catches = the finding; prefer a new case in the AC's existing table test)`.
3. `hitl-index test --task <T> --json` → the new test must **fail** on the current body for the reason in the finding.
   It passes → the finding is not reproduced: report it (likely false positive → propose `reject`), stop for this finding.
4. `hitl-index context <ref> --out .hitl/index/contracts/<T>.impl.md`; spawn `hitl:implementer` with the slice,
   the ref, the test command and `Fix F-n: <title>. The new test <id> must pass; all other tests stay green.`
5. Fresh `hitl-index test --task <T> --json`. Green → `hitl-index status <T> --sync-tags`; print
   `✅ F-n fixed — <test id> red → green, task tests n/n`.
6. The new test is not locked yet. Risk high → tell the user to lock it with `/hitl:approve <T> tests` (gate at the end of the batch).
   Risk low → `hitl-index approve <T> --stage tests --by auto` (re-locks accept green tests with a fresh run; no `--force`).

## 5. Order and limits

- Clarify unclear findings first. Then: critical/blocking (security, wrong results) → simple → complex.
- One finding per implementer call. Fresh test run after each.
- Max `review.maxFixRounds` (config, default 2) rounds per finding. Still failing → _Stop:_ escalate to the human with the evidence
  (failing output, what was tried). Do not keep looping.
- After the batch: run `/hitl:review <T> recheck` logic (incremental L0 + L1 on changed symbols), then the report.

## 6. Refactor pass (category `structure`)

A suggestion, never required: `defer F-n` is fine. On `fix F-n`:
1. Fresh `hitl-index test --task <T> --json`: all green first. Red → it is not a refactor; stop.
2. Inside this task's symbols only: spawn `hitl:implementer` with the slice and
   `Refactor F-n: <title>. Same behaviour; do not edit any test; all tests stay green.` One finding per call.
   Locked signatures and docstrings stay; a rename of a locked symbol goes to the human (§3).
   A private-helper test (tests lens) → test-author moves it to the seam; the human re-locks it (`/hitl:approve <T> tests`).
   A test-economy finding (redundant, overlapping tracer, no defect named) → the human picks; test-author merges or
   deletes only those tests; the human re-locks (`/hitl:approve <T> tests` prunes deleted tests from the lock; an
   archived change: `/hitl:approve <change> accept`). Never deleted without that approval.
3. Fresh run: all green and no `TEST_CHANGED` in L0 drift → `✅ F-n refactored, task tests n/n`. Otherwise: spawn
   `hitl:implementer` once more with `Undo your refactor of F-n: restore every changed line exactly; all tests stay
   green.`, re-run; still not clean → _Stop:_ show `git diff -- <files>` and stop for the human.
4. Beyond the task (other tasks' code, a shared module, a wide rename) → do not edit; `defer F-n` and propose
   `/hitl:plan refactor-<slug>` (no behaviour change).
