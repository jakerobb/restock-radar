# Honour the store's `Retry-After`

When the store blocks or rate-limits us, `unistore` saves `Retry-After` in
`HTTPError.RetryAfter` (`src/internal/unistore/client.go`), but nothing reads
it. `Poller.Run` doubles its own backoff and ignores the store's request. The
parsing also handles only a number of seconds, not the HTTP-date form the
header can take.

## Fix

- Parse both forms (`http.ParseTime` for the date).
- Have `cycle` return the largest `RetryAfter` it saw, and make the next wait
  the longer of the backoff and that.
- Show it in `/v1/debug/poller`.

## Static publish

No conflict. It helps the "single, polite poller" premise the public site
depends on.
