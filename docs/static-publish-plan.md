# Public site via static snapshots: implementation plan

Status: built, December 2026. Every step of the
[implementation order](#implementation-order) is done: `src/internal/publish`,
the `publish:` config section, publishing from the server, its metrics and
alert, `restock-radar snapshot` for a local preview or a one-off publish to a
bucket, the R2 hosting (checked end to end with a preview bucket, see
[what the check found](#preview-check-december-2026)), the public UI build,
the installable web app with subscribing, and the docs in DESIGN.md and the
README. The site has been live at `restock-radar.dev` since December 2026 (see
[going live](#going-live-december-2026)), with alerts by web push. The current
design is in [DESIGN.md](../DESIGN.md#public-site); this plan keeps the
reasoning and what the checks measured.

Nothing in it is left to build. The store apps
([notifications phase 2](todo/plan-notifications.md#phase-2-store-apps-if-phase-1-falls-short))
would reuse the public build, and the bucket's CORS already allows them, but
they come only if the web app falls short.

## Decisions

- **Hosting: Cloudflare R2**, S3 API, with Cloudflare serving it on a custom
  domain: `restock-radar.dev`, registered with Cloudflare. The subscriber
  service shares it under `/api/` (see
  [accounts](todo/plan-accounts.md#where-it-runs-a-cloudflare-worker-with-d1)).
- **Excluded from the public snapshot:** override notes, source URLs and
  reasons, `created_by`/`updated_by`, and override history. Effective values
  (the published value beside an overridden one) are public.
- **Public redistribution is not a concern.** The site shows no Ubiquiti
  imagery, earns nothing, and helps customers buy the right products. This is
  settled; if it ever becomes commercial, revisit.
- **The public UI is an installable web app**, not only a read-only one: the
  catalogue is read from the snapshots, and subscribing goes to the
  subscriber service. It is phase 1 of
  [notifications](todo/plan-notifications.md#phase-1-installable-web-app-with-web-push).
- **Alerts don't go through the snapshot.** The home server matches events
  and sends pushes itself, so the snapshot carries nothing for delivery.

## Goal

Serve restock-radar to the public without exposing the home LAN and without
moving the database off it. The database and poller stay at home. After each
poll cycle (and after an override change) the server publishes a snapshot of
the read-only API as static JSON, plus the web UI, to S3-compatible object
storage behind a CDN. Public visitors never reach the LAN or the Go server;
what they subscribe to is stored by the subscriber service, which the home
server pulls from.

This keeps the DESIGN.md rule that the server is the single poller: public
traffic scales with the CDN, never with requests to the UniFi store.

## Why this fits the existing code

- The UI already works on whole-dataset snapshots (`getProducts`, `getDerived`,
  `getHistory`, `getStatus`) and searches and sorts client-side.
- SQLite, the poller and `dbcopy` backups are unchanged.
- Losing the bucket loses nothing: the next publish regenerates it.

## Scope

In: snapshot generation, upload, the public UI build (an installable web app
with subscribe controls), public-field allowlist, config, metrics, tests, and
hosting, including how `/api/` reaches the subscriber service.

Out (stays private, LAN only): `POST /v1/items`, `PUT`/`DELETE
/v1/overrides`, `GET /v1/overrides` (its notes and sources are private),
`GET /v1/overrides/history`, `PUT`/`DELETE /v1/specs/not-expected`,
`POST .../refresh`, `PUT`/`DELETE /v1/categories/{region}/{id}/pin`,
`GET /v1/debug/poller`, `/metrics`, `/health`, `/v1/me`.

Planned elsewhere: the subscriber service ([accounts](todo/plan-accounts.md)),
what can be subscribed to ([subscriptions](todo/plan-subscriptions.md)) and
sending ([notifications](todo/plan-notifications.md)).

## Design

### 1. Snapshot content

Each file is the same JSON the live handler returns today. The publisher calls
the existing handlers through `httptest.ResponseRecorder` with a synthetic
anonymous request, so the static output can't drift from the live API and the
SPA needs no new response shapes.

| File | Source | Notes |
| --- | --- | --- |
| `v1/products.json` | `GET /v1/products` | |
| `v1/derived.json` | `GET /v1/derived` | |
| `v1/specs/gaps.json` | `GET /v1/specs/gaps` | the plan page reads it |
| `v1/status.json` | `GET /v1/status` | |
| `v1/unifi-devices.json` | `GET /v1/unifi-devices` | the plan's UniFi import |
| `v1/history-{7,30,90,365}.json` | `GET /v1/history?days=` | the UI's windows |
| `v1/products/{region}/{slug}/specs.json` | `GET .../specs` | per product |
| `v1/meta.json` | new | `generated_at`, `last_poll`, snapshot id, schema |
| UI assets | `ui/dist` | content-hashed names, published once per release |

`specs/gaps.json` leaves out `created_by` for anonymous requests already.

`unifi-devices.json` comes from Ubiquiti's device list, which the server
fetches. When that fetch fails, the snapshot keeps the previous snapshot's
copy (or leaves the file out if there is none) rather than failing.

The history windows are fixed: the UI's picker offers only 7, 30, 90 and 365
days (`HISTORY_RANGES`), so each is one file and nothing needs mapping.

**Left out**, since nothing in the UI reads them: `/v1/variants` (the
largest response, 5.6 MB) and `/v1/events`. Either can be added if something
comes to need it.

Sizes on December 14, 2026 (3,479 products across the regions):

| File | Size | Gzipped |
| --- | --- | --- |
| `products.json` | 4.3 MB | 350 KB |
| `derived.json` | 3.6 MB | 97 KB |
| `history-7.json` | 297 KB | 29 KB |
| `history-30.json` | 680 KB | 61 KB |
| `history-90.json` | 730 KB | 65 KB |
| `history-365.json` | 785 KB | 69 KB |
| `unifi-devices.json` | 120 KB | 20 KB |
| `specs/gaps.json` | 83 KB | 7 KB |
| `status.json` | 24 KB | 3 KB |
| one product's `specs.json` | about 4 KB | about 1 KB |

The per-product spec files come to about 13 MB in all.

### 2. Atomicity: versioned prefix and a pointer

Single-object PUTs are atomic; sets of objects aren't. So:

1. Write the snapshot's manifest to `manifests/<snapshot-id>.json` (id = UTC
   timestamp to the millisecond, e.g. `20261214T153012.345Z`).
2. Write the data files it lists that aren't stored already, under
   `snap/<snapshot-id>/v1/...`, and the snapshot's index,
   `snap/<snapshot-id>/index.json`, which says which snapshot holds each file
   (`{"files":{"<holder-id>":["v1/products.json",...],...}}`).
3. Write `latest.json`
   (`{"schema":1,"snapshot":"<id>","generated_at":...,"index":"snap/<id>/index.json"}`)
   last.
4. The public UI reads `latest.json` first (short TTL, `max-age=30`), then the
   index it names, then each file from `snap/<holder-id>/<path>`
   (`immutable`, long TTL).
5. Prune snapshots older than the newest N after a successful publish.

The manifest goes first so that a publish that fails part way is still found
and pruned later: nothing it uploaded is left without a manifest listing it.
Readers get the index rather than the manifest because the manifest's two
hashes per product file would make it about 1 MB, new on every publish.

A reader mid-publish sees either the old pointer or the new one, never a mix.
Fallback if this proves heavy: overwrite fixed names with a short TTL and
accept brief skew between `products` and `derived`.

Hash-skip: keep the previous manifest (path to content hash). Files whose hash
is unchanged are not re-uploaded; the new snapshot's manifest lists them under
their existing keys. Per-product spec files use a signature as the change
signal, so an unchanged product's file isn't even made: `products.specs_hash`,
plus the product's title and category, its overrides (by content, since
`updated_at` has one-second resolution) and its derived row's version and
`derived_at`, which `specs_hash` alone doesn't cover. A change to the
allowlist's specs shape or to `publish.SchemaVersion` makes every file again.
This keeps most publishes down to a handful of small objects.

Because a manifest can point at objects an older snapshot uploaded, pruning
deletes only the keys that no kept manifest lists. It lists only the small
`manifests/` prefix, never the whole bucket, and deletes a dropped manifest
last, so a prune that fails part way is finished by the next one.

### 3. Public-field allowlist (the real security work)

A snapshot is public by definition, so build it from an allowlist, not by
redacting the private view.

- The publisher runs requests as an anonymous principal and then passes each
  document through a typed export step that copies only listed fields.
- Override notes, source URLs and reasons, `created_by`/`updated_by`, and
  override history are excluded (decided). Effective values (published value
  beside the overridden one) are public.
- A test asserts that no snapshot contains email addresses, actor names, or
  keys outside the allowlist, so adding a field to a handler can't leak it.
  Another fails when a handler returns a field that is neither on the
  allowlist nor named private, so each new field is a decision.
- An effective spec entry's `note` stays public: it is the footnote shown with
  the entry, and an override's note replaces the store's footnote there. Only
  the override record's own `note` is left out.
- The publisher also asks `/v1/me` first and refuses to publish if the handler
  grants any permission, so a handler built in `open` mode can't be published
  by mistake (`api.Server.Anonymous()` gives the right one).

### 4. Publisher package: `internal/publish`

- `Publisher` with `Publish(ctx)`: build the snapshot in memory (only changed
  files are held), diff against the last manifest, upload changed objects,
  write the pointer, prune. It returns counts (files, uploaded, reused, specs
  made, pruned) for the metrics of step 4.
- Storage behind a small interface (`Put`, `Get`, `Delete`, `List`; `Get`
  reads the pointer and previous manifests) with an
  S3-compatible implementation (minio-go, path-style addressing, single-part
  uploads) and a filesystem implementation for tests and local preview.
  Changed objects are uploaded eight at a time; the manifest still goes first
  and the pointer after every object.
- Triggers (`publish.Runner`): after a completed poll cycle; after a hot pass
  that read a changed page; after a product is added or refreshed; after an
  override is set or removed; after a product is marked or unmarked as having
  no specs to expect; after a category is pinned or unpinned. Every trigger waits 5 seconds for more (a burst of override
  edits is one publish), triggers that come meanwhile or during a publish are
  coalesced into one more, and publishes start at most once a minute. At
  startup, a publish is due if the last one (`latest.json`'s `generated_at`)
  is older than the poll interval, or if another build made it (its web UI,
  schema or allowlist isn't this binary's), so a new UI goes out without
  waiting for a poll. Nothing is published until the poller knows when it
  last finished a cycle, since before then `status.json` would say it has
  never polled. It keeps that in the database, so after a restart it knows
  at once.
- Failure handling follows `dbcopy`: log, retry after 1 minute, doubling to
  15, never block the poller (triggers don't wait). A failed publish leaves
  the old snapshot serving. One publish may take 10 minutes before it is
  abandoned.
- Credentials come from env interpolation like the existing config; use a
  bucket-scoped key with write access only to that bucket.

The deployment polls every 5 minutes, so about 300 publishes a day, more with
hot passes. At about ten changed objects each, that is roughly 3,000 writes a
day, 90,000 a month, inside R2's free million. The first publish writes every
spec file, about 3,500 objects, once.

### 5. Config

New `publish:` section: `enabled`, `endpoint` (the S3 API's URL without the
bucket), `region` (default `auto`, R2's), `bucket`, `prefix` (a folder in the
bucket, empty for its root), `keep_snapshots` (default 10),
`public_base_url` (only logged for now), and `access_key_id` and
`secret_access_key`, given as `${ENV}` references. `endpoint`, `bucket`,
`public_base_url` and the keys are interpolated. Validation refuses
`enabled: true` with anything missing, so a publish that can't work stops the
service at start rather than failing on every poll; a disabled section isn't
checked.

`restock-radar snapshot --to-bucket` publishes once to the configured bucket,
enabled or not, for trying a preview bucket in step 5. It must not share a
bucket and prefix with a running server: each would prune the other's
snapshots.

### 6. Public UI build

Built (step 6, and the installable app and subscribing in step 7):

- `npm run build:public` (Vite's mode `public`, tested as `PUBLIC` in
  `ui/src/api/site.ts`) is a second build of the same UI. Its API client
  (`ui/src/api/snapshot.ts`) answers each read from the snapshot: it reads
  `latest.json`, then the index it names, then each file from the snapshot
  the index says holds it. Every page reads from one snapshot at a time, so
  they agree; every 30 seconds while the page is in view it looks for a newer
  one, and on finding it reads everything again. A file gone from a pruned
  snapshot moves the page to the newest one too. Nothing else is read again,
  since a snapshot never changes.
- Owner controls are hidden by permission, as on the LAN for somebody who
  may do nothing: the public build answers `/v1/me` itself with no
  permissions, and refuses anything but a read. That hides add item,
  refresh, the override editor and its history, "no specs expected" and
  pinning categories;
  the status page's Spec overrides tab is left out by name, since it lists
  every override to anyone.
- Freshness: the products page's "Last synced" already comes from
  `products.json`'s `last_sync`, which says how old the data is, so the
  public build shows it as the LAN one does rather than reading `meta.json`.
- The server publishes the build with every snapshot, at the bucket's root
  (`Options.Site` in `internal/publish`): `assets/` with
  `public, max-age=31536000, immutable`, uploaded once each, and the rest
  (`index.html`, `favicon.svg`) with `no-cache`, written every time and after
  the assets they name. An old build's assets stay while a kept snapshot
  lists them, so a page loaded from it still works. The Dockerfile builds it
  and the Go build embeds it beside the LAN build; a binary without it leaves
  the site already published as it is.
- **Installable:** a web app manifest and icons, and a service worker at
  `/sw.js` that shows pushes and opens an alert's link when tapped (its
  "Change alerts" action opens the Alerts page). They live in `ui/pwa/`;
  Vite's public mode adds them at the build's root and links the manifest
  from `index.html`, and the publisher sends them `no-cache` with the rest of
  the root. Offline use isn't a goal: the data is large and changes every few
  minutes.
- **New builds:** an open page checks `index.html` for a newer build every
  five minutes and when brought back to the front, and offers a reload when it
  finds one (`NewBuildNotice`). The LAN build does the same.
- **On iOS** web push works only once the site is added to the home screen,
  so before subscribing, Safari on iOS shows how to add it.
- **Subscribing:** "Get alerts" on the product page, for the product or one
  variant, in the page's store or any store, choosing events and how big a
  price drop counts. The Alerts page lists subscriptions (change, pause,
  remove, remove all), the devices alerts go to, the recovery link and its QR
  code, a new link, and "delete everything". All of it calls `/api/` with the
  subscriber ID ([accounts](todo/plan-accounts.md)), kept in the browser's
  storage; opening a recovery link offers to use its alerts on that device.
  The first subscription registers the ID behind a Turnstile check (the
  site's CSP allows `challenges.cloudflare.com` for it). The VAPID public key
  is built in. On each visit, a device with permission and an ID sends its
  push subscription again, so a renewed one reaches the service.
- **Trying it locally:** `npm run dev:public` in `ui/` serves the public build
  with the live site's snapshot and `/api/` sent to `npm run dev` in `worker/`
  (Turnstile's test keys pass every check). Push itself needs a real browser
  with a push service.
- **The store apps**, if notifications phase 2 is ever built, would bundle
  this same build. There the data would come from `https://restock-radar.dev` by absolute URL, not the
  page's own origin.
- The LAN build is unchanged and keeps the full API.

### 7. Hosting

Cloudflare R2, public through `restock-radar.dev`.

- **Cost** (from Cloudflare's pricing docs, checked December 2026; recheck
  before launch): the monthly free tier is 10 GB-month of storage, 1M Class A
  operations (writes, lists) and 10M Class B (reads). Beyond it, Class A is
  $4.50 per million and Class B $0.36. Storage is $0.015 per GB-month, rising
  to $0.0185: new pay-as-you-go subscriptions from January 1, 2027 pay the new
  price from the start, existing ones from March 15, 2027. Egress is free, and
  so are deletes. This workload stays inside the free tier. Measured in
  step 5, a full snapshot is 44 MB in 3,507 objects, and a publish adds
  about 7 MB (products, histories, status) in about ten writes. So keeping
  ten snapshots is well under 1 GB, and publishing after every five-minute
  poll is about 90,000 writes a month. Reads are served from Cloudflare's
  cache.
- **Avoid `ListObjects`** (Class A): track objects with the manifest instead
  of listing the bucket, and use deletes (free) for pruning.
- **S3 client config:** endpoint
  `https://<account-id>.r2.cloudflarestorage.com`, region `auto`, path-style
  where the SDK needs it. The R2 token is an Account API token with object
  read/write on the two buckets (`restock-radar` and
  `restock-radar-preview`) and nothing else, limited to the home IP address.
- **Deployment** (in the homelab repo):
  - Keep the R2 token in 1Password, and add an `ExternalSecret` on the
    `onepassword` store in `manifests/external-secrets-config/` that makes a
    Secret in the `restock-radar` namespace.
  - Set `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` from that Secret in
    `manifests/restock-radar/deployment.yaml`.
  - Add a `publish:` block to `manifests/restock-radar/config.yaml`: the
    endpoint with the account id, the bucket, and the keys as
    `${R2_ACCESS_KEY_ID}` and `${R2_SECRET_ACCESS_KEY}`.
  - The network policy needs no change: the pod may already reach public
    addresses on 443.
  - To try a preview bucket, point the block at it with `enabled: false` and
    run `restock-radar snapshot --to-bucket` in the pod. When the end-to-end
    check passes, point it at the real bucket and set `enabled: true`.
- **Serving:** attach `restock-radar.dev` to the bucket as a custom domain
  (not the `r2.dev` URL, which is for development, rate limited and never
  cached).
- **Pages need a rewrite.** The UI's pages have real paths (`/p/us/<slug>`,
  `/plan`, `/compare/...`), and R2 serves only objects, not even `/`. A URL
  rewrite (a Transform Rule) gives `/index.html` for any path without a file
  extension outside `/api/`, the same rule the LAN server's `webui` handler
  follows, so a shared link or a reload opens the page. It's free and runs
  before the cache, so every page shares the one `index.html`.
- **Caching needs a Cache Rule.** Cloudflare caches by file extension and
  doesn't cache JSON or HTML by default. A Cache Rule makes everything on the
  hostname except `/api/*` eligible, honouring each object's own
  `Cache-Control`:
  - `latest.json`: `public, max-age=30`. If the pointer needs to be fresher
    than that, purge that one URL after publishing.
  - Everything under `snap/<id>/`, and hashed UI assets:
    `public, max-age=31536000, immutable`.
  - `index.html`, `sw.js` and the manifest: `no-cache`, so a release reaches
    people at once.
- **`/api/` goes to the Worker** through a Worker route on
  `restock-radar.dev/api/*`. Cloudflare documents routes taking precedence
  over a Worker's own custom domain on the same hostname, but says nothing of
  an R2 custom domain, so step 5 tested it: a route on
  `preview.restock-radar.dev/api/*` answers in front of the bucket's custom
  domain, and the rest of the hostname still comes from R2. So the
  subscriber service shares the site's origin, with no CORS and no extra
  `connect-src`. Don't serve the whole site through the Worker: every page
  and data file would count against its 100,000 requests a day on the Free
  plan.
- **Headers:** the live server sets CSP and the other security headers in
  `securityHeaders`; there's no Go middleware in front of static files, so
  set equivalent response headers with a Transform Rule on the domain. The
  CSP adds `worker-src 'self'` and `manifest-src 'self'` for the web app.
- **Compression:** the data files compress well (see the sizes above), and
  R2 stores bytes as they are. Cloudflare compresses `application/json` on
  the way to visitors, by `Accept-Encoding` (Zstandard by default on the Free
  plan, also Brotli and gzip), and step 5 confirmed it: the objects are
  stored uncompressed and arrive as `zstd` or `gzip` by the request's
  `Accept-Encoding`, so pre-compressed objects aren't needed. The Go
  server's own gzip (`internal/api/encoding.go`) applies only to the LAN UI
  and doesn't reach the snapshot, which is built from uncompressed handler
  output.
- **CORS:** the web app shares its origin with the data and needs none. The
  store apps fetch the data from their own origins (`capacitor://localhost`,
  `https://localhost`), so the bucket's CORS policy allows `GET` from those.

#### Preview check (December 2026)

The hosting is the homelab repo's
`terraform/cloudflare/restock-radar-dev.tf`: both buckets, the Cache Rule,
the header Transform Rule, CORS, and (until going live) a probe Worker on
`preview.restock-radar.dev/api/*`. Only `preview.restock-radar.dev` was
attached for the check; the apex was attached after step 6. With the
deployment's `publish:` block pointed at `restock-radar-preview` and still
disabled, two runs of `restock-radar snapshot --to-bucket` in the pod showed:

- **First publish to an empty bucket:** 3,507 objects, 44 MB, about two
  minutes at one CPU core, nearly all of it building the 3,496 product spec
  files. The pod's memory peaked at about 110 MiB, counting the server
  itself, under the 256 MiB limit the deployment now has (128 MiB would
  have been tight).
- **Second publish, five minutes later:** five seconds, 8 objects written
  (7 MB), 3,499 reused. `products.json` (4.3 MB) and the four history files
  (2.5 MB together) change on every publish, since each variant carries its
  last check.
- **Caching:** `latest.json` has `public, max-age=30`; everything under
  `snap/` has `public, max-age=31536000, immutable` and is a `HIT` on the
  second request. R2's 404 page has no `Cache-Control`, and Cloudflare kept
  it for a few minutes, so a request for `latest.json` before a bucket's
  first publish keeps answering 404 for a little while after it.
- **Headers:** the CSP and the other security headers are on every response,
  including Cloudflare's own error pages. `Cross-Origin-Resource-Policy:
  same-origin` doesn't affect the store apps' `fetch` calls, which are CORS
  requests, but would block them from loading these files without CORS, as
  an `<img>` does.
- **CORS:** both app origins get `Access-Control-Allow-Origin` and a 204 for
  a preflight; any other origin gets none.
- **Worker route:** `/api/probe` answered from the Worker, as described
  above.

#### Going live (December 2026)

With the public UI built, the homelab repo pointed the deployment's
`publish:` block at the `restock-radar` bucket with `enabled: true` and
`https://restock-radar.dev` as its public URL, attached the apex to that
bucket, removed the probe Worker, and detached `preview.restock-radar.dev`.
The preview bucket is kept, but no hostname serves it, so it can't show an
ever older copy of the data. The Cache Rule, page rewrite and header rule
already covered every hostname and didn't change.

- **Timing:** the Terraform apply attached the domain about a minute after
  the merge. The pod restarted with the new config about three minutes after
  that, when Argo CD next synced, and published once its first poll cycle
  finished. Visitors got R2's 404 page until then, about a quarter of an
  hour after the merge.
- **First publish to the empty bucket:** 3,512 objects (the 3,507 data files
  and the UI's 5), 45 MB, in 258 seconds. That's about twice the preview's
  two minutes; the cause wasn't tracked down. About 2.5 minutes went to
  building the 3,496 spec files at one CPU core, and about 1.7 to waiting on
  uploads. Memory peaked at 127 MiB, under the 256 MiB limit. A hot pass a
  few seconds later wrote 10 objects and reused 3,502, in 3.4 seconds.
- **Checked afterwards:** pages and product links open, caching and headers
  match the preview, CORS answers only the app origins, the browser makes no
  requests to `/v1` or other origins and shows no owner controls, and
  `restock_radar_last_publish_timestamp_seconds` advances with each poll.
- **Every page shares one cached `index.html`,** because the rewrite runs
  before the cache. A request before the first publish caches R2's 404 for a
  few minutes, and every page shows it until that expires.

### 8. Observability

Built (step 4). Metrics, only while publishing is enabled, like the backup
ones: `restock_radar_last_publish_timestamp_seconds` (process start time until
the first success, so a publisher that never succeeds still ages),
`restock_radar_publishes_total{result}` (`ok`, `error`),
`restock_radar_publish_uploaded_objects_total` and `_bytes_total` (failed
publishes included, since their writes still count against R2's Class A
operations), and `restock_radar_publish_duration_seconds` as a summary
(`_sum`, `_count`). They are kept by the Runner's `OnDone` hook.

The alert, "Restock Radar publish stale", fires after an hour with no
successful publish: `publish_stale` in the homelab repo's
`terraform/signoz/alert-restock-radar.tf`, beside the fetch and backup rules.
Like the backup rule it doesn't fire on absent data, since the metric exists
only with publishing on. A server that has never finished a poll cycle
publishes nothing, so a new deployment whose poller can't reach the store
trips this as well as "Restock Radar stalled"; after a restart it publishes
from the cycle recorded in the database.

## Implementation order

1. `internal/publish`: filesystem storage, handler-driven snapshot builder,
   manifest and hash-skip. Tests: output equals live handler output; unchanged
   data uploads nothing; pointer written last; pruning keeps shared objects.
2. Allowlist export step and the leak test.
3. S3 storage implementation; config section and validation; wire into
   `cmd/main.go` after poll cycles, hot passes and override changes.
4. Metrics and alert rule.
5. Hosting: bucket, custom domain, Cache Rule, headers, compression, CORS;
   the token, environment and `publish:` block in the deployment;
   end-to-end check with a preview bucket before pointing real DNS at it.
   Test a Worker route on `/api/*` in front of the R2 custom domain here, so
   the subscriber service knows its address before it is built.
6. Public UI build: data from the snapshot, owner controls hidden, freshness
   shown; published with the data, and the rewrite that serves its pages.
   The site can go live read-only at this point, and did in December 2026.
7. Installable web app and subscribe controls, once the subscriber service
   and the home server's push sender exist. Built, December 2026.
8. Docs: DESIGN.md section and update README/ops notes. Done: DESIGN.md's
   Public site, the README's Public site, and a row in the debug skill.

All eight are built.

## Risks and open questions

- **Ubiquiti tolerance** stays the open question in DESIGN.md, but the static
  tier doesn't worsen it: only the one poller ever calls the store, however
  many people visit.
- **Freshness.** Visitors see data up to poll interval + publish time + CDN
  TTL old. Keep the pointer TTL short and show the timestamp. Alerts don't
  wait for it: the home server sends them as it finds the change.
- **Object count.** About 3,500 per-product spec files; hash-skip keeps
  writes low after the first publish, but pruning must page through
  manifests, not list the bucket.
- **History file size.** The history files carry only the variants that
  changed in their window (the UI draws the rest from `products.json`, which
  comes from the same snapshot, so the two always agree). They are small
  today, but they change on every publish, since each variant carries its
  last check, and the 365-day one grows with events.
- **R2's storage price** rises in 2027 (see Hosting); at this size it stays
  inside the free tier either way.
