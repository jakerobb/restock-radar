# Choose which events notify

Every event for all 3,449 watched items (most of them discovered from category
pages, not chosen) goes to one ntfy topic. The only notification setting is
`failure_alert_after`.

## Fix

A `notify:` config section with rules that pick which events are sent:

- by kind (new, status, price);
- by source (config or UI watch list vs. discovered);
- by region and category;
- price drops only, with a minimum drop in percent.

Optionally route different rules to different topics, for example new products
to one topic and watch-list restocks to another.

This is a setting for the owner. It is separate from the per-user saved-search
alerts in [ui-roadmap.md](../ui-roadmap.md), which need accounts.

## Static publish

No conflict; notifications stay on the private server.
