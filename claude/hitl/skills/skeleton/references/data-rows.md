# Data rows (hitl skeleton)

A data row is a `### Symbols` row for a module constant, an enum, or a class or type without methods (dataclass,
TypedDict, pydantic model with fields only, TS interface / enum / type alias).

- Write the value, members or fields complete from the ACs and the spec; no `TODO(impl)` steps, no sentinel.
- What each member, field or constant means goes beside it, not in the class docstring (`tag-grammar.md` §2 "Class
  docstrings").
- Intent + `@task <T> @impl <row owner> @status skeleton @prio <n>` like any target.
- It counts as the task's code, so a task with only data needs no function: never invent one.
- `/hitl:approve <T> skeleton` locks its body (the implementer cannot edit it). Only when a value is truly unknown, a
  `TODO(impl): define …` line inside it leaves that part to the implementer.
- A Python module constant is indexed only when its name is UPPER_CASE or annotated `Final`; its intent and tags go in
  a string literal right after the assignment (else a `#` block directly above it).
- A TS plain `const` (not a function) is not indexed: it cannot be a `### Symbols` row.
- A class with methods is not a data row: it counts as the task's code only through its methods, so tag each method
  the task writes.

Warnings in step 5 (`hitl-index drift --task <T>`):
- `TASK_NO_SYMBOL`: nothing tagged counts as the task's code. Tag the methods the task writes, not only their class; a
  Python constant needs an UPPER_CASE or `Final` name.
- `DATA_CHANGED`: data locked by an earlier skeleton approval changed. Keep it when the change is meant and list it at
  the gate (the human re-approves with `/hitl:approve <T> skeleton <symbol>`), else restore the body.
