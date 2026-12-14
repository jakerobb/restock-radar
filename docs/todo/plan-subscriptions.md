# Plan: alert subscriptions

Status: needs a plan. What can be subscribed to, the events, matching and
limits are chosen (below); saved searches' details and the sync between the
public service and the home server are open.

What a user can ask to be alerted about. Today the owner's alerts are config
(one ntfy topic for every event; see [notifications](plan-notifications.md)),
and visitors can't subscribe to anything. This doc is about *what* is
subscribed to; [notifications](plan-notifications.md) is about how alerts are
delivered, [accounts](plan-accounts.md) about the subscriber ID that holds the
subscriptions, and [stock watch for a plan](plan-stock-watch.md) about the
whole-plan case.

## Direction

### What can be subscribed to

- **A product**: all of its variants.
- **A variant**: one of them. Variants are often colors (access points,
  cameras), and for many people the wrong color is no use, so an alert for a
  color they won't buy is noise.
- **A saved search**: requirements plus optional limits, as in
  [ui-roadmap.md](../ui-roadmap.md#saved-searches-and-alerts). It turns the
  radar from a hand-picked watch list into "tell me when something that does
  this is available".

Later: new products in a category, and [a whole plan](plan-stock-watch.md).

### Events

Every kind of event the radar records can be subscribed to. Defaults for a
new subscription:

| Event | Default |
| --- | --- |
| Restock (status becomes Available) | on |
| Price drop, with an optional minimum (a percentage, or a price limit) | on |
| Sold out (status leaves Available) | off |
| Other status changes (Coming Soon and the like) | off |
| Price increase, a surcharge added included | off |
| New product (for a saved search, a new product that matches) | on, for saved searches |

A price event carries its reason (sale started or ended, surcharge added or
removed) where the radar knows one, as it does today.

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
subscriptions, IDs' hashes and delivery targets are registered with the public
service, and the home server pulls them from it: its connections stay
outbound only, and the LAN stays closed. The cost is a copy of that data on
the home server. This settles "Who sends" in
[notifications](plan-notifications.md): the home server sends.

Matching a saved search needs the derived specs, which the home server has.

### Grouping

- **Restocks go out at once**, always, one alert each.
- **Price events** for one subscriber are held for a short window (about 10
  minutes) and sent as one alert when several land together ("Sale ended on
  14 of your products"). One alone is sent as itself when the window closes.
- **Saved-search matches** are grouped the same way.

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

About 100 subscriptions per ID. A saved search counts as one, however many
products it matches.

### The owner's alerts

The owner becomes a subscriber like anyone else: the watch list and "every
new product" become subscriptions under the owner's ID. The ntfy topic stays
alongside them for now as a sanity check, sending what it sends today; when
it goes is a separate decision.

## What the plan must still answer

- **Saved searches.** What a saved search holds (the finders' requirements,
  a category, limits), how it is stored so it keeps working as the derived
  specs change, and how it is matched against each event cheaply.
- **Syncing to the home server.** How often the home server pulls, whether
  it pulls only changes, and how a new subscription reaches it quickly
  enough that its first restock isn't missed.
- **The cap.** Whether about 100 is right, and what a subscriber sees on
  reaching it.

## Static publish

The static site and the apps show the subscribe controls and read the data;
storing subscriptions is the public service's, and matching and sending the
home server's.
