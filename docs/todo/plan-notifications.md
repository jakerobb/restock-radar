# Plan: notifications for users

Status: needs a plan. Nothing is decided.

Notifications today go to the owner only: every event goes to one ntfy topic.
That topic is a stopgap until this is designed, so it isn't being refined
(no filtering or batching on it); those questions belong here. Users of a
public site would want their own alerts for products, saved searches and
[plans](plan-stock-watch.md). DESIGN.md lists per-user subscriptions, device
tokens and APNs/FCM as out of scope until this is designed, and ui-roadmap.md
leaves delivery as an open question.

## What the plan must answer

- **Channels.** Per-user ntfy topics (free, no account needed, but the topic
  name is the only secret); web push from the site (needs a service worker
  and a push service, works without an app); email (needs a sender and
  deliverability work); Discord or Slack webhooks; SMS (costs per message).
  Pick one to start.
- **What can be subscribed to** is its own question: see
  [alert subscriptions](plan-subscriptions.md).
- **Who sends.** The home server already has a durable, retried outbox for
  ntfy. Sending to users from it keeps one sender but means user data on the
  home server; sending from the public side keeps the LAN private but needs
  the events published to it.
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
  percentage, and perhaps different destinations for different kinds. Whether
  the owner's alerts become subscriptions like everyone else's or stay config
  is part of this.
- **Limits and fairness.** Restocks sell out in minutes, so delivery latency
  matters; rate limits and batching per user; unsubscribe from every message.
- **Cost.** Which channels are free to run (ntfy, web push) and which cost
  per message (SMS, some email providers).

## Static publish

Delivery is outside the static tier. The published snapshot's event feed
(`events-recent.json`) could drive it from the public side.
