# Compression and conditional requests

The JSON API sends everything uncompressed, even when the browser asks for
gzip. Live sizes (December 2026): `/v1/products` 4.2 MB, `/v1/derived` 3.0 MB,
`/v1/history` 1.7 MB. `/v1/products` also sends `Cache-Control: no-store` and
no `ETag`, so the UI's 30-second refetch downloads all 4.2 MB again even when
nothing has changed.

## Fix

- Gzip JSON responses when the request accepts it (a small middleware in
  `internal/api`; the payloads are repetitive and should shrink severalfold).
- Send an `ETag` (a hash of the body) on the large read endpoints and answer
  `If-None-Match` with 304.

## Static publish

**Mostly superseded for the public site.** There the CDN serves the files:
compression and caching are the CDN's job (Cloudflare compresses JSON itself,
or the publisher can upload gzip-encoded objects), and the snapshot pointer
replaces ETags. What's left is the LAN UI talking to the Go server, which is
one user on a fast network. Do the gzip part if the LAN UI feels slow; skip the
ETag part. Make sure the publish work covers compression (the plan lists it as
a risk under "History file size").
