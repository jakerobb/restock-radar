# Plan: notifications for users

Status: the home server's web push sender is built (December 2026,
`src/internal/push`; see [DESIGN.md](../../DESIGN.md#push-alerts)), and so
is the installable web app that subscribes to it
([static publish plan](../static-publish-plan.md#6-public-ui-build)). The channel (push to
phones, below), who sends, grouping and the owner's alerts are chosen. The
store apps are phase 2, only if phase 1 falls short.

What building the sender settled, beyond what is below:

- **Collapsing is per variant, not per product,** and per sort of change: two
  colors restocking in the same poll are two alerts, while a variant's second
  restock replaces its first if that is still undelivered. A subscriber's
  grouped price alert has a topic of its own.
- **Expiry:** a restock is worth sending for 5 minutes from when it was
  found; everything else for an hour. An event already older than that when
  it is matched is dropped.
- **Drops are told:** each alert a subscriber wanted and didn't get is logged
  with what it was and why, and the owner's ntfy topic gets one message per
  burst saying how many (at most one every 30 minutes).
- **Retries:** after 30 seconds, doubling to 10 minutes and at least what the
  push service asks, until the alert would expire. A refusal other than gone
  (404, 410) is given up on.
- **The alert opens the store's product page.** The payload carries the
  product, SKU, region and the subscriptions it is for, so the web app can
  offer its own page and the subscription instead.
- **No push library:** the encryption (RFC 8291) and VAPID signing (RFC 8292)
  are the standard library's, checked against RFC 8291's example.
- **Not yet:** telling a subscriber once when a product they follow is
  dropped by the store, and removing that subscription
  ([managing them](plan-subscriptions.md#managing-them)).

Notifications today go to the owner only: every event goes to one ntfy topic.
That topic is a stopgap until this is designed, so it isn't being refined
(no filtering or batching on it); those questions belong here. Users of a
public site would want their own alerts for products, saved searches and
[plans](plan-stock-watch.md). DESIGN.md lists per-user subscriptions, device
tokens and APNs/FCM as out of scope until this is designed, and ui-roadmap.md
leaves delivery as an open question.

## Decisions

- **Channels.** Decided: push to phones, through Apple's and Google's push
  services. See [Direction: push to phones](#direction-push-to-phones).
- **What can be subscribed to** is its own question: see
  [alert subscriptions](plan-subscriptions.md).
- **Who sends.** Decided: the home server. It sees every event first and
  already has a durable, retried outbox, so restocks go out with no wait for
  a publish. It pulls subscriptions and delivery targets from the public
  service over outbound connections, so the LAN stays closed; the cost is a
  copy of that data at home. See
  [where they are matched](plan-subscriptions.md#where-they-are-matched).
- **Identity.** Decided: no account. An anonymous subscriber ID holds the
  delivery targets and subscriptions ([accounts](plan-accounts.md)).
- **Volume.** Store-wide changes come in bursts. When Black Friday ended
  (November 30 and December 1, 2026), 233 variants went back to the regular
  price across 5 regions, and a memory surcharge was added to 163 more across
  8: 398 price notifications in two days, most saying much the same thing.
  The store rolls such a change out over several cycles, so a burst can
  span hours. Decided: price alerts are grouped for each subscriber over
  their own subscriptions, in a window of about 10 minutes ("Sale ended on
  14 of your products"), and restocks never wait for a group
  ([grouping](plan-subscriptions.md#grouping)).
- **Choosing what notifies.** Decided: each subscription chooses its
  events, with a minimum for price drops
  ([events](plan-subscriptions.md#events)), and a region or any. The owner
  becomes a subscriber like anyone else, with the ntfy topic kept alongside
  for now as a sanity check
  ([the owner's alerts](plan-subscriptions.md#the-owners-alerts)).
- **Limits and fairness.** Decided: restocks go out at once, with a short
  expiry so a late one is dropped ([robustness](#robustness)); caps per ID
  ([limits](plan-subscriptions.md#limits)); and every alert links to its
  subscription, to change or remove it
  ([managing them](plan-subscriptions.md#managing-them)).
- **Where registration runs.** Decided: a Cloudflare Worker with D1 on
  `restock-radar.dev/api/`, from which the home server pulls the targets; see
  [where it runs](plan-accounts.md#where-it-runs-a-cloudflare-worker-with-d1).

## Direction: push to phones

Alerts reach users as push notifications on their phones, through Apple's
push service (APNs) and Google's (FCM). Both deliver a high-priority push in
a second or two, which is fast enough for restocks; most of the delay is the
radar's own, from the poll interval and event processing.

### Phase 1: installable web app with web push

The site becomes an installable web app with a service worker and web push.
No app store, review or fees. Android browsers support it directly; iOS has
since 16.4, once the site is added to the home screen. On iOS, web push goes
through APNs, so delivery is as fast as an app's. What it can't do there is
mark an alert time-sensitive, so Focus modes hold it. Sending uses VAPID keys.

### Phase 2: store apps, if phase 1 falls short

Store apps come only if the home-screen step on iOS turns out to be what
keeps people from subscribing, or time-sensitive alerts are needed.

- **Capacitor wrappers** for iOS and Android, with its push plugins, rather
  than hand-written web views.
- **The UI is bundled in the app**, not loaded from the live site: the React
  build only, the same static files the
  [static publish](../static-publish-plan.md) produces. Product data is still
  fetched at run time. Apple rejects apps that only show a website
  (guideline 4.2, minimum functionality); a bundled app with native
  notifications is much less likely to be.
- **Sending** goes to APNs directly (token auth with a `.p8` key) and to FCM
  (HTTP v1). FCM can reach iOS too, but going direct keeps iPhones off
  Google's service.
- **Send settings:** `apns-priority: 10` with the time-sensitive interruption
  level (needs the entitlement) on iOS; high priority on FCM, since normal
  priority can wait out Doze for minutes.
- **Cost and friction:** Apple's developer program is $99 a year; Google's is
  $25 once, but a new personal account must run a closed test (about 12
  testers for 14 days) before publishing. Two release pipelines, and review
  on every release.

### Delivery targets

The backend keeps a list of delivery targets per subscriber: a web push
subscription, an APNs token, an FCM token, or an ntfy topic. An alert goes to
each of them, so phase 2 adds target kinds and changes nothing upstream. A
target is enough to deliver to, so subscriptions could start without
[accounts](plan-accounts.md), each target carrying its own list.

### Robustness

- **Durable outbox** per target, retried, as the ntfy sender already has.
- **Expiry.** Set `apns-expiration`, FCM `ttl` and web push `TTL` to a few
  minutes. A restock alert that arrives after the item sold out is worse
  than none, so a phone that was offline shouldn't get it later.
- **Collapsing.** `apns-collapse-id`, FCM collapse keys and the web push
  `Topic` header per product, so repeated changes replace each other instead
  of piling up. This also helps with the bursts under Volume.
- **Pruning.** Drop a target when the service says it's gone (APNs 410, FCM
  `UNREGISTERED`, web push 404 or 410), or the list fills with dead ones, and
  report it to the subscriber service, which deletes it.
- **Only push services.** A web push endpoint is a URL the home server POSTs
  to from the home network. The subscriber service accepts only the browsers'
  push services, and the sender checks again before sending.
- **Deep links** to the product page or the store's buy link.

## Static publish

Delivery is outside the static tier: the home server sends, and the
snapshot carries nothing for it. The installable
web app (phase 1) and the bundled app UI (phase 2) are both the static UI
build.
