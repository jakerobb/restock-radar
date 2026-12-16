# To do

Improvements found in a review of the code and the live deployment (December
2026), one per file. None of them is covered by [DESIGN.md](../../DESIGN.md) or
the other plans in [docs](..). Each says how it relates to the
[static publish plan](../static-publish-plan.md), since the public site will
read static JSON, not this server.

Features:

- [Publish a static snapshot](static-publish.md)
- [Third-party equipment: what's left](third-party-equipment.md)

Planned, for public alerts:

- [Accounts without identity](plan-accounts.md)
- [Alert subscriptions](plan-subscriptions.md)
- [Notifications for users](plan-notifications.md)

Later, lower priority:

- [Saved-search alerts](plan-saved-searches.md)
- [Stock watch for a full plan](plan-stock-watch.md)

## Build order for public alerts

1. **Static publish**, steps 1 to 6 and 8 of its
   [plan](../static-publish-plan.md#implementation-order). Done: the site is
   live on `restock-radar.dev`, read-only. Step 5 found that a Worker route on
   `/api/*` works in front of the site, so the subscriber service lives at
   `restock-radar.dev/api/`.
2. **Subscriber service:** the Worker and D1, with registration, abuse
   controls and the change feed
   ([accounts](plan-accounts.md#where-it-runs-a-cloudflare-worker-with-d1)).
   Built in [`worker/`](../../worker/README.md), and live, December 2026.
3. **Push sender on the home server:** web push with VAPID keys, an outbox per
   delivery target, expiry, collapsing and pruning
   ([notifications](plan-notifications.md#robustness)), and the sync with the
   Worker ([accounts](plan-accounts.md#sync-with-the-home-server)). Built in
   `src/internal/push`, December 2026
   ([DESIGN.md](../../DESIGN.md#push-alerts)), and on since December 2026.
4. **Installable web app and subscribe controls:** step 7 of the static
   publish plan. Built, December 2026
   ([plan](../static-publish-plan.md#6-public-ui-build)).
5. **The owner's alerts as a subscriber ID:** the watch list becomes product
   subscriptions, with ntfy kept alongside
   ([subscriptions](plan-subscriptions.md#the-owners-alerts)). Built, December
   2026; on once `push.owner_id` is set in the cluster.
6. **Subscriptions to dropped products:** when the store drops a product,
   remove the subscriptions to it and tell each subscriber once
   ([subscriptions](plan-subscriptions.md#managing-them)). Not built: until
   it is, they stay, alert on nothing and count against the limit.
7. **Store apps**, only if phase 1 falls short
   ([notifications](plan-notifications.md#phase-2-store-apps-if-phase-1-falls-short)).
