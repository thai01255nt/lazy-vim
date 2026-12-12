# Design: Deactivate account

> change: feat-deactivate-account-with-grace-period-and-reactivation-window-for-users | status: approved | updated:
> 2026-12-12

## Decisions

| id      | decision    | why  | alternatives | cost if wrong | serves  | status   |
| ------- | ----------- | ---- | ------------ | ------------- | ------- | -------- |
| FDAG-D1 | soft delete | keep | hard         | low           | FDAG-R1 | accepted |

## Contracts

- contracts/deactivate-account-api.md — the HTTP boundary between the account service and the web client including the
  grace period
