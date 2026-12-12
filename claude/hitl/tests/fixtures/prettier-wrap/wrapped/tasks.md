# Tasks — feat-x

## FX-T1 Send one request with the session token

- prio: P0 | risk: high (security, public-api) | impl: agent | blocked-by: none | amend: FX-A1 | kind: switch | status:
  done

**Why**: Every operation sends one request through the transport; the session token travels only in the Cookie header
(FX-D2).

### Acceptance criteria

- [x] FX-T1.AC1 (FX-R2.S1) Given a caller calls a raw function with input that fits its request type When the call ends
      Then the server has received exactly one request
- [ ] FX-T1.AC2 (FX-R3.S2) Given an operation that needs a sign-in When it is called with an empty session token Then
      nothing is sent

### Symbols

1. [x] `Transport.request` | new | `src/brain/transport.py` | impl: agent | creates file; builds the one request, sends
       it with the shared client, hands the raw answer on
2. [ ] `Transport.__init__` | new | `src/brain/transport.py` | impl: agent | takes the shared client, base address and
       time limit

### Test plan

| AC  | Test                          |
| --- | ----------------------------- |
| AC1 | unit: tests/test_transport.py |
| AC2 | unit: tests/test_transport.py |
