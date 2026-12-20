# Notifications for users

Status: phase 1 is built, December 2026: the home server's web push sender
(`src/internal/push`; see [DESIGN.md](../DESIGN.md#push-alerts)) and the
installable web app that subscribes to it
([static publish](static-publish.md#6-public-ui-build)). Phase 2,
the [store apps](todo/store-apps.md), comes only if phase 1 falls short.

What building the sender settled, beyond what is below:

- **Collapsing is per variant, not per product,** and per sort of change: two
  colors restocking in the same poll are two alerts, while a variant's second
  restock replaces its first if that is still undelivered. A subscriber's
  grouped price alert has a topic of its own.
- **Expiry:** a restock is worth sending for 5 minutes from when it was
  found; a new product for six hours; everything else for an hour. An event already older than that when
  it is matched is dropped.
- **Drops are told:** each alert a subscriber wanted and didn't get is logged
  with what it was and why, and the owner's ntfy topic gets one message per
  burst saying how many (at most one every 30 minutes).
- **Failures and silence are told:** the owner's ntfy topic hears when
  sending fails (at once, then at most every 6 hours while it goes on, and
  once it recovers), and when no alert has been delivered for 24 hours.
- **Retries:** after 30 seconds, doubling to 10 minutes and at least what the
  push service asks, until the alert would expire. A refusal other than gone
  (404, 410) is given up on.
- **The alert opens the store's product page.** The payload carries the
  product, SKU, region and the subscriptions it is for, so the web app can
  offer its own page and the subscription instead.
- **No push library:** the encryption (RFC 8291) and VAPID signing (RFC 8292)
  are the standard library's, checked against RFC 8291's example.
- **A product the store drops** is told to each subscriber once, as an
  alert of its own, and their subscriptions to it removed
  ([DESIGN.md](../DESIGN.md#push-alerts)).

Before this, notifications went to the owner only: every event to one ntfy
topic. Since December 2026 that topic no longer gets events; it tells the
owner when something is wrong or new to the app. Users of the public site wanted their own alerts, for
products first and later for saved searches and
[plans](build-plan-watch.md).

## Decisions

- **Channels.** Decided: push to phones, through Apple's and Google's push
  services. See [Direction: push to phones](#direction-push-to-phones).
- **What can be subscribed to** is its own question: see
  [alert subscriptions](subscriptions.md).
- **Who sends.** Decided: the home server. It sees every event first and
  already has a durable, retried outbox, so restocks go out with no wait for
  a publish. It pulls subscriptions and delivery targets from the public
  service over outbound connections, so the LAN stays closed; the cost is a
  copy of that data at home. See
  [where they are matched](subscriptions.md#where-they-are-matched).
- **Identity.** Decided: no account. An anonymous subscriber ID holds the
  delivery targets and subscriptions ([accounts](accounts.md)).
- **Volume.** Store-wide changes come in bursts. When Black Friday ended
  (November 30 and December 1, 2026), 233 variants went back to the regular
  price across 5 regions, and a memory surcharge was added to 163 more across
  8: 398 price notifications in two days, most saying much the same thing.
  The store rolls such a change out over several cycles, so a burst can
  span hours. Decided: price alerts are grouped for each subscriber over
  their own subscriptions, in a window of about 10 minutes ("Sale ended on
  14 of your products"), and restocks never wait for a group
  ([grouping](subscriptions.md#grouping)).
- **Choosing what notifies.** Decided: each subscription chooses its
  events, with a minimum for price drops
  ([events](subscriptions.md#events)), and a region or any. The owner
  becomes a subscriber like anyone else, and the ntfy topic stops sending
  events ([the owner's alerts](subscriptions.md#the-owners-alerts)).
- **Limits and fairness.** Decided: restocks go out at once, with a short
  expiry so a late one is dropped ([robustness](#robustness)); caps per ID
  ([limits](subscriptions.md#limits)); and every alert links to its
  subscription, to change or remove it
  ([managing them](subscriptions.md#managing-them)).
- **Where registration runs.** Decided: a Cloudflare Worker with D1 on
  `restock-radar.dev/api/`, from which the home server pulls the targets; see
  [where it runs](accounts.md#where-it-runs-a-cloudflare-worker-with-d1).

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

Not built: see [store apps](todo/store-apps.md).

### Delivery targets

The subscriber service keeps a list of delivery targets per subscriber, web
push subscriptions only for now. An alert goes to each of them, so phase 2
adds target kinds (APNs and FCM tokens) and changes nothing upstream.

### Robustness

- **Durable outbox** per target, retried.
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
