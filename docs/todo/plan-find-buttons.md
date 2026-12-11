# Rearrange the plan's Find buttons

The Find buttons sit in a row under the plan checks
([`PlanPage`](../../ui/src/components/PlanPage.tsx)) in the order they were
added: Find a switch (always), then Find a PoE injector, Find an NVR, Find a
rack and Find a gateway (or controller) when the checks find that shortfall,
then Find an access point and Find a camera (always).

## Fix

Put them in this order:

1. Access point
2. Camera
3. Gateway (the role finder; its label can be "a gateway or controller" or "a
   controller")
4. NVR
5. Switch
6. PoE injector
7. Rack

Shortfall buttons still appear only when there is a shortfall; the order
holds among whichever are shown.

Also consider showing an open finder's button as pressed rather than hiding
it, so the row doesn't reshuffle when a finder opens. Today each button
disappears while its finder is open.

## Static publish

No conflict; this is UI only.
