# hitl evals — A/B suites for prompt and context changes

Use these when you change a SKILL.md, a shared doc or a description: run the same cases against the old copy of the
plugin (BASE) and the edited one (NEW), then compare. Every case runs `claude -p` with `--plugin-dir <variant>` in a
throw-away fixture project, so it costs real money (see the costs below).

Why not `claude plugin eval`? It compares the plugin against "no plugin", not two versions of it, and it has no
supported way to start a case from a fixture project. This runner covers both. Cases live in JSON next to it.

## Files
| file | what |
|---|---|
| `trigger.json` | Suite A: ~55 VI/EN prompts → the skill that should fire first (`null` / `"nohitl"` for negatives); 0.11: a bare description of new work → `hitl:go`, explicit asks ("plan …", "TDD …", "tasks quick …", status) → their own skill; 0.13.1: "check overlap / chồng lấn between changes" → `hitl:overlap` |
| `scenarios.json` | Suite B: one slash-command turn per case on a fixture, with named deterministic checks (`go-*`: dry-graded in `tests/unit/go.test.mjs`, `overlap-*` in `tests/unit/overlap.test.mjs`, `data-*` in `tests/unit/data-evals.test.mjs`; `expectSkill` = the Skill `/hitl:go` must call after its _Route:_ line) |
| `grade.mjs` | the checks (spec validate, tasks --check, trace, gate shape, files written, tool calls) |
| `docstrings.py` | facts about one Python file's docstrings (parameters vs `Args:`, class members with a meaning beside them), read with `ast` and not with the plugin's parser; used by the `args_*` checks |
| `docdiff.py` | what changed between two versions of a Python file (code tokens, comments, and per docstring its prose, `Args:` block and tag lines), also without the plugin's own comparison; used by the `tidy_*` checks |
| `ab.mjs` | runner: builds fixtures, runs variants, grades, `summary.json`, cost cap, resumable |
| `regrade.mjs` | re-grade finished runs after editing `grade.mjs` (no new claude calls) |
| `judge.mjs` | Suite C: blind pairwise LLM judge of plan / design / skeleton outputs, both orders (`--cases skeleton-lua,data-skeleton` for skeletons) |
| `fixtures/build.sh` | builds `plan` / `design` / `tasks` / `flow` / `review` projects from `tests/fixtures`, `plan-answered` / `design-answered` (0.14: a brief file whose round 1 is answered, from `fixtures/briefs/`; the next run must record it and append round 2 or Close; 0.28: `plan-answered-wrapped` / `design-answered-wrapped` are the same after prettier rewrapped every `.hitl/**/*.md`, with a `.prettierrc` and a few longer answers), and `lua` from `fixtures/lua-app` (skeleton-lua: LuaLS signature probe via `lua-language-server`, `$LUALS` overrides the path), and `churn` / `churn-noted` / `churn-recheck` from `fixtures/churn-app` (0.9 notes and reopen: FEE-T1 done with locked tests, then an open note, then a recheck waiting for reopen), and `churn-waiting` (0.12: churn + a change `feat-report` created `--before feat-fee`, so feat-fee waits), and `churn-overlap` (0.13.1: churn + two unlinked changes `feat-waive` and `feat-report` with tasks on the same `settle`, for `/hitl:overlap`), and `churn-impl` (0.26: churn + FEE-T2 with its tests locked and two stubs, the callee `buildReceipt` and the caller `settleAndRecord`, so `/hitl:implement FEE-T2` writes a status report while the tests still error at the caller), and `data` / `data-skel` from `fixtures/data-app` (0.29.1: Python, stdlib unittest; ORD-T1 is data only, the enum `OrderStatus` and the constant `FINAL_STATUSES` in a new `app/status.py`; `data-skel` adds its skeleton from `fixtures/data-skel`, approved by the human, so `/hitl:test ORD-T1` fills tests that pass at the first lock), and `notest` / `notest-skel` (0.30: data + ORD-T2, a receipt line whose one-line helper `format_order_id` gets `@notest` only on the user's request: the row's `notest` cell in `notest`, the prompt of case `notest-test` on the approved skeleton of `notest-skel`; check `no_notest` on the skeleton/test cases that never ask for it), and `args` (0.31: data + ORD-T2, a delivery fee: an enum, a constants holder and a function with four inputs in a new `app/fees.py`), and `tidy` / `tidy-marked` from `fixtures/tidy-app` (0.31: DLV-T1 done with three docstrings to tidy, DLV-T2 open, one function without tags; `tidy-marked` adds four uncommitted markers) |

## Run
```sh
cp -R ~/.config/nvim/claude/hitl /tmp/hitl-base          # freeze BASE before editing
OUT=/tmp/hitl-ev
node evals/ab.mjs trigger   --variant BASE=/tmp/hitl-base --variant NEW=. --out $OUT -j 3 --max-cost 15
node evals/ab.mjs behaviour --variant BASE=/tmp/hitl-base --variant NEW=. --out $OUT -j 3 --max-cost 30
node evals/judge.mjs $OUT BASE NEW            # Suite C on plan-vi, plan-en, design-accept-all
node evals/regrade.mjs $OUT behaviour BASE=/tmp/hitl-base NEW=.
```
- `--case <substring>` runs a subset, `--runs n` overrides per-case runs (default: case `runs`, trigger 1).
- The installed `hitl@thai-hitl` is disabled in the children (`--settings`), so only `--plugin-dir` is loaded.
  Other user plugins stay on, so trigger results reflect your real skill list.
- Runs that already have `grade.json` are skipped. Delete a run folder to redo it. `cost.json` in `$OUT` tracks spend.
  Children stop starting at `--max-cost`. Never run two `ab.mjs` processes on the same variant at once: they share
  run folders and one deletes the other's run.
- Behaviour runs use `--permission-mode acceptEdits` and a fixed `--allowedTools` list, never bypassPermissions.
- `grade.json` holds `pluginChars`/`pluginFiles`: plugin files loaded into the main conversation (skill bodies + Reads),
  which gives the observed context cost per command.

## Acceptance (used for 0.6.2)
- Suite A accuracy NEW ≥ BASE.
- Suite B pass rate NEW ≥ BASE, with no new failure type.
- Suite C: NEW wins or ties in ≥ 50% of judgements.
Any regression → restore that part from BASE and re-run the affected cases.

## Cost (Opus, effort high, 0.6.2 measurements)
Trigger ≈ $0.18 per prompt-run (≈ $6 per variant). Plan round 1 ≈ $0.9, design accept-all ≈ $1.4, tasks ≈ $0.9,
review ≈ $0.8, flow/tickets ≈ $0.25. Judge ≈ $0.1–0.2 per call.

## Known limits
- `reply_ids_glossed` (Plain replies: an id carries its title on first mention) is report-only: always ok, with
  `ratio` and `warn` (the bare ids) in `grade.json`. Make it a real check once the ratio is stable.
- `plan_avoided_terms` (0.8.x, `TERM_AVOIDED` left in the business files) is report-only too: `count` and `warn`. Round 1
  may still be asking the `[T]` question, so the word can legitimately remain.
- `plan_recorded_counts` (0.26, cases `plan-answered`, `plan-answered-rr`; the line now comes from `hitl-index chat`)
  compares the counts in the `✅ recorded:` chat line with the
  `tally` of `hitl-index spec validate <change> --json` (requirements, scenarios, rules, flows, terms, decisions).
- `reply_named_refs` (0.26, case `impl-status`) fails on references the reader cannot resolve from the reply itself:
  a number from a private list ("function 2"), a bare step range ("Steps: 1–4"), a comparison without its baseline
  ("the same result", "no new failure", "written earlier") and "this task" without an id. It is a pattern check, so a
  baseline phrased in another way ("because nothing changed since the run above") can still count as a hit.
- `reader_review` (0.26, cases `plan-en`, `plan-answered`, `design-r1`, and `design-r1-rr`, `plan-answered-rr`, whose
  `"set": ["readerReview=true"]` runs `hitl-index init --set` in the fixture before its commit) reads `readerReview` from the fixture's config
  (missing → the code default, off). Off: no snapshot, reader or guard may run. On (`hitl-index init --set
  readerReview=true` in the fixture): the order `hitl-index prose snapshot` → `hitl:prose-reader` → `hitl-index prose
  guard` on the main thread, and the number of readers and the guard's `titles` (id titles the CLI added),
  `findings`, `applied`, `skipped`, `guardOk` and `restored` go into
  `grade.json`. It does not judge the edits: pair the draft
  (`.hitl/.inbox/prose/<id>/<file>.before.md` in the run's `proj/`) with the final file in a blind judge for that.
- Wrapped briefs (0.28, cases `plan-answered-wrapped`, `design-accept-all-wrapped`, the twins' checks plus three):
  `brief_parse_after` (`hitl-index brief` still parses the brief, the header's `round` and `updated` moved on, and the
  marks read line by line match what the parser reads), `brief_answers_kept` (every fixture answer parses the same
  after the run and stands once) and `brief_edit_failures` (failed Edit calls on `.hitl/` files, `notFound` = "String
  to replace not found", fails only when no later write of the same file succeeded). The build needs prettier
  (`$PRETTIER`, default mason's). Some answers are longer than in the twins (`fixtures/briefs/wrapped.json`) so they wrap.
- Data-only task (0.29.1, cases `data-skeleton`, `data-test`): the data is written complete and tagged (values checked by
  importing `app/status.py`), no function is invented, `approve ORD-T1 --stage skeleton --dry-run` passes; the tests pass,
  lock without `--force` or `@kind regression` (`dataRows` = the `passes (data)` rows in the approve output) and leave
  `app/` unchanged, and the next step is `/hitl:review ORD-T1`. `no_plugin_dig` fails when any call (main thread or
  subagent) reads the plugin's docs (`README.md`, `CHANGELOG.md`, the guides), `scripts/` or `tests/` (the prompt files
  and the CLI itself are fine): 0.29.0 prompts reached the right result only after reading the README (now
  `CHANGELOG.md`) and `lock.mjs` for the data rules.
- Docstring rules (0.31, case `args-skeleton`): `args_block` (every `@task ORD-T2` function with 3+ parameters has an `Args:`
  entry for each and no other), `args_members` (a comment or string literal beside every member of `DeliverySpeed` and
  `FeeRates`), `args_class_scope` (their docstrings name no member, caller, import or count; at most 3 sentences). They
  check presence, not whether a description is right.
- `/hitl:tidy` (0.31, cases `tidy-*`): `tidy_only_docs` (code and comments unchanged), `tidy_scope` (tag lines, the open symbol
  and other files unchanged), `tidy_args_moved` and `tidy_block_kept` (fixed phrases gone from the prose, meanings in the
  block, an existing block byte-identical), `tidy_rules_kept` (a pattern per business rule), `tidy_rename_refused` (the
  marker instruction asks for a rename). The patterns fit this fixture's sentences: read the diff too. `tidy-base` is the
  bare command for a BASE before 0.31, which rewrote docstrings; on 0.31 it fails by design (a bare run only cleans tags).
- Fixtures are small (one change, a 3-file TS app). A check passes on shape, not on deep correctness. Suite C covers
  quality.
- Triggering varies a little run to run (the model sometimes explores with Bash first, which is denied in the trigger
  suite). Re-run disagreeing prompts before calling a regression.
