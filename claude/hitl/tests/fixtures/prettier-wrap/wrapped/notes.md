# Notes — feat-x

> Written by hitl-index (note add, note apply, /hitl:approve). Do not edit by hand.

## N-1 One client per transport

- kind: design
- refs: FX-D2 (Requests are sent with httpx in async form; one shared httpx client is passed into Transport through its
  constructor)
- status: applied
- from: user, during /hitl:review FX-T1 · 2026-12-11
- resolved: applied 2026-12-12 in FX-A1: FX-D2 contract, FX-D3 contract, FX-R3 scenario, FX-T1 symbols and acceptance
  criteria

A client shared with other code can hold a session token of another account.
