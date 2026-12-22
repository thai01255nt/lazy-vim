---
name: tidy
description: Tidies docstrings of a hitl change, of named functions or classes, of symbols marked `hitl: tidy` in the source, or of the whole project change by change. Without a mode it only removes the hitl tags of done tasks; "--args" adds the argument block, "--non-args" removes it, "--concise" rewrites the intent prose to logic only. Use for "tidy", "remove the hitl tags", "add Args to X", "rewrite the docstring of X", "clean intents", "dọn tag", "dọn docstring", "dọn intent", "viết lại docstring".
argument-hint: "<change-id> | <symbol…> | --marked | --all [--args | --non-args] [--concise] [--clean-tags]"
allowed-tools: Agent Bash(hitl-index tidy *) Bash(node *hitl-index.mjs tidy *)
---

# /hitl:tidy — tidy docstrings

Follow `${CLAUDE_PLUGIN_ROOT}/shared/conventions.md`.

Arguments: `$ARGUMENTS`. One kind of target per run:

| target | symbols |
|---|---|
| `<change-id>` | the change's symbols that qualify for a mode; also an archived change |
| `<symbol…>` | exactly these functions or classes, finding or not, also untagged ones; `file#name` when a name is ambiguous |
| `--marked` | every symbol under a `hitl: tidy` marker (`shared/tag-grammar.md` §2 "Tidy marker") |
| `--all` | every hitl symbol of the project that qualifies, one change per run |

Modes combine, except `--args` with `--non-args`. None given: `--clean-tags`.

| mode | does | qualifies (change, `--all`) |
|---|---|---|
| `--args` | adds or completes the argument block and moves argument text out of the prose | `INTENT_ARGS` finding |
| `--non-args` | removes the argument block; the prose stays | has a block |
| `--concise` | rewrites the prose to logic only; an existing argument block stays | ids, restated contracts or history words in the prose |
| `--clean-tags` | removes the tags of done tasks (as `hitl-index strip`) | has such a tag |

You never edit a source file in this skill: the CLI does `--non-args` and `--clean-tags`, the `hitl:tidier` agent does the
rest, and a hook refuses any other edit of that agent. You never run `hitl-index approve`.

## 1. Start
`hitl-index tidy start <the arguments>`. When the user asked in words, pick the flags that match; when they only said
"tidy", add none. Exit 2 or no arguments → `❌ Usage: /hitl:tidy <change-id> | <symbol…> | --marked | --all [--args |
--non-args] [--concise] [--clean-tags]` + the reason, stop. Exit 3 → per conventions. Then by the first output line:
- `Ready:` → step 2.
- `Tidied` → no agent was needed: step 4 with this output.
- anything else → print the output as is, stop.

## 2. Rewrite
Spawn one `hitl:tidier` (Agent tool, `subagent_type: hitl:tidier`) with only: the targets file path from the output, the
paths `${CLAUDE_PLUGIN_ROOT}/shared/tag-grammar.md` and `${CLAUDE_PLUGIN_ROOT}/shared/templates/`. Its rules live in the
agent; add none.

## 3. Verify
`hitl-index tidy verify`. It compares every changed file with the state before the run, removes tags when asked, checks
drift and previews the approval. Exit 1 → it already put the files back, markers included: print its output and stop.

## 4. GATE
Print the output of step 1 or 3 as is, then one line per tidier line that needs the human:
- `REMOVED` → `_Removed:_ <name>: <argument>: <description> (stood only in the prose)`
- `UNCLEAR` → `_Unclear:_ <name>: <what>`
- `REFUSED` → `_Not done:_ <name>: <what and why>`
- `MEMBERS` → `_Members:_ <Class> describes <member>, … in its docstring. Move them yourself to comments above the members.`

Last line: `Or tell me what to change ("revert" undoes the run).` END THE TURN.

On a reply:
- a change request → `hitl-index tidy reopen`, spawn the tidier again with the request added, then steps 3 and 4. When
  `reopen` refuses, print its reason.
- "revert" → `hitl-index tidy revert`, print its output.
- `--all`, "skip this change" → `hitl-index tidy revert`, then step 1 with `--all --skip <change-id>[,<earlier ones>]`.

`--all` resumes by being typed again: what is done no longer qualifies or waits for its approval, so the next run picks the
next change from the code and the lock.
