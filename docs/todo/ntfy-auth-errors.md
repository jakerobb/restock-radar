# ntfy auth errors drop notifications

`Ntfy.Send` (`src/internal/notify/ntfy.go`) returns a `PermanentError` for any
4xx except 408 and 429. `Poller.flush` then marks the event failed and moves
on. So if the ntfy token expires or is wrong, every notification is dropped for
good, one after another. The SigNoz "dropped notifications" alert fires, but
the events are gone by then.

## Fix

Treat 401 and 403 as temporary: they mean the configuration is wrong, not the
message. The event stays at the head of the queue, `pending_events` climbs, and
the existing pending-events alert covers it. Keep 400, 413 and similar as
permanent. Add a test for each class.

## Static publish

No conflict; notifications stay on the private server.
