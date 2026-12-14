# Plan: notifications for users

Status: needs a plan. The channel (push to phones, below), who sends and the
owner's alerts are chosen; the rest is open.

Notifications today go to the owner only: every event goes to one ntfy topic.
That topic is a stopgap until this is designed, so it isn't being refined
(no filtering or batching on it); those questions belong here. Users of a
public site would want their own alerts for products, saved searches and
[plans](plan-stock-watch.md). DESIGN.md lists per-user subscriptions, device
tokens and APNs/FCM as out of scope until this is designed, and ui-roadmap.md
leaves delivery as an open question.

## What the plan must answer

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
- **Identity.** Whether a subscription needs an [account](plan-accounts.md)
  or can be anonymous (a web push subscription or an ntfy topic is enough to
  deliver to).
- **Volume.** Store-wide changes come in bursts. When Black Friday ended
  (November 30 and December 1, 2026), 233 variants went back to the regular
  price across 5 regions, and a memory surcharge was added to 163 more across
  8: 398 price notifications in two days, most saying much the same thing.
  The store rolls such a change out over several cycles, so a burst can
  span hours. Decide whether alerts like these are grouped ("Sale ended on
  104 products in the US"), and how, for each recipient's own subscriptions
  rather than for everything. Restocks must never wait for a group to form.
- **Choosing what notifies.** The owner's alerts need the same choices a
  user's do: by event kind (new, restock, price), by source (watch list or
  discovered), by region and category, price drops only above a minimum
  percentage, and perhaps different destinations for different kinds.
  Decided: the owner becomes a subscriber like anyone else, with the ntfy
  topic kept alongside for now as a sanity check (see
  [the owner's alerts](plan-subscriptions.md#the-owners-alerts)).
- **Limits and fairness.** Restocks sell out in minutes, so delivery latency
  matters; rate limits and batching per user; unsubscribe from every message.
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
  `UNREGISTERED`, web push 404 or 410), or the list fills with dead ones.
- **Deep links** to the product page or the store's buy link.

## Static publish

Delivery is outside the static tier. The published snapshot's event feed
(`events-recent.json`) could drive it from the public side. The installable
web app (phase 1) and the bundled app UI (phase 2) are both the static UI
build.
