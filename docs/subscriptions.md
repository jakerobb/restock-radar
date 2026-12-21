# Alert subscriptions

Status: built, December 2026. The subscriber service stores them (see
[`worker/`](../worker/README.md#api)), and the home server matches them and
sends the alerts, grouping price alerts as below (see
[DESIGN.md](../DESIGN.md#push-alerts)). The public web app subscribes and
manages them (see the
[static publish](static-publish.md#6-public-ui-build)). A
subscription to a product the store drops is removed, and its subscriber
told. The first version is alerts on specific products and variants, and on
[new products](#new-products); their events, matching and limits are below. A subscription
names a product by its id, the same in every region, and a variant by its
SKU, since a variant's id differs between regions.

What a user can ask to be alerted about. This doc is about *what* is
subscribed to; [notifications](notifications.md) is about how alerts are
delivered, [accounts](accounts.md) about the subscriber ID that holds the
subscriptions, and [stock watch for a plan](build-plan-watch.md) about the
whole-plan case.

## Direction

### What can be subscribed to

The first version alerts on products the radar already tracks, for their
stock, their price or both:

- **A product**: all of its variants.
- **A variant**: one of them. Variants are often colors (access points,
  cameras), and for many people the wrong color is no use, so an alert for a
  color they won't buy is noise.
Later, each its own design (see [docs/todo](todo/README.md)):

- **[Saved searches](todo/saved-search-alerts.md)**: requirements plus optional
  limits, alerting on any product that fits a need rather than a named one.
- **[New products](#new-products)**: built, December 2026; below.
- **[A whole plan](build-plan-watch.md)**: built, December 2026.

### Events

Every stock and price event the radar records can be subscribed to, and
the restock and pre-order launch dates the store publishes; a subscription
can be for stock, price, dates or any of them. Defaults for a new
subscription:

| Event | Default |
| --- | --- |
| Restock (status becomes Available) | on |
| Price drop, with an optional minimum (a percentage, or a price limit) | on |
| Sold out (status leaves Available) | off |
| Other status changes (Coming Soon and the like) | off |
| Price increase, a surcharge added included | off |
| Restock or pre-order launch date set or moved (one cleared isn't alerted) | off |

A price event carries its reason (sale started or ended, surcharge added or
removed) where the radar knows one, as it does today.

The radar's other kind of event, a new product, can't apply to a product
already tracked; it belongs to [new-product alerts](#new-products).

### New products

A subscriber can turn on an alert for every product the radar finds new: one
it hadn't seen before, in a category it already reads (the first read of a
category, or of a region, is silent, so those products aren't new). They are
off by default, and an ID has them or not: a switch at the top of the Alerts
page, which asks which store, as Get alerts does for a product.

- **Regions.** The store the site shows, or any. The store lists a product in
  each region as a new product of its own, so for any region a product alerts
  once, from the first store to list it.
- **Grouping.** A launch, or a new category and everything in it, arrives as
  a burst, so the new products found together go as one alert ("5 new
  products"), opening the web app's product list. One goes as itself,
  opening its page. They aren't held for more, as price alerts are: a new
  product is news worth having soon, sometimes on sale at once.
- **Not by category.** Narrowing them to some categories would need the
  store's categories offered in the dialog and matched at home; not built.

### Regions

The device picks a home region once; each subscription uses it unless set to
"any region". A product or variant subscription in one region doesn't match
the same product in another.

### Where subscriptions live

On the server only, under the subscriber ID
([accounts](accounts.md#what-the-server-stores-per-id)). The device reads
the list from there; there is no copy on the device to keep in sync.

### Where they are matched

On the home server. It sees every event first and already has the durable,
retried outbox, so restocks go out with no wait for a publish. The
subscriptions and delivery targets, grouped by each subscriber's own key, are registered with the public
service, and the home server pulls them from it: its connections stay
outbound only, and the LAN stays closed. The cost is a copy of that data on
the home server. How the pull works is under
[sync with the home server](accounts.md#sync-with-the-home-server).
This settles "Who sends" in [notifications](notifications.md): the home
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
  ([accounts](accounts.md#expiry-and-deletion)).

### Limits

About 100 subscriptions per ID, one set of new-product alerts, and about 10
delivery targets ([abuse controls](accounts.md#abuse-controls)). At the cap, the
subscribe button says so and links to the subscription list, to remove some
first.

### The owner's alerts

The owner becomes a subscriber like anyone else: the watch list becomes
product subscriptions under the owner's ID. Alerts for every new product are
[new-product alerts](#new-products), which the owner turns on in the web app
like anyone else. The ntfy topic kept sending every event alongside, as a
sanity check, until push was trusted; since December 2026 it carries only the
owner's warnings ([DESIGN.md](../DESIGN.md#push-alerts)).

Built (December 2026, see [DESIGN.md](../DESIGN.md#push-alerts)): the home
server holds the owner's ID (`push.owner_id`) and keeps the products the
owner put on the watch list (config or web UI, not discovered ones)
subscribed under it, adding and removing subscriptions as the list changes.
What the owner changes in the web app wins. That makes the owner's the one
ID the home server sees (see
[accounts](accounts.md#the-owners-access-stays-separate)); the owner
chose that over subscribing by hand, so a product added on the LAN is
subscribed with nothing more to do.
