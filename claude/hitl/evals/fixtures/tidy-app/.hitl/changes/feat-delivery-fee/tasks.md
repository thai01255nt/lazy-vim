# Delivery fee Tasks
← Change: feat-delivery-fee
> status: approved

## DLV-T1 Delivery fees
- prio: P1 | risk: low | impl: agent | blocked-by: none | status: todo
**Why**: the shop charges delivery by weight and speed

### Acceptance criteria
- [ ] DLV-T1.AC1 Given an order of 2000 cents that weighs 1500 grams When standard delivery is priced Then it costs 400 cents
- [ ] DLV-T1.AC2 Given a fragile order of 3 items When its parcels are counted Then there are 3

### Symbols
1. [ ] `delivery_fee` | new | `app/delivery.py` | impl: agent | the delivery fee of an order
2. [ ] `parcel_count` | new | `app/delivery.py` | impl: agent | the parcels an order needs
3. [ ] `refund_share` | new | `app/delivery.py` | impl: agent | what goes back after a late delivery

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | none: covered by the shop's own checks | — | — | — | — |
| AC2 | none: covered by the shop's own checks | — | — | — | — |

## DLV-T2 Gift wrap
- prio: P2 | risk: low | impl: agent | blocked-by: none | status: todo
**Why**: gift wrap has its own price

### Acceptance criteria
- [ ] DLV-T2.AC1 Given an order with 2 wrapped items When the wrap is priced Then it costs 500 cents

### Symbols
1. [ ] `gift_wrap_fee` | new | `app/delivery.py` | impl: agent | the price of the gift wrap

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | none: covered by the shop's own checks | — | — | — | — |
