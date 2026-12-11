# Describe devices and drops in a plan

The switch finder sizes switches from what is in the plan: the ports that
plan products need. Devices that aren't UniFi products (a desktop, a TV, a
NAS, wall drops to rooms) aren't counted, so a plan can pass its checks and
still be a few ports short. The finder's "Find a switch" is offered even when
nothing is short for this reason, but it can't know how many more ports to
leave.

## Fix

Let the user add devices or drops to a plan, each given only:

- port type (RJ45 or SFP/SFP+/SFP28...);
- speed (1, 2.5, 10 GbE...);
- optionally PoE class or watts, which also feeds the PoE budget check;
- a count, and an optional name ("Office drops", "NAS").

They count as port demand in [`planChecks`](../../ui/src/lib/planChecks.ts)
and [`switchFinder`](../../ui/src/lib/switchFinder.ts) like the plan's own
devices, appear in the topology, and have no price or stock.

The UI roadmap's system builder (in [ui-roadmap.md](../ui-roadmap.md#system-builder))
already plans "a few generic types (laptop, TV)" next to the catalogue
picker; this is the first piece of it, kept to port type and speed.

## Open questions

- Should generic presets (desktop: RJ45 1 GbE; NAS: RJ45 10 GbE) exist, or
  only the raw fields?
- Do devices go in the plan list with products, or in a section of their own?
- The share link needs a record type for them (see `encodePlan`).

## Static publish

No conflict; plans live in the browser.
