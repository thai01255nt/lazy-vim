# Reader review (config `readerReview`, default on; `hitl-index change --json` shows it)

The CLI adds the title to the first bare mention of each id (conventions.md "An id is never alone in prose"). Then
fresh-context readers (`hitl:prose-reader`) read the text this run wrote as a developer who knows general programming,
the glossary, proposal.md and plan-brief.md, but not the code and not this conversation. They list the references
and names such a reader cannot resolve ("function 2", "the migration", "the same result", "the permission
dependency", "AEP-122" with no topic). You have the context, so you name them. The writing steps stay as they are:
this pass edits only the flagged phrases, and a CLI guard undoes the pass when an edit drops or reshapes anything.

Run it after the run's last write to the brief (the round or `## Close`) and to proposal.md (plan) or design.md
(design), and before the chat lines. Steps:
1. `hitl-index prose snapshot <id> --kind plan|design --json`. `enabled: false` (config off) or `prompts: []`
   (nothing new to read) → skip the rest. The snapshot has already added the id titles to the files; leave them.
2. Spawn one `hitl:prose-reader` (Agent tool, `subagent_type: hitl:prose-reader`) per entry of `prompts`, with
   that entry as its prompt, all in one message so they run in parallel, and wait. A long text is split so that each
   reader reads one part with full care. Each replies with its findings (`hitl.prose-review/1`: `file`, `line`,
   `quote`, `kind`, `question`).
3. For each finding, from what you know in this conversation (two readers may report the same phrase: handle it once):
   - The reference is unclear and you know the answer → edit only that phrase, in place: add the missing
     name next to it, or replace "the X" with the specific X. Examples: "function 2 (`buildReceipt`)", "the migration
     (the snake_case rename of stored fields)", "the same result as the run before `buildReceipt` was written",
     "FDCA-R5 (Record the deactivation)". Name it in the source's own words: the title as the spec or design writes
     it, the symbol, file or option name. Never restate a rule, condition, number or limit in your own words ("row 2"
     of a rule with "≤ 30 min" is not "younger than 30 minutes"): give its title, or nothing.
   - `unknown-entity` (a name that does not say what it is) → on its first mention only, add a short appositive (a
     few words) that says what it is and, where useful, where it is: "the permission dependency (`require_permission`,
     the FastAPI dependency that checks access)", "AEP-122 (resource paths)". Take it from something you read in
     this run (the code, a doc, the scout's facts, the glossary), never from a guess: you do not know it → skip.
     Later mentions keep the bare name.
   - The finding is wrong (the thing is introduced earlier in the file, it is a glossary term or a common programming
     term), or you do not know the answer → skip it.
   Rules for an edit: keep every id, number, code span, path, label and negation of the line, so add words and never
   delete them. An added number or limit word ("than", "within", "at most") must be copied from the same file. No new
   paragraph. Change no fact, no meaning and no other wording, and fix nothing the reader did not flag. Do all the
   edits in one message (several Edit calls).
4. `hitl-index prose guard <id> --json`. It compares each file with its snapshot. A file whose edits break a rule is
   restored from the snapshot (`restored: true`); leave it so.
5. Print the skill's chat lines: the output of `hitl-index chat plan|design <id>`, verbatim and nothing else
   (`Brief ready: …`, or `✅ recorded: <counts>` and `Round <n+1>: …`, or `… ready to approve …`). Say nothing about
   the findings or the guard.
