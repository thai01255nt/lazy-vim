<!-- hitl tasks brief (one per task set, rewritten each round). Read the list; change anything in Notes ("T3 risk
     high", "merge T4 into T2", "drop T5", "T2 before T1") or edit tasks.md directly (the next run reads your edits);
     then Y under "Approve?" and run the command in the `next:` line. Vietnamese works too: được / đồng ý / ừ.
     "## Tasks" is generated from tasks.md each round (`hitl-index tasks gate … --write`); edit tasks.md, not the list.
     A bullet under "Needs your eye" with a `>` line asks you something; "(needs its own Y)" = only a Y under it counts.
     The approval counts only when the set is still what this round showed; otherwise you get a new round that lists
     what changed. A Y typed in chat is not an answer; a question in chat gets a chat answer only (write it in Notes
     to have it answered here). Lines that start with → or _Disc:_ are Claude's. -->

# Tasks brief — {change-id | quick-<slug>}

> change: {change-id} | key: {KEY} | kind: tasks | set: — | status: open | round: 1 | updated: {YYYY-MM-DD}
> next: read the list, change anything in Notes (or edit tasks.md directly), then Y at the end and run /hitl:tasks {change-id | KEY}

<!-- A quick file: the meta line is `> quick: {slug} | key: {QKEY} | kind: tasks | set: — | status: open | round: 1 |
     updated: {YYYY-MM-DD}` (no change:), the file .hitl/tasks/quick-{slug}-brief.md, the command /hitl:tasks {QKEY}.
     Here, only when any: `_Changed since Round {n}:_ …` (round ≥ 2, update rounds), `_Update:_ {what}`, `_Warn:_ …`
     lines. Then `## Tasks ({N}) — in build order`: a table, one row per task (# · Task · Title · After · Prio ·
     Risk → lane · Owner · Tests · Why), written by `hitl-index tasks gate … --write`, never by hand. -->

<!-- Only when there is something (else no such section): `## Needs your eye`, then one bullet each, plain words:
- {KEY}-T5 is large (55 operations): Claude suggests one task, as they are identical wiring.
- {a finding that needs your choice, or Claude's doubt}? (a `>` line under a bullet that needs an answer)
  >
- Override: {KEY}-T3.AC2 `manual!: {check} — {reason}`? (needs its own Y)
  {KEY}-T3 has risk concurrency.
  >
-->

## Notes — change risk, order, prio, add/drop/merge tasks

>

## Approve? (needs its own Y)

>
