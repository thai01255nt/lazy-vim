<!-- audience: dev -->
# Design: Order lifecycle
> change: feat-order-lifecycle | status: draft | updated: 2026-10-27

## Context
- Orders are stored by the shop service (source: src/orders/)

## Architecture (C4)
```mermaid
C4Context
  title Orders — system context
  Person(customer, "Customer", "Buys products")
  System(shop, "Shop", "Takes orders")
  System_Ext(psp, "Payment provider", "Takes card payments")
  Rel(customer, shop, "Places orders")
  Rel(shop, psp, "Charges card", "HTTPS")
```

## Decisions
| id | decision | why | alternatives | cost if wrong | serves | status |
|----|----------|-----|--------------|---------------|--------|--------|
| ORD-D1 | Keep the order state in one column with a check constraint | simple, queryable | event log | slow audits | ORD-R1 | accepted |
| ORD-D2 | Event-sourced orders | full audit | state column | complexity | — | superseded by ORD-D1 |
| ORD-D3 | Cache order pages | speed | none | stale pages | — | proposed |

### ORD-D1 Order state in one column
- **Context and problem**: orders move through five states; support needs to query by state.
- **Decision drivers**: query by state; low complexity.
- **Considered options**: (1) state column + check constraint (2) event log (3) one table per state.
- **Decision outcome**: (1), because it meets both drivers with the existing database.
- **Consequences**: Good: one query per state. Bad: no history (accepted: audit log covers payments).
- **Confirmation**: a migration test rejects an unknown state.

## State machines
| from | event | guard | action | to |
|---|---|---|---|---|
| [*] | create | — | — | placed |
| placed | pay | — | — | paid |

## Contracts
- contracts/orders.openapi.yaml — public HTTP API
- contracts/order-events.asyncapi.yaml — order events
- contracts/order.schema.json — order payload
- contracts/cli.md — admin CLI

## Changelog
