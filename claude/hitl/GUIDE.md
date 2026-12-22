# hitl step by step

The common path, one command per step. The example change is `feat-csv-export` with the change key `CSV`, so its
tasks are `CSV-T1`, `CSV-T2`, …. Terms: [CONCEPTS.md](CONCEPTS.md). Every option and detail:
[CHANGELOG.md](CHANGELOG.md). Vietnamese version: [HUONG-DAN.md](HUONG-DAN.md).

Only you can type `/hitl:setup`, `/hitl:approve`, `/hitl:implement` and `/hitl:sync`; Claude cannot run them for you.

## 1. Install (once per machine)

1. `claude plugin marketplace add <marketplace-dir>` — adds the local marketplace `thai-hitl`. `<marketplace-dir>` is
   the folder that holds `.claude-plugin/marketplace.json` (the parent of `hitl/`) in your clone of the repo.
2. `claude plugin install hitl@thai-hitl` — installs the plugin. Start a new session; typing `/hitl:` lists the commands.

## 2. Set up a project (once per project)

3. `/hitl:setup` — creates `.hitl/`, detects your test, lint and typecheck commands, and indexes the code. Confirm the
   commands it shows.
4. `/hitl:overview` — Claude reads the codebase and writes the project docs in `.hitl/docs/` that plan and design read.
   Recommended, not required.
5. `git add .hitl` — setup already wrote `.hitl/.gitignore`, so commit the folder with your code.

## 3. Describe new work

6. `/hitl:go users can export the order list to CSV` — describe the work in plain words. Claude prints one
   `_Route:_` line and runs the right command: `/hitl:plan` for a feature, `/hitl:tdd` for a bug you can reproduce,
   `/hitl:tasks quick` for a very small edit, or a note for an active change. The steps below follow `/hitl:plan`.

## 4. Plan: what and why

7. Open `.hitl/changes/feat-csv-export/plan-brief.md` — write each answer on the `>` line under its question, then
   save. The `_Id:_` line shows the change id and key; to rename them, write the new ones in the round's Notes block.
8. `/hitl:plan feat-csv-export` — Claude records your answers (`→ recorded: …`) and appends the next round. Repeat
   steps 7–8 until the brief reaches `## Close`.

How to answer in a brief:

| you write | effect |
|---|---|
| `Y` under a question | take its `_Rec:_` (recommendation) |
| `Y` on the line `Accept all recommendations of this round` | take the `_Rec:_` of every question you left empty, except a question marked `(needs its own Y)` |
| `Y` under a `(needs its own Y)` question | the only way to accept it (a rename, a note into another change, a spec change from design) |
| `?` or `don't know` | Claude recommends an answer and asks again in the next round |
| your own text | your answer; a question you write gets a reply (`_Disc:_`) under it |
| `deep CSV-R2` | plan only: dig deeper into one requirement or topic (examples, edge cases, pre-mortem, …) |
| `done` | stop asking and go to `## Close` |

9. Write `Y` under `Approve the spec? (Y/n)` in `## Close`, save, and run `/hitl:plan feat-csv-export` again.

## 5. Design: how

10. `/hitl:design feat-csv-export` — Claude writes `design-brief.md`. Answer it the same way; every question has a
    `_Rec:_`, so `Y` on the accept-all line is often enough. Run the command again after each round, and finish with
    `Y` under `Approve the design? (Y/n)`. For a small change the plan skips design, and its `_Next:_` line points
    straight to `/hitl:tasks`.

## 6. Tasks

11. `/hitl:tasks feat-csv-export` — Claude writes `tasks.md` and `tasks-brief.md`: one table row per task, in build
    order, with its risk and lane, owner and test count.
12. Read the table. Write changes in `## Notes` (or edit `tasks.md`), write `Y` under `## Approve? (needs its own Y)`,
    save, and run `/hitl:tasks feat-csv-export` again. If the set is unchanged, Claude prints `✅ Tasks approved.` and
    the next command; if it changed, the brief gets a new round to read and approve.

## 7. Build each task

A high-risk task (its risk reasons: security, data, concurrency, public API, core paths or a new domain concept)
stops at every gate:

13. `/hitl:skeleton CSV-T1` — Claude writes signatures, intent docstrings, `TODO(impl)` steps and test stubs, no logic.
    Read and edit them in your editor.
14. `/hitl:approve CSV-T1` — locks the skeleton.
15. `/hitl:test CSV-T1` — the test-author writes real tests; they must fail before any code exists.
16. `/hitl:approve CSV-T1 tests` — locks the tests.
17. `/hitl:implement CSV-T1` — Claude writes each `@impl agent` function and stops after each one
    (`<symbol> green. Continue?`). A function marked `@impl manual` is handed to you: write it, then reply `done`.
18. `/hitl:review CSV-T1` — automated gates plus reviewer subagents. Answer each finding that needs you:
    `accept F-1`, `reject F-2 <reason>`, `defer F-3`, `amend F-4`, or `fix F-1`.
19. `/hitl:approve CSV-T1 done` — you sign off the task.

A low-risk task takes the fast lane:

20. `/hitl:implement CSV-T2` — skeleton, tests and code run without gates. Then `/hitl:review CSV-T2`; a PASS marks the
    task done.

## 8. Finish the change

21. `/hitl:archive feat-csv-export` — Claude shows the merge preview; answer `y`. The spec deltas join the living
    specs in `.hitl/specs/` and the change moves to `.hitl/archive/`.
22. Optional: tidy the docstrings (commit first; ends at a gate, "revert" undoes it).
    - `/hitl:tidy feat-csv-export` — removes the hitl tags of the done tasks, nothing else.
    - `/hitl:tidy feat-csv-export --args --concise` — adds the argument blocks and rewrites the prose to logic only; then
      `/hitl:approve feat-csv-export intent`. `--non-args` removes argument blocks. `INTENT_ARGS` then warns again for
      functions with 3 or more parameters, and only a later run with `--args` adds a block back.
    - Instead of the change: function or class names, `--all` (one change per run), or `--marked` for symbols with a
      comment such as `# hitl: tidy concise: explain when form is None` above them.

## When things change

- **You edited code yourself.** A line such as `⚠️ HITL: 2 symbols drifted from approved skeleton …` appears. Run
  `/hitl:sync` and choose per item: accept (re-approve), revert, defer, or accept + amend the spec.
- **A requirement changes mid-build.** Say it in chat. Claude asks `_Note_ for feat-csv-export, refs …? (Y/n)`;
  answer `y`. The note blocks approvals of the tasks it touches. When you are ready:
  1. `/hitl:plan feat-csv-export amend N-1` — a wording-only change is one chat question (`Apply?`); anything else
     opens an amend brief `amend-CSV-A1-brief.md`.
  2. Answer the amend brief, run `/hitl:plan feat-csv-export amend` again, and write `Y` under
     `Approve the amendment?`. Claude adds or edits the tasks that carry out the change.
  3. `/hitl:approve feat-csv-export reopen` — only when Claude asks for it: unlocks the tests and skeletons the
     amendment changed. Then build the new tasks as in section 7.
- **The new work is too big for this change.** `/hitl:go <the work> --before feat-csv-export` plans it as its own
  change; `feat-csv-export` waits until that change is archived.

## Where am I?

- `/hitl:flow` — active changes, task status, drift, open notes and the next command (`_Next:_`).
- `/hitl:flow help` — the workflow summary and the meaning of each label (`_Rec:_`, `_Stop:_`, …).
- `?` at any gate in chat — Claude explains again in plain words and asks the same question.

## Handing work off

- `/hitl:implement CSV-T1 --lane fast` — run a high-risk task without gates and review the result. Only you can type it.
- `/hitl:implement --feature feat-csv-export --lane fast` — build the whole change, then review one combined report.
- `@notest` — tell Claude "`formatRow` needs no test". It tags that function `@notest`; after the skeleton is locked,
  re-approve it with `/hitl:approve CSV-T1 skeleton formatRow`. Claude never adds this tag on its own.
- `@impl manual` — say "I write `parseFilter`" in the tasks brief Notes. Claude stubs that function and hands it to you
  at `/hitl:implement`; it never writes its body.
