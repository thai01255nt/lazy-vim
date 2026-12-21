# hitl — human-in-the-loop spec-driven development for Claude Code

hitl is a Claude Code plugin for spec-driven development (SDD) with a human at every step that matters. You and Claude
agree on **what** to build (a business spec) and **how** (a technical design) before any code exists. Then each task
is built in small steps that you can approve: function signatures first, then failing tests, then the code, then a
review against what you approved.

```
/hitl:go → plan → design → tasks → per task: skeleton → tests → implement → review → done → archive
```

The plugin has three parts: skills (the `/hitl:*` commands), hooks (they reindex edited files, report drift, keep each
subagent to its role, protect locked tests and contracts, and let only you approve), and `hitl-index`, a Node CLI
with no dependencies. `hitl-index` indexes your code, locks what you
approved, computes the status of each task and reports drift. Everything hitl writes lives in `.hitl/` in your project.
Requirements: Node ≥ 20; Python 3.9+ for `.py` files.

## Basic concepts

- **Change**: one unit of work, such as a feature or a fix, in `.hitl/changes/<change-id>/`, e.g. `feat-csv-export`.
  It has a short **change key** (`CSV`), and every id the change creates starts with that key: `CSV-R1`, `CSV-T2`.
- **Spec (plan)**: `/hitl:plan` writes the WHAT and WHY in business words: a **proposal** and **spec deltas**
  (requirements with GIVEN/WHEN/THEN scenarios). It interviews you in a **brief file** that you answer in your editor.
- **Design**: `/hitl:design` writes the HOW for developers: decisions, components, data model, contracts. A small change
  can skip it.
- **Tasks**: `/hitl:tasks` cuts the change into vertical slices. Each task has acceptance criteria (ACs), a risk level,
  the code symbols it touches and a test decision per AC. You approve the list in a tasks brief.
- **Skeleton**: `/hitl:skeleton` writes the signatures, an intent docstring with tags, numbered `TODO(impl)` steps and a
  failing sentinel, but no logic. You review it in your editor and lock it with `/hitl:approve`.
- **Locked tests**: `/hitl:test` has an isolated test-author write real tests that fail on the skeleton. You lock them
  with `/hitl:approve <task> tests`. The implementer can never change a locked test.
- **Implement**: `/hitl:implement` writes the bodies one function at a time until the locked tests pass. Functions
  marked `@impl manual` are yours to write.
- **Review**: `/hitl:review` runs automated gates (tests, drift, trace) and reviewer subagents (contract, tests,
  concurrency, security). You approve the result with `/hitl:approve <task> done`.
- **Archive**: `/hitl:archive` merges the change's spec deltas into the **living specs** (`.hitl/specs/`) and moves
  the change to `.hitl/archive/`.
- **Notes and amend**: when a requirement changes in the middle of a change, Claude records a **note** first. You apply
  it later with an **amend**; a large amend goes through an amend brief that ends in a new ordered set of tasks.
- **Drift sync**: the index compares the code with what you approved. When you edit code yourself, hitl shows a
  one-line drift notice and `/hitl:sync` walks you through each difference.
- **Risk lanes**: a high-risk task stops at every gate (skeleton, tests, each function, done). A low-risk task takes
  the **fast lane**: skeleton and tests are approved automatically and you review the result.

Full vocabulary: [CONCEPTS.md](CONCEPTS.md).

## Install

hitl is published in a local marketplace named `thai-hitl`. `<marketplace-dir>` below is the folder that holds
`.claude-plugin/marketplace.json` (the parent folder of `hitl/`) in your clone of the repo.

```sh
claude plugin marketplace add <marketplace-dir>
claude plugin install hitl@thai-hitl
```

In a Claude Code session the same commands are `/plugin marketplace add <marketplace-dir>` and
`/plugin install hitl@thai-hitl`. Changes take effect in a new session or after `/reload-plugins`.

To turn hitl on only in some projects, disable it for your user and enable it per project:

```sh
claude plugin disable hitl@thai-hitl --scope user
cd ~/code/my-app
claude plugin enable hitl@thai-hitl --scope project   # writes .claude/settings.json (commit it)
# or only for you: claude plugin enable hitl@thai-hitl --scope local
```

Then, once per project: `/hitl:setup` (and `/hitl:overview`). For a one-session trial without installing:
`claude --plugin-dir <marketplace-dir>/hitl`.

## Documentation

| file | what it is |
|---|---|
| [GUIDE.md](GUIDE.md) | Step-by-step guide in English: the common path, one command per step |
| [HUONG-DAN.md](HUONG-DAN.md) | The same step-by-step guide in Vietnamese |
| [CONCEPTS.md](CONCEPTS.md) | Concepts and glossary of hitl itself: the words the skills and the CLI use |
| [CHANGELOG.md](CHANGELOG.md) | Version history ("Nâng cấp từ …" upgrade notes) and the full reference: every command, CLI command, drift code, config key (Vietnamese) |
| [shared/formats/README.md](shared/formats/README.md) | The standard format of each spec and design artifact (requirements, decision tables, contracts, C4) |
| [evals/README.md](evals/README.md) | A/B eval suites for anyone who changes the plugin's skills or prompts |
| [NOTICE.md](NOTICE.md) · [LICENSE](LICENSE) | Credits for adapted and vendored files; the MIT license |

Inside Claude Code, `/hitl:flow` shows where you are and the next command, and `/hitl:flow help` prints the workflow
summary and the meaning of each italic label (`_Rec:_`, `_Next:_`, …).
