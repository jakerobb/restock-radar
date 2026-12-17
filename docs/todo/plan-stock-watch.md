# Plan: stock watch for a full plan

Status: needs a plan, **lower priority**: whole-plan watches come after the
first version of [alert subscriptions](../subscriptions-plan.md), which alerts
on specific products and variants. The other plans settle where a watch
lives, where it is evaluated and how it is delivered (below); what triggers
an alert and substitutes are open.

The radar watches products; a user's question is usually about a whole plan:
"tell me when everything in this build is in stock", or "when the whole build
is under $X". The plan page already shows stock and totals for each line, but
only while the page is open.

## What the plan must answer

- **What triggers an alert.** All lines in stock at once (in the plan's
  region); any line coming back; the total dropping below a limit; a line's
  price dropping. Owned lines are ignored.
- **Substitutes.** If one switch is out but an equivalent is in stock, does
  that count? The finders can tell what would fit, so "the plan can be built
  now" could allow swaps, labelled as such.
- **Where the plan lives.** Settled: in the subscription, as the encoded
  plan the share link already uses (`encodePlan`), under the subscriber ID
  ([accounts](../accounts-plan.md#what-the-server-stores-per-id)). Saved plans
  stay on the device.
- **Where it is evaluated.** Settled: on the home server, which matches every
  subscription as events arrive
  ([subscriptions](../subscriptions-plan.md#where-they-are-matched)).
- **What a plan watch costs to run.** Evaluating each watch on every event is
  cheap at small scale; check how it grows.
- **How it is delivered.** Settled: as any alert, by push
  ([notifications](../notifications-plan.md)).

It sits beside [saved-search alerts](plan-saved-searches.md): a saved search
is a requirement set, a plan watch is a set of products.

## Static publish

The static tier can show a plan's current availability; alerting needs the
stateful side.
