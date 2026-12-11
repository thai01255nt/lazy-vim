---
name: plan
description: Spec-only planning (WHAT and WHY) for a hitl change: grill-style interview in a brief file the user answers in the editor → business-readable proposal + spec deltas (requirements, scenarios); also "<change-id> amend" and "<description> --before <change-id>" (a prerequisite change the other change waits for). Use when the user asks to plan or spec something ("plan …", "spec", "requirements", "lên plan", "yêu cầu", "viết spec"), or /hitl:go routes here. A bare description of new work without such words goes to /hitl:go first. Not for architecture or implementation choices (/hitl:design).
argument-hint: "[description [--before <change-id>[,…]] | <change-id> [amend [N-k]]]"
allowed-tools: Read Glob Grep Write Edit Agent Skill Bash(hitl-index *) Bash(node *hitl-index.mjs *)
---

# /hitl:plan — the spec (WHAT / WHY)

Follow `${CLAUDE_PLUGIN_ROOT}/shared/conventions.md` + `${CLAUDE_PLUGIN_ROOT}/shared/conventions-spec.md`.
Templates: `${CLAUDE_PLUGIN_ROOT}/shared/templates/{proposal,spec-delta,glossary,plan-brief}.md`.
Interview: the `hitl:grilling` skill + `${CLAUDE_PLUGIN_ROOT}/shared/interview.md` (the brief file: format, answer
grammar, recording) + `${CLAUDE_SKILL_DIR}/references/elicitation.md` (coverage, hotspots `_Hot_`, stop rule). Artifacts:
`${CLAUDE_PLUGIN_ROOT}/shared/artifacts.md`. Step 3.2 says when to read them.
**Read only when needed** (not up front):
- `${CLAUDE_PLUGIN_ROOT}/shared/formats/<file>` — before writing the first instance of that artifact in this change:
  `requirement-quality.md` (first requirement or NFR), `decision-tables.md`, `state-machines.md` (lifecycle),
  `use-cases.md` (Flow).
- `${CLAUDE_PLUGIN_ROOT}/shared/spec-format.md` (parser rules, all validate codes) — when `spec validate` reports an
  error whose fix is not clear from its message, or for a MODIFIED/REMOVED block of a living spec.
- `${CLAUDE_SKILL_DIR}/references/deep.md` — when an answer in the brief says `deep` / `deep <ID|topic>`.
- `${CLAUDE_SKILL_DIR}/references/migrate.md` — only when `.hitl/planning/*.md` (v0.5 legacy) exists.
- `${CLAUDE_SKILL_DIR}/references/amend.md`, `${CLAUDE_PLUGIN_ROOT}/shared/amend-spec.md` and
  `${CLAUDE_PLUGIN_ROOT}/shared/task-changes.md` — amend mode (§7) and an open amend brief only.
- `${CLAUDE_PLUGIN_ROOT}/shared/other-changes.md` — when `--before` is given, when the scout or `hitl-index overlap`
  finds another active change, when a behaviour belongs to another change (owner check), or when this change holds
  notes from another change (`source:`).

Arguments: `$ARGUMENTS` — a description (optionally with `--before <change-id>[,…]`, repeatable), a change id, a
change id followed by new information (`/hitl:go` sends that for a draft change), `<change-id> amend [N-k]`, or empty.
`<change-id> amend [N-k]` → section 7 only. `--before` → the new change is a prerequisite of those changes
(other-changes.md §2). Empty and no work described in this conversation → GATE
`Please describe what you want to build or fix (or a change id):` END THE TURN.

**The interview happens in a brief file** (`.hitl/changes/<id>/plan-brief.md`, interview.md §4), never in chat: the
user writes and answers in the editor, then runs `/hitl:plan <id>` again (or says "continue", "next", "xong" in this
conversation). Each run reads the answers, records them, appends the next round and ends the turn with ≤ 3 chat lines.
The only chat gates left: the empty-arguments question above, `Continue with existing change? (1/2/new)` (§1.1), the
approved-spec gate (§1.1), the v0.5 migration block (§1.2) and the wording-only amend gate (§7) — they come before a
brief exists or outside the interview. An amendment that changes meaning has its own brief file too (§7).

**Audience rule.** Everything this skill writes is business-readable (b): a BA or PO must understand it. No code names,
file paths, class/function/library names, SQL, HTTP verbs or field names, and nothing in backticks (`BIZ_CODE_TOKEN`;
name another change in plain words). No component breakdown,
no test strategy, no function design — those belong to `/hitl:design` and later. Prose follows the user's language;
keywords (`SHALL`, `GIVEN/WHEN/THEN`, `Requirement:`, `Scenario:`) and the brief's headings stay English.

## 1. Resolve the change (no questions when unambiguous)
Not initialized → per conventions (`/hitl:setup`), stop.
1. Glob `.hitl/changes/*/proposal.md`; match the arguments on change id, `#` title and capability names.
   - The argument is an existing change id → resume it (§4). Text after the id is new information for §4. A proposal
     with `status: approved` and no `amend` argument:
     - an amend brief of the change is open (`hitl-index brief <id> --kind amend --json`, status `open` or `closing`)
       → §7 continues it (the text after the id goes into its open round's Notes);
     - the change has a task in tasks.md → §7 (amend mode) with the text after the id as the amendment, no gate:
       reopening an approved spec is allowed only before the first task (`shared/amend-spec.md` §6);
     - no task yet → GATE (chat):
       `Spec is approved. 1. amend it: /hitl:plan <id> amend · 2. reopen the spec: proposal back to draft, a new round in the plan brief`
       END THE TURN. Reply `1` → section 7 (amend mode). Reply `2` → proposal `status: draft`, `updated:` today; the
       plan brief gets a new `## Round <n>` after its last section (header `status: open`, the text after the id, if
       any, in its Notes) and §4 runs on it.
   - The argument starts with a valid **new** change id (`feat-…`, `fix-…`, …; ≤ 48 chars, kebab case) → create that
     id.
   - Partial matches → GATE (chat, short): `Continue with existing change? 1. <id> (<title>) · 2. … · new` END THE
     TURN. A number → resume that change with the description as new information (§4); `new` → create.
   - Otherwise derive `<type>-<slug>` (type from the request: feat/fix/refactor/perf/docs/test/chore; slug ≤ 4 words)
     and use it: no name question (the brief's `_Id:_` line tells the user how to rename it).
   - A new change also needs its **change key** (2–5 capitals, unique forever, the prefix of every id of the change:
     `PWR-R1`, `PWR-T1`, `PWR-D1`): `hitl-index spec key <id>` prints a free suggestion (algorithm:
     `shared/spec-format.md` "Names and ids"); use it (the user may change it in Notes). A resumed change whose proposal
     has no `| key:` (or `IDS_LEGACY` from the CLI) → _Stop:_ `pre-0.13 ids: run /hitl:migrate first`, stop.
2. **Legacy v0.5 planning** (`.hitl/planning/*.md` exists): read `references/migrate.md` and follow it (dry run,
   conflicts, its chat gate with the migration block). None → skip.
3. Create the change: `.hitl/changes/<id>/proposal.md` from the template (`| key: <KEY>`, `status: draft`, today,
   title from the request). `--before P[,…]` given → other-changes.md §2 now (`| before: …` meta, one `order` note per
   parent through `hitl-index note add --change P --source <id> --kind order …`). Then §2 and §3.

## 2. Load (no questions)
- `.hitl/docs/BUSINESS-CONTEXT.md`, `.hitl/specs/GLOSSARY.md` (if present), `hitl-index spec list --json`
  (capabilities, requirement titles), `hitl-index change --json` (other active changes).
- A resumed change: its proposal, deltas, glossary delta (`glossary.md`), `## Open questions` and the brief
  (`hitl-index brief <id> --kind plan --json` + the file). Its open notes from another change
  (`hitl-index note list --change <id> --json`, notes with `source`) become questions of the next round:
  `### Q<n> _From <source>:_ <note text> · refs <ids (titles)>` with `_Rec:_` the delta edit (other-changes.md
  §5); a `Y` (its own or the accept-all line's: it edits only this change's delta) records the edit; `note apply` at §6
  approval marks the note applied. The living glossary + the delta are the
  project's words (interview.md §10, Plain replies in conventions.md).
- Do **not** load ARCHITECTURE, PATTERNS-CONVENTIONS or CODEBASE-MAP, and do not read source code yourself: the scout
  does. Missing BUSINESS-CONTEXT → `❌ BUSINESS-CONTEXT missing (_Tip:_ /hitl:overview)` and continue.

## 3. New change: scout, then the brief (round 1)
1. **Scout** (subagent; keeps code out of this conversation). Spawn one `hitl:spec-scout` (Agent tool,
   `subagent_type: hitl:spec-scout`) and wait for it (it is short: ≤ 25 reads). Meanwhile load the technique (2.).
   Prompt:
   ```
   Change: <id>. Summary: <2–4 business sentences>. Candidate capabilities: <from spec list, or "none yet">.
   Behaviour questions: <what the system does today that the interview depends on, ≤ 6>.
   Vocabulary: business nouns the code uses for <topic> (identifier → plain word → glossary term or null).
   Output: .hitl/changes/<id>/.scout.json   CLI: <hitl-index | node …/hitl-index.mjs>
   ```
   **Never read source code or tests yourself, and never write `.scout.json`** — that is the scout's job and keeps
   this conversation small. When it reports:
   - facts → proposal `## Assumptions` in business words (never the `source` path);
   - `unknowns` → tailored questions;
   - run `hitl-index overlap <id> --json`:
     - each candidate with `parent: true` → one round-1 info line `_Parent:_ <P> — shared: <evidence refs (titles)>`
       (`shared: none found yet` when it has no evidence) — other-changes.md §3;
     - each candidate with `shared: true` and `linked: false` → one info line `_Overlap?_ <P>: <refs (titles)>`,
       plus an `[R]` question when the evidence names behaviour (same-id, ac-ref, rule-ref, term) — other-changes.md §4;
     - in every later round, before recording a behaviour, run the owner check of other-changes.md §3 (the `_Parent:_` list
       first);
   - `vocabulary` rows with `maps: null` or a clash with a glossary term → `[T]` questions (interview.md §10).
   Scout failed or unavailable → one ⚠️ chat line; ask the current-behaviour questions from `spec list` alone (the user
   may answer "don't know"; record it as an assumption).
2. **Grilling, automatically**: invoke the Skill tool with `hitl:grilling` (once per conversation; the user never
   calls it). If the Skill tool is unavailable, Read `${CLAUDE_PLUGIN_ROOT}/skills/grilling/SKILL.md`. Then Read
   `${CLAUDE_PLUGIN_ROOT}/shared/interview.md` (the hitl overlay; it wins on format and recording),
   `${CLAUDE_SKILL_DIR}/references/elicitation.md` and `${CLAUDE_PLUGIN_ROOT}/shared/artifacts.md` (all three, every
   new conversation). The other files of the header list are read only at the moment it names.
3. **Proposal draft** (only what the user said): `## Why` and `## What changes` from the description, the
   `## Coverage` table with a first status per category (elicitation.md §1), `## Artifacts` rows you are sure of
   (`_Assumed:_`, artifacts.md). No requirement yet: requirements are written at the first processing run (§4), from
   the description and the answers together. Behaviour the user did not ask for is never written.
4. **Write `plan-brief.md`** from `${CLAUDE_PLUGIN_ROOT}/shared/templates/plan-brief.md`:
   - `## Description` = the user's description **verbatim** (without `--before …`). It is the initial description
     only: the user may extend it until the first processing run; after that new information goes into the Notes
     of the open round (interview.md §4).
   - `## Round 1 — Coverage: <line>` is **coverage-first**. Give each category of elicitation.md §1 its first status
     from the description (its own words count), the scout facts and, when the description continues an earlier
     change of a chain or there is a `_Parent:_`, that change's proposal (active or in `.hitl/archive/`; the business
     doc only, never its code). Then per category:
     - clear (the evidence states it; a number, rule or behaviour it does not state makes the category ⚠️) → one info
       line `_Assumed:_ <what you take, in business words> (a correction goes in Notes)`, no question;
     - does not apply → `_Assumed:_ no <topic> (<why>)`, coverage `—` with that reason;
     - ❌ or ⚠️ → that category's core question(s) from the template pool, only for the open part, made concrete for
       this change.
     Terminology always comes through tailored `[T]` questions.
   - Info lines first, one per line: `_Id:_ <change-id> / <KEY> — to rename, write the new id and/or key in Notes
     (until the first task)`, then `_Parent:_`, `_Overlap?_`, `_Assumed:_`. Then the questions, numbered from `Q1`,
     worded in the user's language: the core questions asked, then ≤ 5 tailored ones from the description and the
     scout facts (current behaviour to keep or change `[R]`, vocabulary clashes `[T]`, overlap `[R]`). No question
     left → one: `Are the assumptions above right?` (hint: `_e.g. "yes" or "no: …"_`).
   - **Round 1 carries no recommendations** and no accept-all line: each question gets a one-line `_e.g. "…"_` hint
     that fits this change. The `_Assumed:_` lines are where Claude's assumptions show; nothing else is pre-filled.
   - The round ends with the template's Notes block (`### Notes — anything the questions missed, or a change to an
     earlier answer` + an empty `>` line).
5. Reader review, only when `hitl-index change --json` (§2) showed `readerReview: true`:
   `${CLAUDE_PLUGIN_ROOT}/shared/reader-review.md`. Then chat: the output of `hitl-index chat plan <id>`, verbatim and
   nothing else (`Brief ready: .hitl/changes/<id>/plan-brief.md — answer in the file, then run /hitl:plan <id>`). END THE TURN.

## 4. Later runs: read the answers, record, next round
`/hitl:plan <id>` (also via `/hitl:go` or `/hitl:flow`), or "continue", "next", "xong" in the same conversation.
1. Load (§2) and the technique (§3.2, once per conversation). No `plan-brief.md` (a change started before 0.14) →
   write it now from the current state: `## Description` = the proposal's Why and What changes (one line
   `(from the proposal)` first), `## Round 1` = the current open frontier (open questions, coverage gaps, hotspots) in
   the round format of later rounds (recommendations, accept-all line); chat `hitl-index chat plan <id>` verbatim
   (`Brief ready: …`) and END THE TURN.
2. Text after the id: a question → a chat answer only; text that is only a question changes nothing and ends the turn
   (`conventions.md` "Chat while a brief is open"). A statement (new information) → write it into the Notes of the
   open round (a new `>` line; the Close section's Notes when the header says `status: closing`), never into
   `## Description`. If the header says `status: closing`, go to §6 now; otherwise continue with step 3.
3. `hitl-index brief <id> --kind plan --json`. No answer at all (`counts.answered` 0: no answer, no accept-all Y, no
   pending Notes) → interview.md §6 (`no answers yet`), END THE TURN. A round with only its Notes filled is processed.
   First processing run only: `## Description` is read once more (the user may have extended it).
4. **Rename first** (Notes or any answer that renames the change id and/or key; allowed until the change has its
   first task): a new id and/or key → interview.md §6 Rename (`hitl-index spec key --check <KEY> --change <id>`, then
   `hitl-index brief rename <id> [--to <new-id>] [--key <KEY>] --json`). A failed rename → `_Disc:_` with the CLI
   message and the next free key, the question carried; the rest of this run goes on under the current name. After a
   rename use the new id and key everywhere. A brief written before 0.22 may hold `Q0` (keep the id and key?):
   `Y` → `→ recorded: kept`; empty → carried like every `(needs its own Y)` question; a bare `n` →
   `→ recorded: declined` (the name stays); a new id and/or key → the rename above.
5. Process every pending question, then every pending Notes block (`rounds[].notes.pending`), per interview.md §6
   (answer grammar, decline answers, discussions `_Disc:_`, Notes, rename, scope change) —
   a question or discussion records nothing. Plan-specific: a design idea is parked (interview.md §8, `→ parked for design`); a correction of an
   earlier answer (`Q5: …`, `sửa Q5: …`) edits the requirement recorded from it in place (the spec is still a draft),
   `→ recorded: <ids> (changed)`; a postponed answer (`n` + "later", "để sau") → proposal `## Deferred`; a scope
   change rebuilds the frontier (interview.md §6 Scope change) and updates the proposal's Why, What changes, Out of
   scope and Coverage.
6. **Record** the settled answers per interview.md §7 — only `proposal.md`, `specs/<cap>/spec.md`, `glossary.md` —
   then `→ recorded: <ids>` under each question (after a blank line: never directly under a `>` line, interview.md
   §4) and ` ✅` on the processed round. First processing run: write the requirements the description, the answers
   and the round-1 `_Assumed:_` lines (unless Notes correct them) state (a delta per capability that is clear:
   `> capability: … | change: <id>` and `## Purpose` for a new capability; ids from `hitl-index spec next-id <id> --kind R`; each with ≥ 1
   scenario, `hitl-index spec next-id --scenario <REQ-ID>`). A guess → `[NEEDS CLARIFICATION: …]` + a question in the
   next round. Recording rules:
   - EARS statement with exactly one `SHALL|MUST|SHOULD|MAY` and a named actor (ISO 29148 / INCOSE: singular,
     unambiguous, verifiable — no vague words like "fast", "easy", "nhanh", "dễ dùng", "v.v."; ask for the number
     instead); ≥ 1 scenario per requirement; ≥ 1 failure or edge scenario when it validates input or handles errors;
     every step observable from outside the system.
   - NFR → `Quality: <ISO 25010:2023 characteristic> (<sub-characteristic>)` + `Fit: <measurable criterion>` (metric,
     threshold, how measured). No number from the user → a question with a recommended value, never invented.
   - Changing living behaviour → MODIFIED with the **full** block (`hitl-index spec show <ID> --json`) + `Changed:`;
     removing → REMOVED + `Reason:`; behaviour that must keep working (fix/refactor/perf) → `## Unchanged behaviour`.
   - A policy shared by requirements → `### Rule: <KEY>-BR<n>`, referenced by `Rules:`; a decision table inside it uses
     DMN form (`Hit policy: U` by default, `(in)`/`(out)` columns, rules that never overlap under U); a business
     lifecycle is a Rule with `stateDiagram-v2` + a `from | event | guard | action | to` table. A use case is a
     `### Flow:` in Cockburn lite form (Primary actor, Trigger, Success guarantee, numbered steps, extensions `2a.`).
     A new domain noun (also a lifecycle state) → a `[T]` question, recorded per interview.md §7 `[T]`.
   - Postponed → proposal `## Deferred` (never in a delta). Excluded → `## Out of scope`.
   - Update the `## Coverage` table and the hotspot scores after every run.
7. Recompute the frontier: ❌ then ⚠️ coverage categories, hotspots (`_Hot_`) drilled into first (elicitation.md §1–2), the
   carried questions (same numbers), `[S]` capability mapping (existing capability → MODIFIED; new business area → new
   capability, recommended from `spec list`), `[A]` (max 2), `[T]` (max 2), `_To <P>:_` owner-check questions
   (other-changes.md §3; heading ends `(needs its own Y)`), and the `deep` menu question (deep.md) when asked for. A ✅ or — category asks nothing.
   Frontier empty, or the user answered `done` → §5.
8. Else **append `## Round <n+1>`** (interview.md §4): heading with the coverage line and `_Hot_`, the accept-all line,
   ≤ 7 questions, every one with `_Rec:_` (Discussion Mode when there are real business alternatives; prose per
   `conventions.md` § Readable prose), and the Notes block last.
   Update the header (`round`, `updated`), then the reader review when `readerReview: true` (`shared/reader-review.md`).
   Chat: the output of `hitl-index chat plan <id>`, run after the last write, verbatim and nothing else: `✅ recorded:
   <counts>` (`<counts>` = the `_Counts:_` line of `hitl-index spec validate <id>`; never a count of your own) and
   `Round <n+1>: <k> questions in .hitl/changes/<id>/plan-brief.md (_Hot_ <m>)`. No summary of what you recorded: the
   brief already shows it (marks, `_Disc:_`, the new questions), and the user reads it there. END THE TURN.

## 5. Close (in the brief)
When the frontier is empty or the user answered `done` (unanswered questions → proposal `## Open questions` with
their recommendation, marked `→ open question` in the brief; an unanswered old `Q0` → `→ recorded: kept` instead, since
keeping the name needs no action):
1. `hitl-index spec validate <id> --json`. Fix every error yourself and reword `BIZ_CODE_TOKEN` hits (max 3 loops);
   `TERM_AVOIDED` → write the glossary term it names.
   Standards warnings (`REQ_VAGUE`, `REQ_COMPOUND`, `REQ_PASSIVE_NO_ACTOR`, `NFR_NO_FIT`, `DT_*`, `SM_*`, `UC_*`):
   fix the wording/structure yourself when the fix adds no new behaviour (split a compound requirement, name the actor,
   add the hit policy); a missing number or a real rule overlap becomes a question in a next round (§4.8).
   Warnings you keep are listed in the summary.
2. Spawn `hitl:spec-reviewer` (`Change: <id>. Dir: .hitl/changes/<id>/. Output: .hitl/changes/<id>/.spec-review.json.
   CLI: …`) when `spec.reviewOnClose` (config, default true) and the change has ≥ 3 requirements, **or** when
   `hitl-index overlap <id> --json` lists a candidate with `shared: true` and `linked: false` (overlap judging always
   runs; then add the line `Overlap: hitl-index overlap <id> --json` to its prompt). Apply `kind: wording` findings
   yourself and re-validate; `kind: behaviour` findings become one more round (§4.8). Failure → one ⚠️ line in the
   summary. Its `overlaps` findings become the `### O<n> ⚠️ Overlap with …` questions of other-changes.md §4 in the
   Close section.
3. Append `## Close` to the brief (interview.md §9) and set the header `status: closing`:
   ```
   ## Close

   _Summary:_ feat-password-reset — capabilities: accounts (+2 ~1 -1) · scenarios: 7 · rules: 1 · terms: +1 ~0 · avoided words reworded: 2
   artifacts: design ✅ · decision table _Assumed_ · use-case flow skipped · open: 0
   validate: ✅ (warn 1: BIZ_CODE_TOKEN ACC-R4) · spec review: 2 wording fixes applied

   ### Notes — anything the questions missed, or a change to an earlier answer

   >

   ### Approve the spec? (Y/n) — then /hitl:design

   >
   ```
   Design skipped → `— then /hitl:tasks`. **Stop rule** (elicitation.md §4): any `COVERAGE_GAP` or `REQ_UNCLEAR` →
   the gap list instead of the summary's last line, and the question `### Close with gaps? (round · deep <ID> · force)`.
   Reader review when `readerReview: true` (`shared/reader-review.md`), then chat `hitl-index chat plan <id>` verbatim:
   `.hitl/changes/<id>/plan-brief.md: ready to approve — answer the Close section, then /hitl:plan <id>`.
   END THE TURN.

## 6. Approve (next run, header `status: closing`)
Read the Close answers (`hitl-index brief <id> --kind plan --json`, `.close.items` and `.close.notes`) and process
them in the order of interview.md §9 (pending Close Notes → each `### O<n>` overlap answer → the last question). Plan's
own steps in that order:
- `O<n>` answers (other-changes.md §4): 1 adjust · 2 both sides → the notes into P before approving · 3 not an overlap
  → `## Assumptions` line; `→ recorded: …` under it.
- `Y` → first re-run validate as it will be once approved (an unforced `NEEDS_CLARIFICATION` is an error then).
  Errors → no approval: `→ continued in Round <n>` under the question, header `status: open`, one question per error
  in the new round. No error → proposal `status: approved`, `updated:` today; brief `→ approved <date>` under the
  question, header `status: done`. A note from another change you took in → `hitl-index note apply --change <id> N-k
  --impact "<ids>=<class>" --json` (no locked work yet: no recheck). Print `✅ Spec approved. _Next:_ /hitl:design
  <id>` (or `/hitl:tasks <id>` when design is skipped).
- `force` (gap question) → `- _Forced:_ closed with gaps <list> (<date>)` under the proposal's `## Open questions`,
  then as `Y`.
- `n` + text, `round`, `deep <ID>` → `→ continued in Round <n>` under the question, header `status: open`, process the
  text as answers (§4.5–4.6) and append the next round (§4.8). A bare `n` and an empty answer: interview.md §9.

## 7. Amend mode (`/hitl:plan <change-id> amend [N-k]`)
A change to the approved spec (or design) of an active change. First Read `${CLAUDE_SKILL_DIR}/references/amend.md`
(the steps: load, which amendment, `hitl-index amend start` route, later runs) and follow it, with
`${CLAUDE_PLUGIN_ROOT}/shared/amend-spec.md` and `${CLAUDE_PLUGIN_ROOT}/shared/task-changes.md`.

## Rules
- Write only inside `.hitl/changes/<id>/`: `proposal.md`, `specs/*/spec.md`, `glossary.md`, `plan-brief.md` and
  `amend-<KEY>-A<n>-brief.md` (Claude's parts: rounds, marks, `_Disc:_`, `## Unchanged`, Close — never the user's `>`
  lines or Description text), design.md `## Parked from planning` (parking only), and — at an amend brief's approval
  only — design.md, tasks.md and `@dec` lines per amend-spec.md §4.4. Never `.hitl/specs/**` or `.hitl/archive/**` (only `hitl-index spec
  merge|archive` writes them), never code, never a v0.5 `.hitl/planning/` file.
- Another change's files are never edited: its share of an overlap goes in as a note there (`hitl-index note add
  --change <other> --source <id>`, after the user's `--before` or Y; other-changes.md §2–§4).
- Ids only from `hitl-index spec next-id <change-id>` (they carry the change key); ids never change. Keep the template headings exactly (the CLI parses them).
- No invented metrics, estimates or scores. Numbers in requirements only when the user gave or accepted them.
