<!-- audience: business -->
# Order status
> change: feat-order-status | key: ORD | status: approved | created: 2026-12-01 | updated: 2026-12-01

## Why
Orders have no status yet, so support cannot tell a paid order from a shipped one.

## What changes
- Every order has one of four statuses.
- Shipped and cancelled orders are final.

## Capabilities
| capability | change | requirements |
|---|---|---|
| orders | new | +ORD-R1 +ORD-R2 |

## Artifacts
| artifact | decision | why |
|---|---|---|
| spec delta | included | always |
| design | skipped | a list of values, no new component |
| tasks | included | one task |
