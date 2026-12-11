# Keep a replaced item's place in the list

Changing the drive size in the picker under an NVR moves the drive line to
the end of the plan. The picker calls `addOn`, and
[`setAddOn`](../../ui/src/lib/plan.ts) takes out every line of the other
options and then `addLine`s the chosen one, which appends it. Choosing a
linked product on its item's row (a Cloud Gateway's 1 TB or 2 TB SSD) goes
through the same function and moves the same way.

Changing the size on the drive's own row doesn't: that is `swapProduct`, which
uses `replaceLine` and keeps the place.

## Fix

In `setAddOn`, when the plan already has a line for one of the options, put
the chosen product's line in that line's place instead of removing it and
appending. Only when none is there yet does the new line get added (and,
with [associated components under their item](plan-attached-components.md),
where it is added matters less).

The same append happens in two smaller cases worth fixing alongside:

- **Finders opened without Replace.** "Find a switch" and the other shortfall
  finders can propose replacing lines already in the plan;
  [`PlanPage`](../../ui/src/components/PlanPage.tsx) handles that as
  `mine.remove` for each and then `mine.add`, which appends. Routing it
  through `substitute` would keep the first replaced line's place.
- **Extra lines from a substitution.** When one switch is replaced by two,
  `substituteLine` appends the second rather than putting it after the first.

Add a test in `plan.test.ts` that changing an NVR's drive size keeps the
drive line's index.

## Static publish

No conflict; this is UI only.
