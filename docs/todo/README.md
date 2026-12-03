# To do

Improvements found in a review of the code and the live deployment (December
2026), one per file. None of them is covered by [DESIGN.md](../../DESIGN.md) or
the other plans in [docs](..). Each says how it relates to the
[static publish plan](../static-publish-plan.md), since the public site will
read static JSON, not this server.

Bugs and performance:

- [Compression and conditional requests](api-compression.md)
- [ntfy auth errors drop notifications](ntfy-auth-errors.md)
- [Honour the store's `Retry-After`](honour-retry-after.md)
- [Poller state lost on restart](persist-poller-state.md)

Features:

- [Suppress stock flapping](suppress-stock-flapping.md)
- [Choose which events notify](notification-filters.md)
- [Price context in alerts](price-context-in-alerts.md)

Code and tests:

- [Smaller history](smaller-history.md)
- [Finder test gaps](finder-test-gaps.md)
