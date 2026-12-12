<!-- audience: business -->

# Deactivate account

> change: feat-deactivate-account-with-grace-period | key: FDAG | status: approved | created: 2026-11-19 | updated:
> 2026-12-12 | before: feat-password-reset, feat-export-csv

## Why

x

## What changes

- y

## Capabilities

| capability | change | requirements |
| ---------- | ------ | ------------ |
| acct       | new    | +FDAG-R1     |

## Artifacts

| artifact | decision | why   |
| -------- | -------- | ----- |
| design   | skipped  | small |

## Deferred

- Export of the deactivated account's data to a downloadable archive that the user can request before the grace period
  ends and keep.

## Open questions

- [x] Should the grace period be configurable per tenant or fixed for everyone across all tenants for the first release?
      💡 Forced: fixed 30 days
