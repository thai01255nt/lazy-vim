<!-- audience: business -->
# Delta: Orders
> capability: orders | change: feat-order-status

## Purpose
What state an order is in.

## ADDED Requirements
### Requirement: ORD-R1 Order statuses
The system SHALL keep every order in exactly one of the statuses new, paid, shipped and cancelled.

#### Scenario: ORD-R1.S1 Status values
- GIVEN an order
- WHEN its possible statuses are listed
- THEN they are new, paid, shipped and cancelled

### Requirement: ORD-R2 Final statuses
The system SHALL treat an order that is shipped or cancelled as final: no other status follows it.

#### Scenario: ORD-R2.S1 Final statuses
- GIVEN the order statuses
- WHEN the final ones are listed
- THEN they are shipped and cancelled
