# Stock watch for a full plan

Status: built, December 2026. The subscriber service stores plan watches
([`worker/`](../worker/README.md#api)), the home server matches them and
sends the alerts ([DESIGN.md](../DESIGN.md#push-alerts)), and the public
web app's plan page turns one on and keeps it in step with the plan.

The radar watches products; a user's question is usually about a whole plan:
"tell me when everything in this build is in stock". The plan page shows
stock and totals for each line, but only while the page is open. A plan watch
answers it while the page is closed.

## What was decided

- **What triggers an alert.** Three things, each switched on or off per
  watch:
  - **The whole plan can be bought**: every line still to buy is open at once
    (in stock, or open for pre-order with room in the line, as a restock
    counts it), where just before at least one wasn't. On by default. It
    alerts again only after the plan has stopped being buyable and become
    buyable again.
  - **A line comes back**: any line still to buy restocks. Off by default.
  - **A line's price drops**: any drop, grouped with the subscriber's other
    price alerts as a product's would be. Off by default.

  A total under a limit was considered and left out.
- **Owned lines are ignored.** Only what is still to buy (`qty - owned`) is
  uploaded; a plan with nothing left to buy can't be watched.
- **Substitutes: none.** A watch is for exactly the variants in the plan.
  Swaps the finders could suggest may come later, labelled as such.
- **Edits.** The watch follows the plan: the web app sends it again whenever
  the saved plan changes on the device that has it (lines, quantities, what is
  owned, its name), and removes it when that plan is deleted there. A watch
  that is new or changed starts from the plan's current state without
  alerting, so an edit that makes the plan buyable says nothing.
- **Where the plan lives.** In the watch, as its lines (product id, SKU,
  region, quantity) and name, under the subscriber ID. This replaces storing
  the share link's encoded plan (`encodePlan`): the home server would have had
  to port its decoder, and lines are what it matches on. Saved plans stay on
  the device; each watch carries the device's own id for its plan (`key`), so
  the device can find it, and an alert can open it.
- **Limits.** At most 20 watches per ID (as many plans as a device keeps),
  apart from the 100 subscriptions, and 100 lines per watch.
- **Where it is evaluated.** On the home server, which matches every
  subscription as events arrive
  ([subscriptions](subscriptions-plan.md#where-they-are-matched)).
  Line alerts join the alert a subscriber gets for the event anyway, so a
  product subscription and a plan line never send two. Whether a plan can be
  bought is checked for the plans whose lines had a change of status, after
  each batch of events: a few queries per plan, cheap at this scale.
- **How it is delivered.** As any alert, by push
  ([notifications](notifications-plan.md)).

It sits beside [saved-search alerts](todo/plan-saved-searches.md): a saved search
is a requirement set, a plan watch is a set of products.

## Not yet

- A line whose product the store drops leaves the plan unbuyable for good;
  the watch isn't told or changed. The plan page shows the line as no longer
  listed.
- Substitutes, and a limit on the plan's total.

## Static publish

The static tier can show a plan's current availability; alerting needs the
stateful side.
