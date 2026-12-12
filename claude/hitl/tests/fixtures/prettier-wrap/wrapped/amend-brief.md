# Amend brief — feat-x · FX-A1

> change: feat-x | key: FX | kind: amend | amend: FX-A1 | from: N-1, N-2 | refs: FX-D2, FX-D3, FX-R3, FX-T1,
> Transport.**init**, Transport.request | transition: branch | skill: design | status: open | round: 1 | updated:
> 2026-12-12 next: answer the `>` lines, then run /hitl:design feat-x amend

## Round 1

Accept all recommendations of this round: > Y

### Q1 [D] Replace FX-D2 (one shared client) with a new decision?

FX-D2 says one shared client is passed into Transport. A check during FX-T1 found that the client keeps the cookies of
every answer. _Rec:_ Y — FX-D2 is superseded by a new decision: the transport owns its client and closes it.

>

### Q2 [D] How far has this change gone?

Options: 1 = only in this branch · 2 = merged, not released · 3 = released (stored data or clients use it). _Rec:_ 1 —
nothing is committed yet.

>

### Q3 [D] Where does the lock time come from?

The project keeps its settings in one class with defaults read from the environment, and no setting names a lock time
yet. Option 1: a new setting with a default of 15 minutes. Option 2: a constant in the sign-in service. _Assumed:_ the
lock time is the same for every account and does not change while the service runs. _Rec:_ Option 1, so an operator can
change it without a release.

>

## Close
