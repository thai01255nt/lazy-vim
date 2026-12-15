# Order status Tasks
← Change: feat-order-status
> status: approved

## ORD-T1 Order status values
- prio: P1 | risk: low | impl: agent | blocked-by: none | status: todo
**Why**: one list of statuses that later tasks build on (ORD-R1, ORD-R2)

### Acceptance criteria
- [ ] ORD-T1.AC1 (ORD-R1.S1) Given an order When its possible statuses are listed Then they are new, paid, shipped and cancelled, stored as "new", "paid", "shipped" and "cancelled"
- [ ] ORD-T1.AC2 (ORD-R2.S1) Given the order statuses When the final ones are listed Then they are shipped and cancelled

### Symbols
1. [ ] `OrderStatus` | new | `app/status.py` | impl: agent | creates file; the statuses an order goes through, stored as lower-case strings
2. [ ] `FINAL_STATUSES` | new | `app/status.py` | impl: agent | the statuses that end an order

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | new: a status is missing or stored under another value | example | spec | OrderStatus | test-author |
| AC2 | new: a final status is missing, or an open status counts as final | example | spec | FINAL_STATUSES | test-author |
