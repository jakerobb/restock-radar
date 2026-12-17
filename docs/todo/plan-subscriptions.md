# Plan: alert subscriptions

Status: the subscriber service stores them (built December 2026, see
[`worker/`](../../worker/README.md#api)), and the home server matches them and
sends the alerts, grouping price alerts as below (December 2026, see
[DESIGN.md](../../DESIGN.md#push-alerts)). The public web app subscribes
and manages them (December 2026, see the
[static publish plan](../static-publish-plan.md#6-public-ui-build)). A subscription to a product the store
drops is removed, and its subscriber told (December 2026, see
[DESIGN.md](../../DESIGN.md#push-alerts)). The first version is alerts on specific products and
variants; their events, matching and limits are chosen below. A subscription
names a product by its id, the same in every region, and a variant by its
SKU, since a variant's id differs between regions.

What a user can ask to be alerted about. Today the owner's alerts are config
(one ntfy topic for every event; see [notifications](plan-notifications.md)),
and visitors can't subscribe to anything. This doc is about *what* is
subscribed to; [notifications](plan-notifications.md) is about how alerts are
delivered, [accounts](plan-accounts.md) about the subscriber ID that holds the
subscriptions, and [stock watch for a plan](plan-stock-watch.md) about the
whole-plan case.

## Direction

### What can be subscribed to

The first version alerts on products the radar already tracks, for their
stock, their price or both:

- **A product**: all of its variants.
- **A variant**: one of them. Variants are often colors (access points,
  cameras), and for many people the wrong color is no use, so an alert for a
  color they won't buy is noise.
Later, each its own design:

- **[Saved searches](plan-saved-searches.md)**: requirements plus optional
  limits, alerting on any product that fits a need rather than a named one.
- **New products** in a category or region.
- **[A whole plan](plan-stock-watch.md).**

### Events

Every stock and price event the radar records can be subscribed to; a
subscription can be for stock, price or both. Defaults for a new
subscription:

| Event | Default |
| --- | --- |
| Restock (status becomes Available) | on |
| Price drop, with an optional minimum (a percentage, or a price limit) | on |
| Sold out (status leaves Available) | off |
| Other status changes (Coming Soon and the like) | off |
| Price increase, a surcharge added included | off |

A price event carries its reason (sale started or ended, surcharge added or
removed) where the radar knows one, as it does today.

The radar's other kind of event, a new product, can't apply to a product
already tracked; it belongs to new-product subscriptions, later.

### Regions

The device picks a home region once; each subscription uses it unless set to
"any region". A product or variant subscription in one region doesn't match
the same product in another.

### Where subscriptions live

On the server only, under the subscriber ID
([accounts](plan-accounts.md#what-the-server-stores-per-id)). The device reads
the list from there; there is no copy on the device to keep in sync.

### Where they are matched

On the home server. It sees every event first and already has the durable,
retried outbox, so restocks go out with no wait for a publish. The
subscriptions and delivery targets, grouped by each subscriber's own key, are registered with the public
service, and the home server pulls them from it: its connections stay
outbound only, and the LAN stays closed. The cost is a copy of that data on
the home server. How the pull works is under
[sync with the home server](plan-accounts.md#sync-with-the-home-server).
This settles "Who sends" in [notifications](plan-notifications.md): the home
server sends.

### Grouping

- **Restocks go out at once**, always, one alert each.
- **Price events** for one subscriber are held for a short window (about 10
  minutes) and sent as one alert when several land together ("Sale ended on
  14 of your products"). One alone is sent as itself when the window closes.

Grouping is per subscriber, over their own subscriptions, so a store-wide
change reaches each of them as one alert about what they follow.

### Managing them

- A list in the app to review them, change their events, pause or remove
  each, and remove all.
- Every alert links to its subscription, to change or remove it.
- A subscription to a product the store drops is removed, and its subscriber
  told once.
- No expiry for single subscriptions; an ID expires as a whole
  ([accounts](plan-accounts.md#expiry-and-deletion)).

### Limits

About 100 subscriptions per ID, and about 10 delivery targets
([abuse controls](plan-accounts.md#abuse-controls)). At the cap, the
subscribe button says so and links to the subscription list, to remove some
first.

### The owner's alerts

The owner becomes a subscriber like anyone else: the watch list becomes
product subscriptions under the owner's ID. Alerts for every new product wait
for new-product subscriptions (later); until then the ntfy topic carries
them. It stays alongside for now as a sanity check anyway, sending what it
sends today; when it goes is a separate decision.

Built (December 2026, see [DESIGN.md](../../DESIGN.md#push-alerts)): the home
server holds the owner's ID (`push.owner_id`) and keeps the products the
owner put on the watch list (config or web UI, not discovered ones)
subscribed under it, adding and removing subscriptions as the list changes.
What the owner changes in the web app wins. That makes the owner's the one
ID the home server sees (see
[accounts](plan-accounts.md#the-owners-access-stays-separate)); the owner
chose that over subscribing by hand, so a product added on the LAN is
subscribed with nothing more to do.

## Static publish

The static site and the apps show the subscribe controls and read the data;
storing subscriptions is the public service's, and matching and sending the
home server's.
