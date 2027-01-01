# Subscriber service

A Cloudflare Worker with a D1 database, on `restock-radar.dev/api/*`. It holds
what public alerts need and nothing else: anonymous subscriber IDs (only their
hashes), each ID's devices (web push subscriptions) and what it subscribes to.
The home server pulls those from it and sends the pushes; the Worker never
sends a push and never reaches the home network. The design is in
[accounts.md](../docs/accounts.md); what can be subscribed to is
in [subscriptions.md](../docs/subscriptions.md).

Who owns what:

- **This directory:** the code and the D1 migrations, deployed by
  [`worker-deploy.yml`](../.github/workflows/worker-deploy.yml) on merge to
  main (migrations, then the code).
- **The homelab repo's `terraform/cloudflare/restock-radar-dev.tf`:** the D1
  database, the Turnstile widget, and the route on `restock-radar.dev/api/*`
  (behind `restock_radar_api_live`).
- **By hand, once:** the Worker's two secrets (below). Deploys keep them.

## Development

```sh
npm ci              # also generates worker-configuration.d.ts (wrangler types)
npm test            # in the Workers runtime, with a local D1 and the migrations applied
npm run typecheck   # after changing wrangler.jsonc, run npm run types first
npm run lint
npm run format      # Prettier, rewriting in place (format:check only checks)
npm run dev         # wrangler dev, on a local D1; put secrets in .dev.vars
```

For `npm run dev`, create `.dev.vars` (ignored by git) with `HOME_TOKEN=...` and
`TURNSTILE_SECRET=1x0000000000000000000000000000000AA`, Cloudflare's test secret
that passes every token (its answer names no action, so the Worker takes a
testing secret's answer as the `register` action), and apply the migrations locally first:
`npx wrangler d1 migrations apply DB --local`.

A new migration is a new file in `migrations/` (`npx wrangler d1 migrations
create DB <name>`). Keep each one additive: it runs before the new code is
deployed, while the old code is still serving.

## API

Everything is JSON, `Cache-Control: no-store`. Errors are
`{ "error": "<code>", "message": "..." }`. Times are ISO 8601.

### For devices

A device makes its subscriber ID itself: at least 128 random bits as RFC 4648
base32, lower case, unpadded (26 characters or more; 32 for 160 bits). Every
call carries it as `Authorization: Bearer <id>`, never in a URL. The Worker
stores its SHA-256 only. An unknown or malformed ID gets 401 (`unknown_id`,
`invalid_id`). The store apps' origins (`capacitor://localhost`,
`https://localhost`) get CORS; the web app is same-origin.

| Route | |
| --- | --- |
| `POST /api/v1/subscriber` | Register the ID. Body `{ "turnstile": "<token>" }`, from a Turnstile widget rendered with action `register`. 201 `{ "created": true }`; an ID that exists already answers 200 `{ "created": false }` and needs no token. At most 5 new IDs an hour from one address (an IPv6 /64 counts as one): 429 `too_many_registrations`. 403 `turnstile_failed`, 503 `turnstile_unavailable` |
| `GET /api/v1/subscriber` | What is stored: `created_at`, `limits`, `targets` and `subscriptions` |
| `DELETE /api/v1/subscriber` | Delete the ID and everything stored for it. 204 |
| `POST /api/v1/subscriber/rotate` | Replace the ID, for a recovery link shared by mistake: 200 `{ "id": "<new>" }`. The old one stops working at once; everything else stays |
| `POST /api/v1/targets` | Add this device's web push subscription, as `PushSubscription.toJSON()` gives it: `{ "endpoint", "keys": { "p256dh", "auth" } }`. Adding it again updates its keys; adding it under another ID moves it there. The endpoint must be a browser push service's (FCM, Mozilla, Apple, Windows), over https. At most 10 per ID: 409 `target_limit`. Answers the target without its keys |
| `DELETE /api/v1/targets/{id}` | Remove one. 204, or 404 |
| `POST /api/v1/subscriptions` | Subscribe (below). 201, or 200 when the same product, SKU and region was subscribed already, whose settings it replaces. At most 100 per ID: 409 `subscription_limit` |
| `PATCH /api/v1/subscriptions/{id}` | Change `events` (only the ones given), `price_drop_min` or `paused`. What it is subscribed to can't change |
| `DELETE /api/v1/subscriptions/{id}` | Remove one. 204, or 404 |
| `DELETE /api/v1/subscriptions` | Remove them all, plan watches and new-product alerts included, keeping the ID and its devices. 204 |
| `POST /api/v1/plans` | Watch a plan (below). 201, or 200 when a plan with that `key` is watched already: it is replaced (lines, name, events, paused), which is how the web app keeps a watch in step with its plan. At most 20 per ID, apart from subscriptions: 409 `plan_limit` |
| `PATCH /api/v1/plans/{id}` | Change `events` (only the ones given) or `paused` |
| `DELETE /api/v1/plans/{id}` | Stop watching it. 204, or 404 |
| `PUT /api/v1/new-products` | Turn on new-product alerts (below), or change their region. 201, or 200 when they were on already |
| `DELETE /api/v1/new-products` | Turn them off. 204, or 404 when they weren't on |

A plan watch:

```json
{
  "id": "z8x7...",
  "key": "k3j9d2mfq1a0",
  "name": "Office",
  "lines": [{ "product": "d309d375-e84e-41f1-8f21-5ff63968910f", "sku": "U7-PRO", "region": "us", "qty": 2 }],
  "events": { "buyable": true, "line_back": false, "line_price_drop": false },
  "paused": false,
  "created_at": "2026-12-16T22:43:06.000Z",
  "updated_at": "2026-12-16T22:43:06.000Z"
}
```

- `key` is the device's own id for the plan (lower-case letters and digits,
  at most 40), so a device finds the watch for a plan it keeps.
- `lines` are what is still to buy: 1 to 100, each a variant (by SKU) of a
  product in one region, with a quantity from 1 to 999, none twice.
- `events`: `buyable`, every line can be had at once; `line_back`, any line
  comes back; `line_price_drop`, any line's price drops. They default as
  shown. `GET /api/v1/subscriber` lists them under `plans`, and `limits` has
  `plans`.

New-product alerts, an alert for every product the radar finds new: body
`{ "region": "us" }`, a region id or `null` for any region. An ID has them or
not. `GET /api/v1/subscriber` shows them under `new_products`, `null` when
they are off:

```json
{ "id": "m2n3...", "region": null, "created_at": "2026-12-19T22:43:06.000Z", "updated_at": "2026-12-19T22:43:06.000Z" }
```

A subscription:

```json
{
  "id": "q4w5...",
  "product": "d309d375-e84e-41f1-8f21-5ff63968910f",
  "sku": "UACC-DAC-QSFP28-0.5M",
  "region": "us",
  "events": { "restock": true, "price_drop": true, "sold_out": false, "other_status": false, "price_increase": false, "date_change": false },
  "price_drop_min": { "percent": 10 },
  "paused": false,
  "created_at": "2026-12-15T22:43:06.000Z",
  "updated_at": "2026-12-15T22:43:06.000Z"
}
```

- `product` is the product's `id` from `/v1/products`, which is the same in
  every region (a slug can change; this can't).
- `sku` is one variant, or `null` for all of them. A SKU rather than the
  variant's `id`, because variant ids differ between regions.
- `region` is a region id, or `null` for any region.
- `events` default as shown. `date_change` is a variant's restock date, or
  its pre-order launch date, that the store sets or moves. `price_drop_min` is `null`, `{ "percent": n }`
  (over 0, at most 100), or `{ "below": n }`, a price in minor units of the
  region's currency, so only with a region.

### For the home server

`Authorization: Bearer <HOME_TOKEN>`. No CORS.

`GET /api/v1/sync/changes?since=N&limit=M` (limit 1 to 1000, default 500):
the targets and subscriptions changed after `N`, each once, at its latest
change, in order:

```json
{
  "changes": [
    { "seq": 41, "kind": "target", "id": "...", "target": { "subscriber": "...", "kind": "webpush", "endpoint": "...", "keys": { "p256dh": "...", "auth": "..." } } },
    { "seq": 42, "kind": "subscription", "id": "...", "subscription": { "subscriber": "...", "product": "...", "sku": null, "region": "us", "events": { ... }, "price_drop_min": null, "paused": false, "created_at": "..." } },
    { "seq": 43, "kind": "subscription", "id": "...", "subscription": null }
  ],
  "next": 43,
  "more": false
}
```

A plan watch comes as `{ "kind": "plan", "plan": { "subscriber", "key",
"name", "lines", "events", "paused", "created_at" } }`, and new-product alerts as
`{ "kind": "new_products", "new_products": { "subscriber", "region", "created_at" } }`. A
`null` target, subscription, plan or new-product alerts was deleted. Keep `next` and ask from it; ask
again at once while `more` is true. `subscriber` is the subscriber's own key,
not its ID or hash: alerts are grouped by it, and rotating an ID doesn't change
it. Start from 0 for a full copy. A 410 `resync` means `since` is older than the
deletions the feed still remembers (30 days): drop the copy and start from 0.

The home server must still check each endpoint against the push services it
sends to before sending, as the Worker does, since it POSTs to them from the
home network.

`POST /api/v1/sync/reports` with `{ "dead_targets": ["<id>", ...], "used": [{ "subscriber": "...", "at": "<ISO time>" }, ...] }`
(each at most 1000): deletes targets the push service said are gone (404,
410), and records when an alert last reached a subscriber, which counts as use
for expiry. An optional `"dead_subscriptions": ["<id>", ...]` (at most 1000)
deletes subscriptions to products the store has dropped, whose subscribers the
home server has told; they reach the feed as deletions. Answers
`{ "deleted_targets": n, "deleted_subscriptions": n, "used": n, "at": "..." }`.

### Daily

A Cron Trigger at 04:17 UTC deletes IDs with no devices left and no use for 90
days (their subscriptions go too, through the feed), keeps only each row's
latest change in the feed, forgets deletions older than 30 days (raising the
floor that makes `since` below it a 410), and drops old rate-limit counts.

## Storage

[`migrations/`](migrations) has the schema, with comments. In short:
`subscribers` (a random `sid`, the ID's hash, created and last used),
`targets`, `subscriptions`, `plans` (plan watches, their lines as JSON),
`changes` (the feed, written by triggers on every insert, update and delete of
a target, subscription or plan, cascades included),
`feed_floor`, and `registrations` (counts per address per hour, keyed by an
HMAC of the address, kept two hours).

## Setting it up

Once, in this order:

1. **Terraform token.** Add **Account · D1 · Edit** and **Account · Turnstile
   · Edit** to the homelab repo's `homelab-terraform` Cloudflare token (its
   `terraform/cloudflare/README.md`).
2. **Terraform.** Merge the homelab change that adds the database, the widget
   and the route (off). Its workflow applies it.
3. **Database id.** Put `./terraform/cloudflare/tf.sh output -raw
   restock_radar_d1_id` (on the jump box) into `wrangler.jsonc`'s
   `database_id`. Until then the deploy workflow stops with an error.
4. **Deploy token.** Create a Cloudflare API token, `restock-radar-worker-deploy`:
   **Account · Workers Scripts · Edit** and **Account · D1 · Edit** on the
   account, limited to the home IP address (the deploy runs on the cluster's
   runners), no TTL. Add it to this repo as the Actions secret
   `CLOUDFLARE_API_TOKEN`.
5. **Deploy.** Merge here; `worker-deploy.yml` applies the migrations and
   deploys.
6. **Secrets.** On the jump box, with the deploy token in
   `CLOUDFLARE_API_TOKEN`, from this directory:

   ```sh
   openssl rand -base64 32   # keep it in 1Password (homelab-k8s vault, restock-radar-sync) for the home server
   npx wrangler secret put HOME_TOKEN
   <homelab>/terraform/cloudflare/tf.sh output -raw restock_radar_turnstile_secret | npx wrangler secret put TURNSTILE_SECRET
   ```

7. **Route.** Set `restock_radar_api_live = true` in the homelab repo and
   merge.
8. **Check.** `curl -i https://restock-radar.dev/api/v1/subscriber` answers 401
   `no_id` as JSON (not R2's 404), and
   `curl -H "Authorization: Bearer $HOME_TOKEN" https://restock-radar.dev/api/v1/sync/changes`
   answers 200 with no changes.

Until a secret is set, the routes that need it answer 503 `not_configured`.
Rotating either: put the new value with `wrangler secret put` (and, for
`HOME_TOKEN`, in 1Password and the home server).

## Limits

The Workers Free plan (see [accounts.md](../docs/accounts.md#plan-and-limits)).
The home server's poll every 15 seconds is about 5,800 requests a day, and an
empty poll reads almost no rows. Every write to a target or subscription costs
a second row in `changes`.
