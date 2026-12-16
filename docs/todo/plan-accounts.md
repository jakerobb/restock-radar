# Plan: accounts without identity

Status: the subscriber service is built ([`worker/`](../../worker/README.md),
December 2026): registration with Turnstile and a rate limit, devices,
subscriptions, rotation, deletion, expiry, and the change feed and reports
for the home server. It is live on `restock-radar.dev/api` since December
2026. The home server's sync and push sender are built
too ([DESIGN.md](../../DESIGN.md#push-alerts)), and so is the web app that
subscribes ([static publish plan](../static-publish-plan.md#6-public-ui-build)):
the ID in the browser's storage, the recovery link and QR code, rotation and
deletion. The privacy note's
wording is the owner's, before launch.

What building it settled, beyond what is below:

- **The home server never sees an ID or its hash,** apart from the owner's
  own ([below](#the-owners-access-stays-separate)). Each subscriber has a
  random key of its own (`sid`), and the feed groups targets and
  subscriptions by that. Rotating an ID changes only the stored hash, so the
  home server sees nothing change.
- **A target's endpoint must be a browser push service's** (FCM, Mozilla,
  Apple, Windows), over https, since the home server POSTs to it from the home
  network. An endpoint belongs to one ID; adding it under another moves it.
- **Phase 1 stores web push targets only.** APNs and FCM tokens are new kinds
  when the store apps come.
- **Subscriptions name a product by its id and a variant by its SKU:** a
  product's id is the same in every region, but a variant's isn't, and a
  slug can change.
- **The rate limit is counted in D1,** five new IDs an hour per address (an
  IPv6 /64 counts as one): Cloudflare's own rate limiting on the Free plan
  counts over 10 seconds at most.
- **The Worker's secrets are set with `wrangler secret put`,** not in
  Terraform: Terraform would have to own the script to set them, and the
  script is deployed from this repo. Terraform makes the Turnstile widget and
  outputs its secret.
- **The feed remembers deletions for 30 days.** A home server further behind
  gets a 410 and starts again from 0. IDs with no devices and no use expire
  after 90 days.

Today identity comes only from the proxy: the server trusts Authelia's
identity headers on the LAN (DESIGN.md, Access control), and principals hold
permissions such as `overrides:write`. Visitors have no accounts; plans live
in the browser's local storage. Several later features need a subscriber the
server can tell apart from others and deliver to:
[alert subscriptions](plan-subscriptions.md),
[stock watch for a plan](plan-stock-watch.md) and
[notifications](plan-notifications.md).

## Direction: an anonymous subscriber ID

Keep as little about a user as possible. There are no identities: no email
address, name, password or third-party sign-in. A user is a random ID, and the
server holds only what it needs to send them alerts.

### The ID

- **Made on the device**, at the first subscription: 128 random bits or
  more, encoded for copying (base32, say). Using the site, building plans and
  reading stock need no ID; anonymous use works as it does now.
- **A bearer secret.** Whoever holds the ID can read and change its
  subscriptions, so it travels in the `Authorization` header, never in URLs the server logs, and the server
  stores only a hash of it (SHA-256 is enough for a random secret of this
  size; no salt or slow hash needed).
- **No recovery from the server.** The server can't tell who an ID belongs
  to, so a lost ID is gone. Recovery is the device's job (below).

### What the server stores per ID

- The ID's hash, and a random key of the subscriber's own that the home
  server knows it by.
- Its [delivery targets](plan-notifications.md#delivery-targets): web push
  subscriptions, APNs and FCM tokens.
- Its [subscriptions](plan-subscriptions.md), including any plan being
  [watched](plan-stock-watch.md), stored as the encoded plan the share link
  already uses (`encodePlan`).
- When it was created and last used, for expiry.

Nothing else. Saved plans stay on the device and are uploaded only as part of
a watch.

### Where the ID and plans live on each platform

None of these involve the server or anything the owner runs; each platform's
own account carries the data.

- **iOS app:** the iCloud key-value store (`NSUbiquitousKeyValueStore`,
  1 MB, syncs across the user's Apple devices with no sign-in prompt) for the
  ID and saved plans. CloudKit's private database if plans outgrow it.
- **Android app:** there is no equal of iCloud's key-value sync.
  - **Block Store** (Google Play services) keeps a small secret tied to the
    user's Google account, encrypted end to end, and gives it back after a
    reinstall or on a new phone. It is meant for exactly this: the ID goes
    here.
  - **Auto Backup** saves app data (up to 25 MB) to the user's Google Drive
    and restores it on reinstall or a new phone. It is restore, not live sync
    between two devices. Saved plans go here.
  - Live sync between Android devices would need Google Drive's app data
    folder, which means a Google sign-in. Not worth it to start.
- **Web app** ([phase 1](plan-notifications.md#phase-1-installable-web-app-with-web-push)):
  browser storage only. Clearing site data loses the ID, and on iOS a
  home-screen web app's storage is separate from Safari's. Recovery is manual
  (below).
- **Between platforms** (iPhone to Android, or web to app): manual only.

### Moving an ID by hand

A **recovery link or QR code** holding the ID, offered after the first
subscription and in settings: "Keep this to restore your alerts on another
device." Opening it on another device adopts the ID there. It is the one
place a user handles the ID, and the server never learns it was moved. A link
puts the ID in a URL, so it goes in the fragment (`#...`), which browsers
don't send to the server.

### Rotating a leaked ID

Settings offers "Make a new recovery link", for a link shared by mistake. The
Worker issues a new ID and replaces the stored hash with the new one's, so the
old link stops working at once and the subscriptions and delivery targets
stay as they are. The home server knows subscribers by a key of their own,
not the ID, so [sync](#sync-with-the-home-server) shows it no change.

### Several devices, one ID

One ID can have several delivery targets: an iPhone and an iPad sharing an
iCloud key-value store, or a phone and a browser joined by a recovery link.
An alert goes to all of them.

### Expiry and deletion

- **Delete** in settings removes the ID and everything stored for it at once.
  With no email or name, nothing else needs erasing.
- **Expiry:** an ID with no delivery targets left (all pruned as gone) and no
  use for some months is deleted. Its owner can't be told first, which is
  acceptable: nothing would reach them anyway.
- **No export needed** beyond the recovery link: the device already holds
  the plans, and the subscriptions are visible in the app.

### The owner's access stays separate

A subscriber ID is another principal source, with a member role and no
permissions beyond its own subscriptions (ui-roadmap.md, Access control). The
owner's admin permissions stay with Authelia on the LAN and are never
reachable from a subscriber ID. The owner's own alerts become a subscriber
ID like anyone's ([subscriptions](plan-subscriptions.md#the-owners-alerts)).
It is the one exception to the home server never seeing an ID: the server
holds the owner's (`push.owner_id`) to keep their subscriptions in step with
the watch list, and uses it only through the routes any device uses.

## Where it runs: a Cloudflare Worker with D1

The subscriber service is a Cloudflare Worker with a D1 database, beside the
static site on R2 ([static publish plan](../static-publish-plan.md)). It holds
what is listed under [What the server stores per ID](#what-the-server-stores-per-id)
and nothing else. It never sends a push (the home server does, see "Who
sends" in [notifications](plan-notifications.md)) and never reaches the home
LAN.

### Domain and routes

- **`restock-radar.dev`**, already registered with Cloudflare, serves the
  public site from R2, and the Worker on `restock-radar.dev/api/*`.
- One origin for the web app, so it needs no CORS. The store apps load their
  bundled UI from their own origin (`capacitor://localhost` on iOS,
  `https://localhost` on Android), so the Worker allows those origins and no
  others.

### What it does

- **For devices:** register an ID; add and remove delivery targets; read,
  add, change and remove subscriptions; rotate the ID; delete it. Every call
  carries the ID, which the Worker hashes to find its rows.
- **For the home server:** serve changes since a sequence number, and accept
  reports of dead targets and last-used times. A bearer secret, kept in the
  cluster's secrets and as a Worker secret, guards these routes; nothing else
  can reach them.
- **Expiry:** a daily Cron Trigger deletes IDs that meet the expiry rule
  ([Expiry and deletion](#expiry-and-deletion)).

### Sync with the home server

- Every change in D1 gets a sequence number, deletions included.
- The home server asks for changes since the last one it has, every 15
  seconds: about 5,800 requests a day. A new subscription reaches it well
  within a poll cycle, so its first restock isn't missed.
- It posts back dead targets (as the push services report them) and
  last-used times over the same authenticated connection, outbound only.
- **D1 is the source of truth.** The home server's copy can be rebuilt by
  asking for changes since zero.

### Keys

The push keys (the VAPID private key, the APNs `.p8` key, the FCM service
account) stay on the home server, which sends. Only the VAPID public key is
public, in the web app. The Worker holds the home server's bearer secret and,
for abuse controls, the Turnstile secret.

### Deployment

- The Worker's code lives in this repo under [`worker/`](../../worker/README.md)
  (TypeScript), with its D1 migrations, and `worker-deploy.yml` deploys it
  with `wrangler` on merge to main, on the cluster's runners so its token can
  be limited to the home IP address.
- The D1 database, the Turnstile widget and the route on `restock-radar.dev`
  are in the homelab Cloudflare Terraform (`terraform/cloudflare`), with the
  rest of the Cloudflare setup. The route is behind a flag, since it needs
  the script deployed first. The Worker's two secrets are set by hand with
  `wrangler secret put`, which deploys keep.

### Plan and limits

Start on the Workers Free plan. From Cloudflare's docs, checked December 2026;
recheck before launch:

| | Free | Paid ($5 a month) |
| --- | --- | --- |
| Requests | 100,000 a day | 10M a month, then $0.30 per million |
| CPU per request | 10 ms | 30 s default, up to 5 min |
| D1 rows read | 5M a day | 25B a month, then $0.001 per million |
| D1 rows written | 100,000 a day | 50M a month, then $1.00 per million |
| D1 storage | 5 GB | 5 GB, then $0.75 per GB-month |
| D1 database size | 500 MB | 10 GB |
| D1 point-in-time recovery | 7 days | 30 days |
| Queries per request | 50 | 1,000 |
| Cron Triggers | 5 | 1,000 |

On Free, going over a daily limit makes requests fail until the next UTC
day; on Paid, it is billed. Polling from home uses about 6% of the Free
requests. The 10 ms CPU limit is the one to watch: checking an App Attest or
Play Integrity result may not fit, which would be a reason to move to Paid.
Moving is a setting, not a redesign.

## Abuse controls

With no sign-up, nothing but these stops a script making IDs. For phase 1
(the web app only):

- **Turnstile when an ID is registered.** The web app gets a token from
  Cloudflare Turnstile (free, and usually no visible challenge), and the
  Worker checks it before creating the ID. Only registering needs it; later
  calls carry the ID.
- **A rate limit per IP on registering**, a handful an hour: a Cloudflare
  rate-limiting rule on the route, or counted in the Worker if the plan
  doesn't include one.
- **Caps per ID:** about 100 subscriptions
  ([subscriptions](plan-subscriptions.md#limits)) and about 10 delivery
  targets. The Worker refuses beyond them.

With the store apps, App Attest (iOS) and Play Integrity (Android) take
Turnstile's place there, so only the real apps can register. Checking them
may not fit in the Free plan's 10 ms of CPU (see
[plan and limits](#plan-and-limits)).

That is enough because an ID costs a few rows, and a delivery target must be
a real push subscription or token: the home server prunes any the push
service rejects.

## Before launch

- **Privacy note.** A short page saying what is stored (above), that Apple
  and Google see the delivery of each push, and how to delete. The wording
  is the owner's.

## Static publish

The subscriber service is outside the static tier by definition; the static
site and the apps call it directly. Both are on `restock-radar.dev`: the site
from R2, the service under `/api/`.
