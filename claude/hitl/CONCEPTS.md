# hitl concepts and glossary

The words that hitl's skills, briefs and `hitl-index` output use, and what each one means. This is the vocabulary of
the plugin itself, not a project glossary: the terms of your own product live in `.hitl/specs/GLOSSARY.md`.

Examples use the change `feat-csv-export` with the change key `CSV`. Terms are in workflow order within each group.
Step-by-step use: [GUIDE.md](GUIDE.md). Every detail and code: [CHANGELOG.md](CHANGELOG.md).

## 1. Workflow objects

| term | meaning |
|---|---|
| change | One unit of work (a feature, fix or refactor) with its own folder `.hitl/changes/<change-id>/`. It holds the proposal, spec deltas, design, tasks, notes and briefs until it is archived. |
| change id | The change's name, `<type>-<slug>`, e.g. `feat-csv-export`; the type is one of `feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `chore`. Unique forever. |
| change key | 2–5 capital letters, e.g. `CSV`, unique forever. Every id the change creates starts with it. You may rename the id and key until the change has its first task. |
| capability | A business area, e.g. `orders`; the folder name of a spec under `.hitl/specs/<capability>/`. It is not part of any id. |
| proposal | `proposal.md`: why the change exists, what changes, the capabilities it touches, success criteria and the coverage table. Business words only. |
| spec delta | `specs/<capability>/spec.md` inside a change: the requirements it adds, modifies or removes (`## ADDED`, `## MODIFIED`, `## REMOVED Requirements`). |
| living spec | `.hitl/specs/<capability>/spec.md`: the current behaviour of the system. Only the CLI writes it, when a change is archived. |
| requirement | `CSV-R1`: one `SHALL`/`SHOULD`/`MAY` sentence about observable behaviour. |
| scenario | `CSV-R1.S2`: one GIVEN/WHEN/THEN example of a requirement. |
| rule · flow | `CSV-BR1` is a business rule (text, optional decision table or lifecycle); `CSV-UC1` is a use-case flow. |
| design | `design.md`: the HOW for developers: decisions, module-level components, data model, contracts, test strategy, risks. Never function signatures. |
| decision | `CSV-D1`: one design decision with its alternatives. It is never edited in place: a new decision supersedes it (`superseded by CSV-D4`). |
| task | `CSV-T1`: one vertical slice in `tasks.md` with priority (P0–P3), risk, ACs, target symbols (`### Symbols`), test plan and `blocked-by` dependencies. |
| AC (acceptance criterion) | `CSV-T1.AC2`: one Given/When/Then line of a task, linked to a spec scenario. |
| quick task | A small task with no change, in `.hitl/tasks/quick-<slug>.md`; each quick file has its own key, e.g. `QFLT-T1`. Created by `/hitl:tasks quick`. |
| amendment | `CSV-A1`: one approved change of an approved spec or design, made through an amend brief. |
| note | `N-1`: a recorded change request on an active change, waiting to be applied (§6). Numbered per change. |
| finding | `F-1`: one problem a review reported for a task. Numbered per review. |
| steering docs | `.hitl/docs/` (BUSINESS-CONTEXT, ARCHITECTURE, PATTERNS-CONVENTIONS, CODEBASE-MAP), written by `/hitl:overview`; plan and design read them. |
| archive | `/hitl:archive` merges the spec deltas into the living specs and moves the change to `.hitl/archive/<date>-<change-id>/`. An archived change is frozen history: its tasks stay done. |
| gate | A point where Claude prints a summary and numbered options, then ends its turn and waits for you. `y` / `ok` takes the recommended option. |
| status | The computed state of a symbol or task: `skeleton → red → wip → green → verified → done` (a task can also be `reopened` or `dropped`). Tooling computes it; never edit it by hand. |

## 2. Brief files and answer marks

| term | meaning |
|---|---|
| brief file | A Markdown file where Claude asks its questions and you answer in your editor: `plan-brief.md`, `design-brief.md`, `tasks-brief.md`, `amend-<KEY>-A<n>-brief.md`. Save, then run the command on its `next:` line. |
| round | One set of questions in a brief (`## Round 2`). Each run records the answers and appends the next round. |
| Description | The brief's first section: your original description, read once at the first run. |
| `_Id:_` line | Plan round 1: the change id and key Claude chose. Write a new one in Notes to rename. |
| Coverage line | From plan round 2, the round heading shows nine coverage categories (Scope, Actors, Data, Rules, Edge, NFR, …) as ✅ clear, ⚠️ partial, ❌ missing or — not applicable. Claude asks about ❌ and ⚠️ first. |
| `_Hot_` | A hotspot: high impact and high uncertainty, asked first. |
| `_Assumed:_` | A default Claude took without asking. Correct it in Notes if it is wrong. |
| `_Rec:_` | The recommended answer to a question; `Y` takes it. |
| question tag | The letter after a question number: `[R]` behaviour, `[S]` scope (which capability), `[A]` an optional artifact, `[D]` design, `[T]` a term, `[X]` out-of-scope work, `[K]` a half-done task. |
| `[T]` term question | Plan asks it when a word you used conflicts with the project glossary or is vague; the answer becomes a glossary term with its `_Avoid_` synonyms. At most 2 per round. |
| `>` line | Where you write your answer, under each question. Several lines are allowed; each starts with `>`. |
| `Y` | Under a question: accept its `_Rec:_`. |
| accept-all line | `Accept all recommendations of this round: >`. `Y` there accepts the `_Rec:_` of every question you left empty in that round. |
| needs its own Y | A question marked `(needs its own Y)` acts outside the brief (a rename, a note into another change, a spec change from design, a task set approval, a test override). The accept-all `Y` skips it; only a `Y` directly under it counts. |
| `n` | `n` + text is your answer; `n` + "later" postpones the question; a bare `n` makes Claude ask what you want instead. |
| `?` | Also `don't know` / `không biết`: keep the question open; Claude recommends an answer in the next round. |
| `deep <ID>` | Plan only: open a menu of techniques (example mapping, five whys, edge cases, pre-mortem, decision table, stakeholder views) for one requirement or topic. |
| `done` | Stop asking: open questions are listed and the brief goes to `## Close`. |
| `_Disc:_` | Claude's reply, in the brief, to a question or doubt you wrote instead of an answer. The question comes back in the next round. |
| `→ recorded:` | Claude's mark under an answer it wrote into the spec or design. |
| Notes block | The last block of each round: anything the questions missed, or a change to an earlier answer (`Q5: …`). After the first run, new information goes here, not into Description. |
| Close | The last section of a brief: a summary and the approval question, e.g. `Approve the spec? (Y/n)`. |
| `[NEEDS CLARIFICATION: …]` | An open point inside a spec. A plan closes only when no `SHALL` requirement has one, unless you answer `force` (recorded as `_Forced:_`). |
| reader review | After each plan or design round, a fresh subagent reads only the written text and lists the phrases a reader could not resolve; Claude fixes only those phrases. Turn off with `"readerReview": false`. |

## 3. Code tags

Tags live in the docstring of a symbol (JSDoc in TS/JS, the docstring in Python). A tag line holds only reserved
tags; any other `@word` makes the whole line prose.

| term | meaning |
|---|---|
| skeleton | The code `/hitl:skeleton` writes for a task: signatures, intent docstrings, tags, `TODO(impl)` steps, a sentinel and test stubs. No business logic. |
| intent docstring | The prose of a docstring: what the symbol guarantees, its rules, params, returns and errors. One current contract: no ids and no history words in it. |
| `TODO(impl)` steps | Numbered lines `TODO(impl): 1. …` in a body: the flow the implementer follows and the reviewer checks. `TODO(impl CSV-T3): …` belongs to one task only. |
| sentinel | The failing line at the end of a stub body, e.g. `throw new Error("TODO(impl): …")` or `raise NotImplementedError("TODO(impl): …")`. While it is there, the symbol's status is `skeleton`. |
| `@task` | The task(s) that own the symbol, oldest first: `@task CSV-T1, CSV-T3`. |
| `@impl` | Who writes the body: `agent` (the implementer subagent), `manual` (you) or `test-author` (test support). Only you change it. |
| `@status` | The computed status, written by tooling only. A hand-written value that differs is `STATUS_FORGED`. |
| `@prio` | Tie-break of the implement order inside a task (1 = first). |
| `@calls` | Declared collaborators. Drift reports calls that differ; the implement order puts callees first. |
| `@concurrency` | `none`, `shared-state`, `async`, `locks` or `io`; anything but `none` adds a concurrency test stub. |
| `@dec` | The design decisions (`CSV-D1`) the symbol embodies. Not part of the locked contract. |
| `@notest` | Your order that this function needs no test of its own, with an optional reason. Claude adds it only when you ask; it is part of the locked contract. |
| `@risk` | A rare per-symbol override of the task risk. |
| `@covers` | On a test: the symbol(s) it exercises. |
| `@ac` | On a test: the AC ids it proves, e.g. `@ac CSV-T1.AC2`. The only place a test carries planning ids; test names describe behaviour. |
| `@kind` | On a test: `example`, `property`, `concurrency`, `golden`, `metamorphic` or `regression` (a regression test guards unchanged behaviour and may pass at the first lock). |
| `@catches` | On a test: the production defect that would make it fail. |
| `@origin` | On a test: who wrote it: `skeleton`, `test-author`, `human` or `agent-posthoc`. |
| data symbol | A module constant, an enum, or a class or type without methods. The skeleton writes it complete (no steps, no sentinel), and the skeleton lock locks its value. |
| test support | A fixture, fake, test data builder or helper that only tests use, tagged `@impl test-author`. The test-author writes it with the tests and the tests lock locks it; the implementer never edits it. |
| `hitl: history-ok` | A prose marker that silences `INTENT_HISTORY` when backward compatibility is the current contract. |
| work order | The order in which `/hitl:implement` takes a task's functions: callees first over `@calls`, then `@prio`. |
| contract pack | What the test-author receives: signatures, intents, `TODO(impl)` steps and ACs, never implementation bodies. |

## 4. Locks and drift

| term | meaning |
|---|---|
| lock | `.hitl/index/skeleton.lock.json`: what you approved, per symbol and test (signature, intent hash, body hashes). Only `hitl-index approve` writes it. |
| skeleton lock | `/hitl:approve <T>` (stage `skeleton`): locks the task's signatures, intents and `TODO(impl)` steps. |
| tests lock | `/hitl:approve <T> tests`: locks the task's tests and test support. Each new test must fail on the current code for the right reason (RED); a `regression` test may pass. |
| done record | `/hitl:approve <T> done` (or auto done for a low-risk PASS): records the final bodies. A done task is never reopened; a new task takes over its code. |
| tidy | `/hitl:tidy` tidies docstrings of a change, named symbols, marked symbols or (`--all`) the project, change by change. Modes: `--args` adds the argument block, `--non-args` removes it, `--concise` rewrites the prose to logic only, `--clean-tags` removes the hitl tags of done tasks (the default when you name no mode). |
| tidy marker | A comment `hitl: tidy [modes] [: instruction]` above a function or class: `/hitl:tidy --marked` tidies it and deletes the marker (`shared/tag-grammar.md` §2). |
| intent re-approval | After `/hitl:tidy <change-id>` with `--args`, `--non-args` or `--concise` changes the intents of a done change, `/hitl:approve <change-id> intent` locks the new wording. |
| drift | A difference between the code and the lock, found by `hitl-index drift` and the hooks. Each item has a level: `info`, `warn` or `block`. |
| drift notice | `⚠️ HITL: N symbols drifted from approved skeleton … — suggest the user run /hitl:sync`: the hooks' one-line hint after you edit code outside Claude. |
| `SIG_CHANGED` | A locked signature changed (warn, with the affected callers). |
| `INTENT_CHANGED` | A locked intent changed, including adding or removing `@notest` (warn, with the affected callers). |
| `TODO_FLOW_CHANGED` | The locked `TODO(impl)` steps changed (warn). |
| `DELETED_REFERENCED` | A removed symbol is still referenced (block). |
| `ORPHAN` | A function or class without `@task` or a lock entry, in a file that holds task code (warn). |
| `TEST_CHANGED` · `TEST_DELETED` · `TEST_SKIPPED` | A locked test was edited, deleted or skipped. |
| `STATUS_FORGED` | A source `@status` differs from the computed status (block in the pre-commit check). |
| `SUPPORT_CHANGED` | Locked test support changed since the tests lock; the task's status lists it as `supportChanged` until you re-lock with `/hitl:approve <T> tests`. |
| `DATA_CHANGED` | A locked data symbol changed after the skeleton approval. |
| `ARCHIVED_BODY_CHANGED` | The body of a symbol of an archived change changed. Fix it by claim or accept. |
| claim · accept | For drift on an archived change: claim moves the symbol into an open task (then approve it there); `/hitl:approve <change-id> accept` records the new state on the archived change. A signature change can only be claimed. |
| `INTENT_HISTORY` | A warning: an intent or step comment tells history ("previously", "no longer sends", "trước đây"). History belongs in the spec delta, the design changelog, the amend brief or the commit. |
| `INTENT_TASK_REF` | A warning: an id appears in intent prose; ids belong in tags. |
| trace | `hitl-index trace`: the chain requirement → scenario → AC → test → symbol. Broken references block; gaps only warn. |

## 5. Test plan and review

| term | meaning |
|---|---|
| test decision | One per AC in the task's test plan, chosen when you approve the tasks. The values follow. |
| `new: <defect>` | Write a new test that catches the named defect. |
| `shared: <ACk>` | The test of another AC of this task proves this one too. |
| `covered: <test>` | An existing test already proves it. |
| `rewrite: <test>` | An amend task takes over a locked test of another task and rewrites it to the new behaviour. |
| `none: <reason>` | No automated test (type-checked, pure wiring, config). Refused on a task with risk reason `security`, `concurrency` or `data`. |
| `manual: <check>` | A human check, listed at done. Refused like `none`. |
| `none!` · `manual!` | Your override of that refusal, with a reason. Claude only proposes it in the tasks brief as an `Override:` line that needs its own Y. |
| test budget | A task's tests stay within its `new` rows + 2; more is a warning. |
| acceptance tests first | The change flow writes all tests of a task from the contract, locks them, then writes code. Kent Beck's one-test loop is `/hitl:tdd`, for small work outside a change. |
| L0 gates | The automated checks of a review: tests, drift, `trace`, `terms` (glossary `_Avoid_` words), `history` (`INTENT_HISTORY`) and, for a high-risk task when configured, `mutation`. |
| lens | One reviewer subagent with one checklist: contract, tests, concurrency or security. The task's risk picks the lenses. |
| finding verifier | A subagent that rescores each finding 0–100 against the code and drops false positives. |
| verdict | The review result: `PASS`, `WITH FIXES` or `FAIL`. |
| finding answers | `accept F-1`, `reject F-2 <reason>`, `defer F-3`, `amend F-4` (accept and change the spec or design), `fix F-1` (Claude fixes it). |
| structure suggestions | Refactor hints listed after green (duplication, names off the glossary, deep nesting). Never a blocker. |
| mutation | `/hitl:test <T> mutate`: changes the code on purpose to check that the tests fail; surviving mutants ask for more tests. |
| tests audit | `hitl-index tests audit <change>`: lists tests to merge or delete; you approve each deletion with `/hitl:approve <T> tests`. |

## 6. Notes and amendments

| term | meaning |
|---|---|
| note | When you state a change to approved behaviour in chat, Claude asks `_Note_ for <change>, refs …? (Y/n)` and records it in the change's `notes.md`. Kinds: `spec`, `design`, `order`. |
| refs | The ids a note touches (scenarios, decisions, tasks, symbols). An open note blocks the approvals of the tasks its refs touch, and the archive. |
| amend | `/hitl:plan <id> amend N-k` (or `/hitl:design … amend N-k`): apply a note. A wording-only change is one chat gate (`_Delta:_`, `_Impact:_`, `Apply?`); task-level edits go to `/hitl:tasks <id> update`; anything else opens an amend brief. |
| amend class | What one changed id reopens: `wording` (nothing), `behaviour` (the AC's locked tests), `contract` (the symbol's skeleton and tests), `scenario` (a new AC), `requirement` (a new task). |
| amend brief | `amend-<KEY>-A<n>-brief.md`: starts with where each task stands and what the amendment touches, asks what changes, and closes with the delta, the Impact and the amend task set. Its own `Y` applies it. |
| `_Delta:_` · `_Impact:_` | The preview of the spec or design edit, and the list of locked work it reopens. |
| transition | Amend brief answer: the old behaviour is only in this `branch`, `merged`, or `released`. It decides the shape of the amend task set. |
| amend task set | The ordered tasks an amendment adds (`amend: CSV-A1`, `kind: …`). |
| kinds | `prep` (restructure, no behaviour change) → `expand` (add the new form beside the old) → `migrate` (move callers or data) → `switch` (the new behaviour) → `contract` (remove the old form); `revert` restores half-done work you chose not to keep. A branch-only change uses `prep → switch → contract`. |
| `**Temp**:` · `**Removes**:` · `deploy:` | A temporary item an `expand` task adds (dual write, shim, flag), the `contract` task that removes it, and the deploy group that keeps a removal in a later deploy. |
| `superseded:` | The line an old AC gets when a new task takes over its behaviour. |
| Reached through calls | The amend brief section that lists the callers of every changed symbol, from the code index call graph. Each needs a task or a reason under `## Unchanged`. |
| recheck | A note Claude writes when an applied amendment touches locked work (`reopen pending`). |
| reopen | `/hitl:approve <id> reopen [N-k]`, yours only: unlocks the tests and skeletons the amendment changed and moves taken-over tests to their new task. |
| `--ack N-k` | `/hitl:approve <T> <stage> --ack N-k`: let one task pass a note that is still open. |
| dismiss · defer | `/hitl:approve <id> dismiss N-k <reason>` closes a note; `… defer N-k <other-change>` moves it to another change. |
| `tasks drop` | `hitl-index tasks drop <T> --reason "…"`: remove a todo task that is no longer needed. |

## 7. Holds, blocks and waits

| term | meaning |
|---|---|
| `blocked-by` | A task dependency in `tasks.md`; `/hitl:skeleton` and `/hitl:implement` ask before starting a task whose blockers are not done. |
| `TASKS_NOT_APPROVED` | The task set is still a draft, or the task is new or edited in an open tasks brief update: skeleton, test and implement refuse it. |
| `_Held:_` | A task an open amend brief touches; it waits until the amendment is approved. Other tasks go on. |
| note block | An open note stops the approvals of the tasks it touches until it is applied, acked, dismissed or deferred. |
| `_Waits:_` · `_Blocks:_` | A change waits for another change to be archived (a prerequisite change, §9). While it waits, none of its tasks is approved or implemented, and it cannot be archived; its plan, design and tasks stay open. |
| `_Stop:_` | Claude stopped because something blocks the step; the reason and the way out follow. |

## 8. Risk and lanes

| term | meaning |
|---|---|
| risk | `high` or `low` per task, always with reasons: `core`, `concurrency`, `security`, `public-api`, `domain`, `data`. Any reason makes it high. Once you have seen the task set, Claude may raise a risk but only you lower one (`TASKS_RISK_LOWERED`). |
| step-by-step lane | The default for a high-risk task: it stops at skeleton, tests, each function and done for your approval. |
| fast lane | A low-risk task: `/hitl:implement <T>` writes skeleton, tests and code with automatic approval (`_Fast_`); a review PASS marks it done. |
| `--lane fast` | `/hitl:implement <T> --lane fast`: your override that runs a high-risk task in the fast lane (`human-override`). Claude never adds it. |
| build then review | `/hitl:implement --feature <change-id> [--lane fast]`: builds every task of a change in order, then stops once with a combined report `reviews/feature-<name>.md`. |

## 9. Routing, other changes and tools

| term | meaning |
|---|---|
| `/hitl:go` route | A read-only router subagent picks one route for a description of new work, tried in order: a note or amend of an active change, `/hitl:tasks <id> update`, `/hitl:tdd`, `/hitl:tasks quick`, else `/hitl:plan`. It prints `_Route:_` and runs it. |
| `/hitl:tdd` | Test-first mode for small work with a reproducer, outside any change: red → green → refactor, one test at a time. |
| prerequisite change | `/hitl:go <work> --before <change-id>`: the new work becomes its own change, and the named change waits (a note with `source:`) until the new one is archived. |
| `_Take in:_` | After the prerequisite change is archived, the waiting change applies its notes first with `/hitl:plan <id> amend N-k`. |
| overlap | Two active changes touch the same ids, rules, contracts, terms, symbols or files. `/hitl:overlap <id> [<id> …]` checks it; every finding quotes a Given/When/Then witness from each change. |
| approve token | The hooks let `hitl-index approve … --by human` run only right after you typed `/hitl:approve`, once, for what you typed. |
| hooks | Scripts Claude Code runs around each session, prompt and tool call: reindex edited files, report drift, keep each subagent to its role, protect locked contracts and tests. |
| `hitl-index` | The CLI behind the skills (on the Bash tool's PATH when the plugin is enabled). Common commands: `status`, `drift`, `trace`, `context <T>`, `spec validate <id>`, `change`, `where <id>` (where an id is defined and used), `intents`, `strip`. |
| `/hitl:flow` | Where you are: active changes, task status, drift, open notes and the next command (`_Next:_`). `/hitl:flow help` adds the label legend. |
| labels | Italic line prefixes in hitl output, e.g. `_Next:_`, `_Stop:_`, `_Gate:_`, `_Rec:_`. Only three symbols are used: ✅ done, ❌ failed, ⚠️ warning. |
