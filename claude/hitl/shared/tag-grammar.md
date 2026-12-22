# HITL tag grammar

Tags live in the symbol's docstring (JSDoc `/** */` in TS/JS, the docstring in Python). A Python module constant has
no docstring: its tags and intent come from the string literal right after the assignment, else from the `#` comment
block directly above it (no blank line between).
The parser is `scripts/lib/tags.mjs`; this file is documentation only.

## Contents
1. Grammar
2. Rules
3. Tag meanings
4. Examples (TS function, Python function, TS test, Python test)

## 1. Grammar
```
doc        := line*
tag-line   := WS* "@" RESERVED value? ( WS+ "@" RESERVED value? )* WS*
RESERVED   := task | impl | status | prio | calls | concurrency | covers | ac | kind | origin | risk | dec | catches | notest
value      := text up to the next WS "@" RESERVED, or end of line, trimmed
task       := TASKID (SEP TASKID)*                          TASKID := KEY "-T" [0-9]+   KEY := [A-Z]{2,5}
SEP        := ("," | WS) WS*                               (list items: commas and/or spaces)
impl       := "agent" | "manual" | "test-author"
status     := "skeleton" | "wip" | "red" | "green" | "verified" | "done"
prio       := [0-9]+
calls      := REF (SEP REF)*                            REF := QualName | relpath "#" QualName
concurrency:= "none" | "shared-state" | "async" | "locks" | "io"
covers     := REF (SEP REF)*
ac         := ACID (SEP ACID)*                              ACID := TASKID ".AC" [0-9]+
kind       := "example" | "property" | "concurrency" | "golden" | "metamorphic" | "regression"
origin     := "skeleton" | "test-author" | "human" | "agent-posthoc"
risk       := "low" | "high"                               (per-symbol override; rare)
dec        := DECID (SEP DECID)*                            DECID := KEY "-D" [0-9]+
catches    := free text: the production defect that makes the test fail (tests only)
notest     := optional free text: why the symbol needs no test (code only; bare `@notest` is valid)
```

## 2. Rules
- A line is a tag-line only if **every** `@word` on it is reserved. Otherwise the whole line is prose.
  So `@param`, `@returns`, `@throws` lines stay in the intent. Never mix them with reserved tags on one line.
- Intent = prose lines (JSDoc `*` stripped, trimmed, blank runs collapsed). Intent + `@calls` + `@concurrency` +
  `@notest` (with its reason) are hashed into the locked contract; `@status`, `@prio`, `@impl`, `@task`, `@dec` are not.
- Intent prose is one current contract for its own symbol: a `modify` rewrites it whole (no sentence per task); an
  orchestrator names its callee/enum instead of re-explaining it; an enum alone defines each status (beside its members,
  "Class docstrings" below). Ids (`<KEY>-T<n>`,
  `<KEY>-T<n>.AC<k>`, `<KEY>-D<n>`, spec and change ids) live only in tags (`@task`, `@dec`, tests' `@ac`), never in prose; drift reports
  `INTENT_TASK_REF` (text in backticks is ignored).
- **Arguments** (0.31): behaviour stays in prose. A function or method describes its parameters in a block of their own
  when it has 3 or more (self/cls not counted), or when the name and type of any one do not make its meaning clear (unit,
  allowed values, what None means, who owns it). The block lists **every** parameter except self/cls, one entry each,
  without repeating the type; the prose does not repeat what an entry says. The blocks stand after the prose, before
  the hitl tags.
  - Python: Google style, `Args:` with one indented `name: meaning` per parameter (`*args:`, `**kwargs:` with their
    stars). `Returns:` / `Raises:` blocks only when the summary and prose do not already make them clear.
  - TS/JS: `@param name - meaning`. Lua: the LuaLS rules of `templates/skeleton-lua.md`. Other languages: their own
    doc-comment form.
  - **`INTENT_ARGS`** (`scripts/lib/docargs.mjs`): `hitl-index intents` warns, never blocks, about a hitl-tagged Python
    function with 3+ parameters and no `Args:` block, or whose block omits a parameter or names one that does not exist.
- **Class docstrings** (0.31): 1-2 sentences on what the class is and is responsible for, plus a rule its whole group of
  members shares. What one constant, field or enum member means stands beside that member: a comment above it, or in
  Python a string literal under it. Never number such a comment (`1. …` reads as a dead step). The skeleton approval
  locks a Python string literal with the class body; a comment is not hashed.
- **Nothing that goes stale** (0.31): no docstring, of a class or a function, says who calls or reads the symbol, how
  modules are laid out or import each other, or how many members or parameters there are ("the seven settings").
- **Intent-only after an amendment**: a docstring or step comment states the current intent only, also on a
  symbol an amendment changed. No history words: "previously", "now returns", "no longer sends", "changed from … to",
  "used to", "old behaviour", "trước đây", "bây giờ trả về", "không còn gửi" (the canonical list; a verb follows
  "no longer" and "không còn"). The history has its own places: why the
  behaviour changed → the spec delta `Changed:` / `Reason:` (and `## Change History` at archive); why the design
  changed → the superseded `<KEY>-D<n>` row and design.md `## Changelog`; the discussion → the amend brief; which work
  changed → tasks.md (`amend:`, `superseded:` lines, dropped tasks); the old contract text → the lock (`intentLog`);
  the code diff → git (the commit message).
- **`INTENT_HISTORY`** (`scripts/lib/history.mjs`): the deterministic lint for those words, in the intent, the
  `TODO(impl)` steps and the numbered step comments of every symbol with `@task` or a lock entry. Phrase patterns in
  English and Vietnamese, never a single word, so domain words pass ("now" as a timestamp, `now()`, "old password",
  "a session no longer active", "the key used to sign", "the previously selected item", "mật khẩu cũ", "thời điểm bây
  giờ", "token không còn hiệu lực"); text in backticks is ignored. A warning, never a block: `hitl-index intents`,
  drift (warn on a draft intent, info once locked and unchanged; config `intent.history`: `warn` | `info` | `off`),
  review L0 gate `history`, `hitl-index amend check`.
- **Opt-out marker** `hitl: history-ok`: on a line of its own in a docstring it silences `INTENT_HISTORY` for the whole
  docstring; inside a line, or in a step comment, for that line only. Use it only when the compatibility is the current
  contract (e.g. "Accepts the v1 payload for clients that have not moved yet"). It is plain prose (in the intent hash),
  not a tag.
- **Tidy marker** (0.31) `hitl: tidy [modes] [: instruction]`: asks `/hitl:tidy --marked` to tidy one symbol.
  - Where: a line comment on its own line directly above the function or class, above its decorators, no blank line
    between. Python `# hitl: tidy`, TS/JS `// hitl: tidy`, Lua `-- hitl: tidy`; other languages with their line comment.
    Case does not matter. Text inside a string or docstring is no marker. A marker is in no hash.
  - Modes: `args`, `non-args`, `concise`, `clean-tags` (meaning: `/hitl:tidy`), separated by spaces or commas. They win
    over the modes of the command. Without any, the command's modes count, else `clean-tags`. An unknown word is reported
    and the symbol is left alone.
  - Instruction: your wish for the wording, for `args` and `concise` only: `# hitl: tidy args concise: explain when form
    is None`. It never permits a change of code, signature, tags or tests.
  - The marker is deleted once its symbol is tidied; a skipped symbol keeps it, with the reason. Pre-commit warns
    (`TIDY_MARKER`), never blocks, about markers left in staged files.
- **Temporary code**: a symbol an amend task adds only so the old and the new form live side by side (a dual
  write, a compatibility shim) is named in its task's `**Temp**: <name> (<type>) — <what>` line in tasks.md
  (`shared/formats/parallel-change.md`), never in a tag; its docstring states what it does now ("Writes the expiry in
  both columns."), and a contract task removes it.
- Invalid value → index warning `BAD_TAG` (a pre-0.13 `T-n`/`D-n` item says to run `/hitl:migrate`). Repeated list tags merge; a repeated scalar keeps the last value.
- `@status` is written by tooling only (`hitl-index status --sync-tags`). Skeletons start at `skeleton`.
- **Test support** (0.25, `@impl test-author`): a code symbol that only tests use, such as a fixture, a fake or stub of
  an external service, a test data builder or a test helper (`migrated_database`, `fake_stripe`, `sign_in_as`). It is
  test code, so the test side writes it: the test-author writes its body in `/hitl:test`, in the same pass as the test
  bodies and from the contract pack only. Rules:
  - The tag decides the owner, wherever the symbol lives. A test file is expected (config `testGlobs` plus
    `extraTestGlobs`, e.g. `tests/**`, `**/conftest.py`, `**/testutil/**`). Anywhere else, the skeleton approval and
    drift give the warning `IMPL_OWNER_FILE`, and approving it is the human's confirmation. The test-author reads and
    writes only test files, so the human writes such a body before the tests lock (e.g. a Rust `#[cfg(test)]` module in
    `src/lib.rs`); a folder that holds only test code belongs in `extraTestGlobs` instead. An `@impl agent` symbol in a
    test file gets the same warning, because the implementer never edits test files.
  - The tests lock (`/hitl:approve <T> tests`) refuses while it still has the sentinel or open `TODO(impl)` steps, so
    the RED check runs through the real fixture. The lock then records its body (`support` in the lock entry).
  - Its status is `skeleton` until written, `wip` until locked, then `done`. It is never implement work: implement
    skips it, the work order leaves it out, mutation and `SYMBOL_NO_TEST` ignore it.
  - The implementer never edits it. Once locked, only the test-author changes its body, through the same path as a
    locked test: `/hitl:test <T>`, then `/hitl:approve <T> tests`. A body changed since the lock is drift `SUPPORT_CHANGED`.
- **No test** (0.30, `@notest [reason]`): the human's order that one function or method needs no test of its own, for
  example a one-line wrapper or a plain `__init__`. Rules:
  - Only on the user's request. Never add or suggest it on your own, and never to get past a failing or missing test.
  - Where it goes, by step. Plan or design (no symbols yet): one line in design.md `## Test strategy` in plain words
    (`The order id formatter needs no test of its own (the user's request).`); /hitl:tasks turns that line into the
    row's `notest` cell. Tasks: the row's `notest` cell,
    ``2. [ ] `formatId` | new | `src/ids.ts` | impl: agent | notest: one-line wrapper | formats the id``. Skeleton: the
    `@notest <reason>` tag on its own line in the docstring; it is approved with the skeleton. After the skeleton
    approval (test, implement, review): add the tag, tell the user to re-approve that symbol any time before done
    (`/hitl:approve <T> skeleton <name>`), and go on with the step: the other work does not wait for it. The reason
    is optional: write the user's words, else a bare `@notest`.
  - Effect, once approved: no test stub and no test for it (ACs still get their tests), and the implementer writes its
    body as usual. With no `@covers` test of its own (callers' tests do not count), it is green once written, verified
    by the review, then done; `SYMBOL_NO_TEST` is info, the Stop hook does not ask for its tests, mutation skips it.
    A test that names it in `@covers` still counts and must pass.
  - It is part of the intent hash: adding, removing or rewording it after the approval is `INTENT_CHANGED`, and the mark
    has no effect until the human re-approves it. Removing it: delete the tag; the same re-approval follows.
- One symbol, several tasks (a later task's `modify` row appends its id: `@task PWR-T2, PWR-T3`): status is computed per task.
  For task T it is `skeleton` while the sentinel or open `TODO(impl)` steps of T remain; a done task stays done when a
  later task changes the symbol. `@status` shows the lowest; `hitl-index status <T>` shows T's.
  A plain `TODO(impl): n. …` line belongs to every not-done task in `@task`; `TODO(impl PWR-T3): n. …` to PWR-T3 only.
- `hitl-index strip <T|change>` removes the unhashed tags (`@task @impl @status @prio @dec @risk`) from done tasks' code
  docs (also `/hitl:tidy --clean-tags`, its default mode); membership then comes from the task's `### Symbols` rows. Re-approving such a symbol needs its `@task` back.
- `@dec` is a list tag (items `<KEY>-D<n>`; anything else → `BAD_TAG`). Optional, code symbols only (ignored on tests), typically
  0–3 per task. Adding/removing it never changes the intent hash and never needs re-approval. It resolves via the
  symbol's `@task` → the task's change (`← Change: <id>`) → that change's `design.md` `## Decisions` row (legacy v0.5
  tasks: the `← Planning:` file); an unknown `<KEY>-D<n>` is a `DEC_UNKNOWN` block in `hitl-index trace`.
- Refs: prefer the short form `UserRepo.findByEmail`; use `src/repo/userRepo.ts#UserRepo.findByEmail` only when ambiguous.

## 3. Tag meanings
| tag | on | meaning |
|---|---|---|
| `@task` | code | owning task(s), oldest first |
| `@impl` | code | who writes the body: `agent` (the implementer), `manual` (the human) or `test-author` (test support, §2). Only the human flips it. |
| `@status` | code | computed lifecycle state (tooling) |
| `@prio` | code | tie-break of the implement order inside the task working on it now (1 = first); the order itself is callees first over `@calls` (`hitl-index status <T> --work-order`) |
| `@calls` | code | declared collaborators; drift reports undeclared/missing calls; also orders implement work (callees in the same task first) |
| `@concurrency` | code | none / shared-state / async / locks / io; ≠ none adds a concurrency test stub |
| `@covers` | test | symbol(s) the test exercises |
| `@ac` | test | acceptance criteria ids the test proves; several allowed (`@ac PWR-T12.AC1 FEC-T1.AC4`): a `shared:` row, or ACs of later changes. The only place a test carries planning ids: trace, lock and the contract pack read this tag, never the test name. Owner = the task that locked it, else the first id |
| `@kind` | test | example / property / concurrency / golden / metamorphic / regression (guards unchanged behaviour: may pass at the first tests lock) |
| `@catches` | test | the production defect that would make it fail (not hashed). Written by the skeleton from the row's `new: <defect>`; required on a test added after the skeleton (extras, mutation killers, fix-loop tests) |
| `@origin` | test | who wrote it: skeleton (stub) / test-author / human / agent-posthoc |
| `@risk` | code | rare per-symbol override of task risk |
| `@dec` | code | design decision(s) `<KEY>-D<n>` of the task's change this symbol embodies (spec link; not hashed) |
| `@notest` | code | the user's order: no test of its own; optional reason (§2 "No test"; hashed) |

## 4. Examples

TS function stub:
```ts
/**
 * Registers a user; rejects duplicate emails (case-insensitive).
 * @param email - user email, any case
 * @param password - plain text; only its hash is stored
 * @returns the saved user (without passwordHash)
 * @throws DuplicateEmailError when the email already exists
 * @task PWR-T12 @impl agent @status skeleton @prio 1
 * @dec PWR-D1
 * @calls UserRepo.findByEmail, UserRepo.save
 * @concurrency none
 */
```

Python function stub:
```py
def apply_discount(order: Order, pct: Decimal) -> Order:
    """Apply pct% discount once; total never negative.

    @task PWR-T2 @impl manual @status skeleton @prio 2
    @calls round_money
    @concurrency none
    """
```

TS test stub (the name says the behaviour; ids only in `@ac`):
```ts
/**
 * @covers UserService.createUser @ac PWR-T12.AC1 @kind example @origin skeleton
 * @catches a duplicate in another case is saved
 */
it.todo("rejects duplicate email ignoring case");
```

Python test stub:
```py
@unittest.skip("TODO(test): PWR-T2.AC1")
def test_rejects_a_discount_over_100_percent(self):
    """@covers apply_discount @ac PWR-T2.AC1 @kind example @origin skeleton
    @catches a discount over 100% makes the total negative
    """
```

Wrong (mixed line → whole line becomes prose, tags lost):
```ts
 * @returns User @task PWR-T12
```
