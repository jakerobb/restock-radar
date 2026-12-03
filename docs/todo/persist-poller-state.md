# Poller state lost on restart

The poller keeps `failures` and `alerted` (and the tech-specs "skip until
restart" set) only in memory. After every deploy or restart:

- an item that already alerted as failing alerts again once it fails
  `failure_alert_after` more times;
- an item that recovers never sends "is being checked again", because the
  alert that would pair with it was forgotten;
- tech-spec lookups that failed are retried at once.

## Fix

Store the failure count, alerted flag and last error per item in a small table
(or columns on `items`), loaded at startup. `/v1/debug/poller` can then show
failures that started before the restart.

## Static publish

No conflict; this is private server state.
