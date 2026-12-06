# Batch store-wide price changes

When the store changes many prices at once, every variant gets its own
notification. Black Friday ended over two days: on November 30, 2026, 129
variants went back to the regular price in 5 regions, and on December 1 another
104 did, while a memory surcharge was added to 163 more across 8 regions. That
was 398 price notifications in two days, each saying much the same thing.

This is separate from [choosing which events notify](notification-filters.md):
filters decide whether an event is sent at all, while batching decides how the
events that are sent are grouped.

## Fix

When `flush` finds many pending price events in one region that changed the same
way (a sale starting or ending, the same surcharge added or removed, as
`DescribeChange` words them), send one notification for the group: "Sale ended
on 104 products in the US", naming the watch-list ones, with a link to the UI
filtered to them. Each event is still recorded, and marked notified with the
group's send. A group needs a threshold (10 events, say) so that one product's
variants changing together aren't batched.

The store rolls a change out over several cycles, so a batch can span hours.
Options:

- group only what is pending at each flush, so a long rollout sends a few
  batches rather than one;
- send the first few events of a kind on their own and summarise the rest;
- hold price events back for a few minutes to gather a batch. Restocks are
  never held back, since they can be gone in minutes, and price changes
  rarely are.

Each event's context could also say it was part of the batch ("One of 104
products whose sale ended today."), which would carry into the UI's last-change
text.

## Static publish

No conflict; notifications stay on the private server. A batch phrase in the
event context would reach the static files the same way the context does.
