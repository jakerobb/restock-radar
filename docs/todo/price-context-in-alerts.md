# Price context in alerts

A price alert says the old and new price. It could say whether the price is
notable: "lowest in 90 days", "lowest since tracking began", "back to the
regular price". The events table already has what this needs.

## Fix

In `notify.FromEvent` (or the poller, before it), look up the variant's lowest
price over a window and add a phrase to the body, and raise the priority for a
new low. The same phrase could go in the product page's last-change text.

## Static publish

No conflict. If the phrase is also shown in the UI, compute it into the
existing responses (as `last_change` is), so the static files carry it.
