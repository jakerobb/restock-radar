# Plan: stock watch for a full plan

Status: needs a plan. Nothing is decided.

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
- **Where the plan lives.** Plans are in the browser. Watching one needs it
  stored server-side (needs [accounts](plan-accounts.md)), or encoded in the
  watch itself: the share link already encodes a plan compactly
  (`encodePlan`), so a watch could be a share link plus a delivery target,
  with no account.
- **Where it is evaluated.** The poller knows every change as it happens, but
  stays at home and private. Either the home server evaluates watches and
  sends alerts (it already sends ntfy), or the public side evaluates them
  against each published snapshot.
- **What a plan watch costs to run.** Evaluating each watch on every event is
  cheap at small scale; check how it grows.
- **How it is delivered.** See [notifications](plan-notifications.md).

This generalises the saved searches in [ui-roadmap.md](../ui-roadmap.md#saved-searches-and-alerts):
a saved search is a requirement set, a plan watch is a set of products.

## Static publish

The static tier can show a plan's current availability; alerting needs the
stateful side.
