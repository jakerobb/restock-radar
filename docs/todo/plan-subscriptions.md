# Plan: alert subscriptions

Status: needs a plan. Nothing is decided.

What a user can ask to be alerted about. The owner's own alerts are config
(one ntfy topic for every event, a stopgap; see [notifications](plan-notifications.md));
visitors have no way to subscribe to anything. This doc is about *what* is
subscribed to; [notifications](plan-notifications.md) is about how alerts are
delivered, and [stock watch for a plan](plan-stock-watch.md) is the
whole-plan case.

## What the plan must answer

- **What can be subscribed to.** A product (one region or any); a variant;
  a saved search (requirements plus limits, as in
  [ui-roadmap.md](../ui-roadmap.md#saved-searches-and-alerts)); a category or
  new products in a region; a plan.
- **Which events.** Restock, out of stock, price drop (with a minimum drop or
  a price limit), new product. Defaults per kind of subscription.
- **Where subscriptions live.** With an [account](plan-accounts.md), or
  anonymously tied to the delivery target (a web push subscription or an ntfy
  topic is enough to send to, and could carry its own list).
- **Where they are matched.** The home server sees every event first but
  should stay private; the public side could match against each published
  snapshot's events. Matching saved searches needs the derived specs, which
  the snapshot has.
- **Managing them.** A list to review, pause and remove; one-click
  unsubscribe from every alert; expiry for subscriptions nobody has touched.
- **Limits.** How many per user, and grouping when many match at once (see
  Volume in [notifications](plan-notifications.md)).

## Static publish

The static site can show the subscribe controls and read the data, but
storing subscriptions and sending alerts needs the stateful side.
