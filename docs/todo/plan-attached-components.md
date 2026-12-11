# Keep associated components under their item

Things the plan adds because of another line go to the end of the list:
an NVR's drives (`addOn` / `setAddOn` in [`plan.ts`](../../ui/src/lib/plan.ts)),
a power adapter chosen on a line's power menu (`ensureQty`), and a linked
product such as a Cloud Gateway's SSD. In a long plan they end up far from the
item they belong to.

## Fix

Show each associated line directly under its item, indented, with a hint of
what it belongs to ("for UNVR"). Options for how:

- **Order on insert:** add the line right after its item instead of at the
  end. Simple, but the link is lost once lines move, and one adapter or drive
  type can serve several items.
- **Group at render:** keep the stored order, and when drawing the list, put
  each line that only serves one item under that item. A line serving several
  (one adapter product for three switches) stays at the top level, or shows
  under the first with a note.

Group at render keeps the stored plan and share links as they are, so it's
the likelier choice. The relationships are already known: the drive picker
reads the NVR's bays, the power menu knows its adapter, and products carry
`linked`.

## Static publish

No conflict; this is UI only.
