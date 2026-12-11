# Keep the plan steady while quantities change

On the Plan page, changing a quantity can redraw the topology graph at a new
size. In the wide layout [`TopologyGraph`](../../ui/src/components/TopologyGraph.tsx)
sits above the plan and checks (`topologyCard` in
[`PlanPage`](../../ui/src/components/PlanPage.tsx)), so when it grows or
shrinks, the quantity box you are using moves out from under the pointer.
Clicking a spin button repeatedly then hits a different row, or nothing.

## Fix

Hold the topology panel at its current size while the pointer is over a
quantity box (`QtyInput`), or while one has focus, so the graph redraws inside
a fixed frame (scaled or scrolled to fit). When the pointer leaves, or focus
moves on, let the panel animate to its new height.

Details to settle:

- Whether the hold is per box or covers the whole plan table, since moving
  from one row's box to the next shouldn't release it in between.
- Keyboard use (arrow keys in a focused box) should hold it the same way.
- Respect `prefers-reduced-motion`: resize at once, with no animation.
- The narrow layout puts the topology below the plan, so the jump there is
  smaller; check whether it needs the hold at all.

A simpler alternative to try first: anchor the scroll position to the row
being edited (keep its offset from the top of the viewport the same across
the redraw), which fixes the jump without freezing the graph.

## Static publish

No conflict; this is UI only.
