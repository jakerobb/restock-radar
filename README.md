# restock-radar

A small Go service that watches products on the [UniFi store](https://store.ui.com)
and sends push alerts when stock or price changes. Its owner hears through an
[ntfy](https://ntfy.sh) topic when something is wrong or new to it.

It reads the JSON the store's Next.js frontend already serves
(`/_next/data/...`), so it needs no browser. See [DESIGN.md](DESIGN.md).

It can also publish a read-only copy of its data and web UI as static files to
an S3-compatible bucket; that's the public site at
[restock-radar.dev](https://restock-radar.dev). See [Public site](#public-site).
Visitors there can subscribe to products, and the service sends them web push
alerts. See [Push alerts](#push-alerts).

## Run

```sh
cd src
CONFIG_PATH=../config.example.yaml go run ./cmd
```

Copy [config.example.yaml](config.example.yaml) and edit the ntfy settings and
item list. Items are product slugs from store URLs
(`store.ui.com/us/en/.../products/<slug>`).

The first poll records a baseline and sends nothing. After that you get a
notification for each stock status change and each price change.

Products in the same store category as an item you watch are discovered
automatically: they're tracked from then on, and you're notified ("New
product!") when one first appears. Products already listed the first time a
category is read are tracked silently. Discovered products don't count toward `max_items`.

Once a day each region is also asked what categories it has, so ones you watch nothing in are tracked too.
So are the collections its home page links to that the store files in no category (apparel), each read
like a category of its own. The first such pass is silent. After it, you're notified of a new category,
subcategory or collection, and of the products in it. You're alerted if the store stops giving the list.

Products the store sells with another (a gateway's SSDs) are tracked too, from the category page, and the plan offers them on the product's row.

Each cycle also fetches up to five products that have never been read from their own product page, to learn the store's grouping for them (category pages don't carry it). A large catalog fills in over a day or two.

Some products the store sells are on none of its category pages. Each cycle tries the pages of up to five that a region's home page links to or another region sells, and tracks those the region sells, in stock or not. It leaves alone what the store has tagged to be kept off that region's pages, which is nearly all old models. The first look through a region is silent and takes a few days; after it, you're notified of new ones. What wasn't there is tried again after a week. See [DESIGN.md](DESIGN.md#behaviour).

Every configured region is asked about every category any region has, so each region's own catalog is tracked without listing its products. A category a region has no page for is asked about again after a day. An alert names its region (`[EU]`, `[US]`) when the subscription it is for covers more than one: any region, or a plan with lines in several.

A region's `poll_every` (e.g. `1h`) rolls it: instead of reading the whole region each cycle, each cycle reads the share that has waited longest (with a 5-minute `poll_interval` and `poll_every: 1h`, a twelfth of its category pages). Left out, a region is read every cycle. After a restart a rolling region simply starts over from its least-recently-read pages.

Between passes, once a minute, the category pages of products that sold out in the last day or reached their published restock date are read again (the 10 with the most such products, in any region), so a restock that lasts only minutes still gets a notification. Each is a conditional request, which costs the store an empty 304 when nothing changed. See [DESIGN.md](DESIGN.md#behaviour).

The plan page's "Add to UniFi cart" fills your cart at the store from the plan, with a bookmarklet you drag to your bookmarks bar once and click on a store page; see [DESIGN.md](DESIGN.md).

The web UI can filter by any of the store's product tags (`black-friday`, `feature:color-black`, ...). Choosing several shows products that have all of them.

## Container

```sh
docker run -v /path/to/config.yaml:/etc/restock-radar/config.yaml:ro \
           -v restock-data:/data -p 8080:8080 jakerobb/restock-radar
```

The image is `FROM scratch` and runs as UID 65532, so `/data` must be writable
by that user (in Kubernetes, `fsGroup: 65532`). Run a single replica.

## Configuration

| Key | Default | |
|-----|---------|--|
| `poll_interval` | `20m` | time between passes over the watch list |
| `poll_jitter` | `1m` | each wait is `poll_interval` ± this |
| `request_delay` | `2s` | average pause between products in a pass |
| `http_port` | `8080` | |
| `db_path` | `/data/restock-radar.db` | |
| `user_agent` | `restock-radar (+...)` | |
| `failure_alert_after` | `3` | consecutive failures before an alert |
| `max_items` | `200` | cap on the watch list; adding past it is refused |
| `backup_dir` | | where to copy the database; empty turns backups off |
| `backup_interval`, `backup_keep` | `24h`, `14` | how often, and how many copies to keep |
| `ntfy.url`, `ntfy.topic`, `ntfy.token` | | `${ENV_VAR}` is expanded |
| `publish.*` | off | publish a public snapshot of the read API to an S3-compatible bucket; see [Public site](#public-site) and [`config.example.yaml`](config.example.yaml) |
| `push.*` | off | send public subscribers their alerts as web push; see [Push alerts](#push-alerts) |
| `regions[]` | US | `id`, optional `poll_every` (see below), and for a region the store doesn't list, `base_url` and `path` (e.g. `us/en`). Built in: `us`, `ca`, `eu`, `uk`, `jp`, `br`, `tw`, `sg`, `in`, `me` (the United Arab Emirates), `za`, `cn`, `mx`; a bare `{id: eu}` is enough |
| `items[]` | | `slug`, optional `region`; may be empty if you add products in the UI |
| `offline` | `false` | never contact anything outside: no polling, refreshing or adding products, and the watch list stays as the database has it rather than following `items[]`. For a copy of the database beside the real server; refused with `publish` or `push` on, and `ntfy` isn't needed. See [PR previews](docs/pr-previews.md) |

The config is read from `CONFIG_PATH`, else `/etc/restock-radar/config.yaml`.
`LOG_LEVEL=debug` turns on debug logging.

## Web UI

The server's root (`/`) is a React app (source in [ui/](ui/)). Its home page is
one search box, focused so you can start typing: matching products are listed
as you type (by name, slug, SKU or store category); click one, or use the
arrows and Enter, to open its page. "Advanced search" under the box goes to the
catalog with whatever has been typed already in its search. Below that, "What's new" lists the eight latest
things of the last week that still hold: products found new to the store (those
that sent a "New product!" alert, in stock or not), launches and restocks still in stock,
sales and price drops the price hasn't gone back up from, and pre-orders still
open, each product once at its latest (a store collection's colours and sizes
count once), with the price and when it happened. "See all" opens the Events page.

The catalog (`/catalog`) lists every tracked
product (or those its search finds, which is kept in the address as `?q=`, so it can be linked to) with its variants grouped underneath, each variant's stock status and
price (struck-through regular price when discounted), and the time of the last
sync. Under each product, a chart per variant shows the last 30 days: price as
a line, stock status as the background (green in stock, red sold out, yellow
coming soon, white where nothing was observed). A form at the top adds a product by slug (`ucg-fiber`, case-insensitive)
or by pasting its store URL. The product is checked against the live store
first, so a typo is rejected with a message instead of being saved.

On every other page the same search is in the top bar (a magnifying glass on narrow screens). Wherever products are searched for (here, the compare and plan pages' "add" boxes, and the equipment for the finder's "a rack that holds" requirement), each match shows its price (its cheapest variant in stock, else its cheapest) and whether it is in stock.

A dropdown at the top (with the store's flags) picks which region's products the site shows, and appears when more than one region is tracked. It starts at the region your browser's language points to (`en-GB` is the UK, `de-DE` Europe, `ja` Japan, ...) and remembers what you choose in the browser. Lists, the finder, compare and the plan's "add" searches follow it; a product page link or a plan keeps whatever regions it already names.

On the plan page, "Convert to another region" remakes the plan from another store's products, matching each line to the store's product (by its id or slug, and for the few the store sells separately in each region, such as `ups-tower-us` and `ups-tower-eu`, by the slug without its region, then the title) and its variant by SKU (a region's own SKU, such as `UNAS-2-B-EU` for `UNAS-2-B`, counts, and where a store lists several, such as an EU and a UK plug, the one made for that region), then by name. It lists what that store doesn't sell and opens the result in a new tab as a shared plan, priced in that store's currency, so your own plan stays as it is and the two can be compared.

"Import from UniFi" makes a new plan from the equipment a UniFi console already has. Give it a support file (Settings, System, Support File; the one with only UniFi Network in it is quickest) or a UniFi Network backup (`.unf`) and it lists the devices it found as products of the store you are viewing, with the quantity of each, at today's prices; tick or untick what to include and it makes a new plan. The file is read in your browser and isn't uploaded: only each device's model is kept, never its address, serial, name or any password or key in it, and the only request made is for Ubiquiti's public list of device codes (`GET /v1/unifi-devices`) that tells the model codes apart. Devices the store doesn't list, or that can't be identified, are named so you can add them yourself. A UniFi OS backup (`.unifi`) of the whole console can't be read.

Other pages (client-side routes; the server falls back to `index.html` for them):

| Path | What |
|---|---|
| `/p/{region}/{slug}` | One product: variants and history, what is derived from its specification (ports, PoE, radios, rack, size), alternatives with similar specs (what costs less, or, when it can't be bought, what is in stock) and where each differs, and the full specification with any overrides shown beside the published value. A "Refresh from store" button reads the product from the store now |
| `/find` | The product finder: pick a type, add requirements ("a 10 GbE port with PoE+++ out", "a 6 GHz radio", "PoE budget ≥ 200 W", or a rack that holds some products, other equipment by its size, and room to spare), see matching products with current price and stock, sortable. Products whose specs don't say enough go under "Can't tell" instead of being dropped. The whole search is in the URL, so it can be bookmarked or shared. Columns include price per PoE watt, per port, per Gbps and per ft² of coverage, and up to ten products can be ticked for comparison |
| `/compare` | Up to ten products side by side: price, sale and latest price change, stock, price per unit, performance and power, ports, each Wi-Fi band's TX power, antenna gain, data rate and streams, and size, with the best number marked, then everything else in the published specification (a camera's sensor, lens, field of view and so on), by the store's sections, and an option to show only the differences. The comparison is kept in the browser (and can be cleared in one go) and counted in the nav bar, and shared by link (`/compare/…`), which opens read-only until you keep it |
| `/plan` | The build plan: the products you intend to use, each with a variant and quantity, live prices, a total and whether it is all in stock. It checks PoE power, ports, rack space, NVR storage and controllers from the derived specs, draws the result as a topology, and suggests products that fix what falls short. Plans are kept in the browser and shared by link; nothing is bought here. See [docs/build-plan.md](docs/build-plan.md) |
| `/status` | Collection status in four tabs (Stats, Products without tech specs, Parser issues, Spec overrides), and a fifth, Tools, for admins, with a button that [backs up the database](#backups) now. Stats has a row for each region: what it holds, how often it is read, and how fresh it is, and (not on the public site) how many watches subscribers have and how many are new in the last 24 hours, by region; the second tab lists the products with no usable tech specs (those marked as having none to expect in a list of their own below the rest), and the third lists the products whose specs the parsers couldn't read, or read two ways that disagree (the same issues `/v1/derived` carries); the last tab lists every spec override by product, the official value beside the override, and lets an editor add, change or remove one |
| `/events` | Everything of the last 30 days, newest first and by day: new products, launches, restocks, sales, price drops, price increases (a sale ending is one) and pre-orders opening, every time each happened (several variants of a product, or a store collection's colours and sizes, doing the same at the same moment count once). What no longer holds (a restock that sold out again, a dropped price that went back to what it was or higher, a raised one that came back down) is left out unless a checkbox asks for it, and is then dimmed and says so. A price that went only partly back stays, with what it is now. Buttons pick the kinds shown. Both choices are kept in the URL (`?show=sale,drop&over=true`) |
| `/recommendations` | Recommended setups for people getting started: each one's products with their price and stock in the chosen region, and a button that adds the whole set to the plan. A selector switches between the Network, Protect and Both sets (`?list=protect`, `?list=both`). The sets are in `ui/src/data/recommendations.json` |
| `/about` | About the project, linked from the header, in three tabs with their own addresses: the FAQ (`/about`), the privacy policy (`/about/privacy`, also at `/privacy`) and contact details (`/about/contact`). Static text in `ui/src/components/about/` |

The finder filters in the browser: it fetches `/v1/derived` and `/v1/products`
once and matches locally (`ui/src/lib/requirements.ts`). The plan for what
comes next is in [docs/todo/ui-roadmap.md](docs/todo/ui-roadmap.md).

There is no login of its own: see [Access control](#access-control). Corrections
to a product's specification are made on its page by anyone allowed to, and the
specification shows them beside what the store publishes.

The UI is compiled to static files and embedded in the Go binary, so the image
is still one `FROM scratch` binary with no Node at runtime.

### Where the watch list lives

The watch list is in the database. `items:` in the config file is
authoritative for the entries it lists: they're added at startup, and removing
one from the config unwatches it at the next start. Products added through the
UI are kept separately and survive restarts and config changes. If you later
put a UI-added product in the config, the config takes it over.

## Investigating a deployment

The image has no shell or `sqlite3`, but `kubectl exec` can run the binary itself:

```sh
kubectl -n restock-radar exec deploy/restock-radar -- /restock-radar query --schema
kubectl -n restock-radar exec deploy/restock-radar -- /restock-radar query \
  "SELECT * FROM events ORDER BY id DESC LIMIT 20"
```

`restock-radar query` runs one read-only SQL statement against the database (the config's `db_path`, or `--db`)
and prints tab-separated rows (`--json` for JSON, `--limit N` to cap them, `-` to read the statement from stdin).
The connection refuses writes and doesn't hold the write lock, so it is safe against the running service. For the
poller's live state, `GET /v1/debug/poller` reports its cycle timing and backoff and every
item whose fetches are failing, with the last error. See
[`.claude/skills/restock-radar-debug`](.claude/skills/restock-radar-debug/SKILL.md) for the full playbook.

## API

```
GET /health
GET /metrics              Prometheus format
GET /v1/products
POST /v1/items            {"item": "ucg-fiber" | "<store URL>", "region": "us"}
GET /v1/history?days=30   per-variant price and status timeline
GET /v1/variants?region=us
GET /v1/events?region=us&since=0&limit=100
GET /v1/status           counts behind the /status dashboard page
GET /v1/debug/poller      the poller's state: cycle timing, backoff, hot reads, failing items and why
GET /v1/products/us/ucg-fiber/specs   effective specification, overrides, derived facts
GET /v1/derived?region=us             ports, PoE budgets, radios, numbers, rack and size for every product
POST /v1/products/us/ucg-fiber/refresh  fetch this tracked product from the store now (price, stock, specs)
GET /v1/overrides?slug=ucg-fiber
GET /v1/overrides/history?slug=ucg-fiber   who changed which corrections, and what they were before
GET /v1/specs/gaps          products with no tech specs stored (fetched_at null: not collected yet), and those marked as having none to expect
PUT /v1/specs/not-expected  {"slug": "cable", "reason": "optional"}   no specs expected for this product, in any region (a slug in any region, without or with its suffix)
DELETE /v1/specs/not-expected/{slug}
PUT /v1/categories/us/physical-security-sensors-alarms/pin    read this category's page every minute between cycles
DELETE /v1/categories/us/physical-security-sensors-alarms/pin
POST /v1/backups            back up the database now
GET /v1/me                  who you are to the service, and what you may do
PUT /v1/overrides        {"slug": "ucg-fiber", "action": "set", "section": "Overview",
                          "label": "IDS/IPS Throughput", "value": "8+ Gbps",
                          "source_url": "https://...", "reason": "teardown"}
DELETE /v1/overrides/{id}
```

Prices are integers in minor units (cents) with a `currency` field.

## Access control

Reading is open to everybody. Changing things needs a permission:

| Permission | Allows |
|---|---|
| `backups:write` | backing up the database on demand |
| `overrides:write` | creating, changing and removing spec corrections, and seeing who made them and the history |
| `categories:pin` | pinning category pages hot, so they are read every minute |
| `products:refresh` | reading a product from the store on demand |
| `watchlist:write` | adding products to the watch list |

There is no login: who somebody is comes from the config's `auth` block.

- **`mode: open`** (the default) treats every request as an administrator's. Use it only where nobody
  else can reach the service. `public: true` is refused in this mode.
- **`mode: proxy`** believes the identity an authenticating reverse proxy forwards in headers
  (`Remote-User`, `Remote-Name`, `Remote-Email`, `Remote-Groups`: Authelia's names; each can be changed),
  but only on requests whose connection comes from one of `trusted_proxies`. A request from anywhere else
  is anonymous however it is dressed, and `X-Forwarded-For` is never consulted. `roles` maps proxy groups
  to the roles `editor` (`overrides:write`, `products:refresh`) and `admin` (those plus `watchlist:write`, `categories:pin` and `backups:write`).
  Trusting every address is refused.

A configuration that can't be made sense of leaves nobody able to change anything, rather than everybody.
`GET /v1/me` says who the service takes you to be and what you may do, which is what the web UI uses to
offer only what will work. Every correction records who made it, and its history is kept.

## Backups

Set `backup_dir` and the service writes a consistent copy of its database
there every `backup_interval` (`restock-radar-YYYYMMDD-HHMMSS.db`, UTC),
keeping the newest `backup_keep`. It uses SQLite's `VACUUM INTO`, which reads a
snapshot, so it's safe while the poller is writing. The schedule is anchored on
the newest existing copy, so restarting the service doesn't take extra backups.

An admin can also take one at any time, with the button on the status page's
Tools tab or `POST /v1/backups`. It counts toward `backup_keep` like any other,
so it can push the oldest out, and the next scheduled one comes a full
`backup_interval` after it.

Point `backup_dir` at a different volume (or machine) from `db_path`, or a lost
volume loses the backups too.

What's worth backing up is the products added through the UI, which live only in
the database (config items are in git), plus the change history.

To restore: stop the service, copy the backup over `db_path` (delete any
`-wal` and `-shm` files next to it), and start it again.

## Public site

With `publish.enabled`, the service publishes a snapshot of the read API, and
the web UI's public build, to the bucket after every poll cycle and every edit
(at most once a minute). Visitors read only the bucket, through the CDN in
front of it; nothing reaches the service. The design is in
[DESIGN.md](DESIGN.md#public-site), the details and measurements in the
[static publish](docs/static-publish.md).

```yaml
publish:
  enabled: true
  endpoint: https://<account-id>.r2.cloudflarestorage.com   # the S3 API, without the bucket
  bucket: restock-radar
  public_base_url: https://restock-radar.dev               # only logged
  access_key_id: ${R2_ACCESS_KEY_ID}
  secret_access_key: ${R2_SECRET_ACCESS_KEY}
```

`region` (default `auto`, R2's), `prefix` (a folder in the bucket) and
`keep_snapshots` (default 10) are optional. Give it a token that can write
only that bucket. An enabled section with anything missing stops the service
at start.

To see what would be published, build a snapshot into a directory from a copy
of the database (a backup, say; the config supplies the regions) and serve it
locally:

```sh
restock-radar snapshot --out /tmp/site --db backup.db --config config.yaml
python3 -m http.server -d /tmp/site    # then open /latest.json
```

The UI's public build lands at the directory's root too when the binary embeds
it, as the image's does (see [Development](#development)).

`snapshot --to-bucket` publishes once to the configured bucket instead, enabled
or not, to try a new bucket. Don't point it at a bucket the running service
publishes to: each would prune the other's snapshots.

To check the live site: `restock_radar_last_publish_timestamp_seconds` should
move with every poll cycle, the service logs `published snapshot` (with what
it uploaded) or `publish failed; the previous snapshot is still served`, and
`https://restock-radar.dev/latest.json` names the newest snapshot and when it
was made. A failed publish is retried after a minute, doubling to 15, and
never holds up the poller.

The homelab cluster checks it from outside the service, as a visitor sees it,
and alerts the owner: see [the site monitor](e2e/monitor/README.md).

## Push alerts

With `push.enabled`, the service keeps a copy of the public subscribers, their
devices and their subscriptions from the [subscriber service](worker/README.md),
matches every stock and price change against them, and sends each subscriber's
devices their alerts as web push. Restocks go at once; a subscriber's price
changes are held for 10 minutes and go as one alert. Subscribers who turned on
new-product alerts hear of each new product in their region, or any, with
those found together in one alert. The design is in
[DESIGN.md](DESIGN.md#push-alerts).

```yaml
push:
  enabled: true
  token: ${PUSH_SYNC_TOKEN}               # the Worker's HOME_TOKEN
  vapid_private_key: ${VAPID_PRIVATE_KEY}
```

`api_url` (default `https://restock-radar.dev/api`), `subject` (who push
services can contact: an https URL, the default `https://restock-radar.dev`,
or a `mailto:`), `sync_interval` (`15s`) and `group_window` (`10m`) are
optional. An enabled section with anything missing stops the service at start.

To get your own watch list's alerts this way too, subscribe once in the web
app (on the device that should get them), open the Alerts page, show the
recovery link, and set `owner_id` to the ID after `#id=`, as a `${VAR}`
reference: it is the key to those alerts. Every product you watch (from the
config or the web UI, not discovered ones) is then kept subscribed under it,
for every event (sell-outs and price increases too, not just a new
subscription's restocks and price drops); change or remove any in the web app
and that sticks. Making a new recovery link in the app stops the old ID working, so
update `owner_id` after doing that. Push is the only way product alerts go
out: the ntfy topic carries the owner's warnings, not stock or price changes.

Make the VAPID key once:

```sh
restock-radar vapid-keys
```

It prints a private key, for `vapid_private_key`, and the public key, which
the web app subscribes with. The service logs the public key at start too.
Changing the key strands every device subscribed with the old one, so keep
it. Turning push on doesn't send alerts for changes from before.

To check it: `restock_radar_last_push_sync_timestamp_seconds` should move every
15 seconds; `push_targets` and `push_subscriptions` count the copy; and
`push_deliveries_total` says what became of each alert. The service logs
`push: queued alerts` when events match.

An alert a subscriber wanted and won't get (too old when matched, out of date
before it was sent, still failing at its expiry, or refused by the push
service) is logged as `push: dropped an alert`, with who it was for, what it
said, its event ids and why, and counted in `push_dropped_total`. The ntfy
topic gets one message saying how many: a minute after the first, so a burst
is one message, and no sooner than 30 minutes after the last.

The ntfy topic also hears when sending fails: a push the push service didn't
take (to be retried, or refused) or a delivery step that failed. The first
failure is told at once, and after that no sooner than 6 hours after the last
warning, with a count of the failures since; once alerts go out with no
failure since a warning, it says so. And when no alert has been delivered
for 24 hours, it says so, with how many events were recorded meanwhile, and
again every 24 hours while that lasts.

A visitor can also watch a whole plan: an alert when everything still to buy
can be had at once (in stock, or open for pre-order), and, if they choose, when
any line comes back or its price drops. The watch follows the plan as it is
edited on the device that keeps it.

When the store drops a product (its page has answered with a 404, or sent the
reader to a category, for three days with no read finding it), each
subscriber to it is told once and their subscriptions to it are deleted from
the subscriber service, so they stop counting against the limit. A
subscription for any region goes only once every region has dropped the
product. The service logs `the store has dropped a product` and then
`push: removing subscriptions to products the store has dropped`. Deploy the
Worker before the server: until it knows of them, reports of these
subscriptions fail and are retried.

## Metrics

`/metrics` serves Prometheus metrics, all prefixed `restock_radar_`:

| Metric | Type | |
|--------|------|--|
| `last_success_timestamp_seconds` | gauge | last successful product fetch; starts at process start time, so a poller that never succeeds still ages |
| `last_cycle_timestamp_seconds` | gauge | when the last poll cycle finished |
| `fetches_total{result}` | counter | `ok`, `unchanged` (a hot page that hadn't changed: 304), `blocked` (403/429/503), `not_found`, `schema` (JSON changed shape), `error` |
| `events_total{kind}` | counter | changes detected: `status`, `price` |
| `notifications_total{result}` | counter | new-category announcements to the ntfy topic: `sent`; `failed` (an attempt that will be retried); `dropped` (rejected for good by ntfy, given up on) |
| `items_failing` | gauge | watched items whose last fetch failed |
| `watched_items`, `pending_events` | gauge | watch list size; detected changes the push sender hasn't matched to subscriptions yet (0 with push off) |
| `variants{status}` | gauge | tracked variants by store status |
| `last_backup_timestamp_seconds` | gauge | last successful backup (only when backups are on) |
| `backups_total{result}` | counter | `ok`, `error` (only when backups are on) |
| `last_publish_timestamp_seconds` | gauge | last successful publish of the public snapshot; starts at process start time (only when publishing is on, as are the four below) |
| `publishes_total{result}` | counter | `ok`, `error` |
| `publish_uploaded_objects_total`, `publish_uploaded_bytes_total` | counter | objects and bytes written to the bucket, failed publishes included |
| `publish_duration_seconds` | summary | `_sum` and `_count` of how long each publish took, failed ones included |
| `last_push_sync_timestamp_seconds` | gauge | last successful sync with the subscriber service; starts at process start time (only when push is on, as are the six below) |
| `push_syncs_total{result}` | counter | `ok`, `error`, `resync` (the copy was read again from the start) |
| `push_deliveries_total{result}` | counter | `sent`; `retried`; `gone` (the device's subscription no longer exists; removed); `rejected` (refused by the push service, given up on); `expired` (not delivered before it stopped being worth sending) |
| `push_dropped_total{reason}` | counter | alerts subscribers wanted and didn't get: `late` (too old when matched; once per subscriber), `expired` (out of date before it was sent), `gave_up` (still failing at its expiry), `refused` (by the push service) |
| `push_targets`, `push_subscriptions` | gauge | subscribers' devices and subscriptions, as copied |
| `push_held_events` | gauge | price events held to be grouped into one alert per subscriber |
| `push_outbox` | gauge | alerts waiting to be delivered to a device |

To alert on a stalled poller: `time() - restock_radar_last_success_timestamp_seconds > 3600`.
To alert on stuck alerts: `restock_radar_pending_events > 0` for longer than a minute (the
push sender matches every 5 seconds), or any increase in `notifications_total{result="dropped"}`.
To alert on a stale public site: `time() - restock_radar_last_publish_timestamp_seconds > 3600`
(it publishes after every poll cycle).
To alert on push alerts: `time() - restock_radar_last_push_sync_timestamp_seconds > 300` (it
syncs every 15 seconds), or `push_outbox` staying above 0.

## Development

Server (Go 1.27):

```sh
cd src
go vet ./... && go test ./...
CONFIG_PATH=../config.example.yaml go run ./cmd
```

Web UI (Node 22.12+; `ui/.nvmrc` says 26):

```sh
cd ui
npm ci
npm run dev        # http://localhost:5173, proxies /v1 to the Go server on :8080
npm run format:check && npm run lint && npm test && npm run build
npm run format     # Prettier, rewriting in place; ESLint enforces braces on every if/else/for/while
npm run build:public   # the public site's build, into dist-public/
npm run dev:public     # it, with the live site's data and /api/ sent to the Worker's npm run dev on :8787
```

A plain `go build` embeds whatever is in `src/internal/webui/dist/` (empty by
default, in which case `/` says the UI wasn't built). To embed the real UI
locally: `npm run build` in `ui/`, then copy `ui/dist/*` into
`src/internal/webui/dist/`. The Dockerfile does exactly that.

The public build (Vite's mode `public`) is the same UI reading the published
snapshot instead of the API, with no permissions, so nothing that changes
anything is offered. The server doesn't serve it: it publishes it to the
bucket's root with each snapshot, from `src/internal/webui/dist-public/`, which
the Dockerfile fills from `ui/dist-public/` the same way (without it, the site
already in the bucket stays as it is).

End-to-end tests (Playwright, driving the built server's web UI on a copy of
real data; see [e2e/README.md](e2e/README.md)):

```sh
cd e2e
npm ci && npx playwright install chromium
npm run build:server   # again after changing the server or the UI
npm test
```

Subscriber service (a Cloudflare Worker, not part of the image; see
[worker/README.md](worker/README.md)):

```sh
cd worker
npm ci
npm run typecheck && npm run format:check && npm run lint && npm test
```

### UI structure

- `src/api/`: typed fetch client, request/response types, and the React Query
  hooks. Nothing else in the app calls `fetch`.
- `src/lib/`: pure functions (money and time formatting, status wording and
  summaries), unit-tested without React.
- `src/components/ui/`: styled primitives (`Card`, `Badge`, `Notice`, `Button`,
  `TextInput`). They own appearance; `tone.ts` is the single map from a tone
  (ok/bad/warn/neutral) to colours.
- `src/components/`: feature components (`ProductCard`, `VariantTable`,
  `VariantRow`, `PriceTag`, `StatusBadge`, `AddProductForm`, ...) that compose
  the primitives and add layout only.
- `src/index.css`: the design tokens (semantic colours, light and dark). Components
  use `bg-surface` and `text-muted`, never raw colours, so restyling happens there.
