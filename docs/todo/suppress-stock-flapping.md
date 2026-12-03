# Suppress stock flapping

Some variants flip between in stock and sold out many times a day. In the week
to December 2, 2026 there were about 1,200 events (768 stock changes); one
variant changed status 20 times, and 40 changed 5 or more times. Each flip is a
notification.

## Fix

Delay stock notifications briefly (a few minutes, configurable) and drop a
pair that cancels out: sold out, then back in stock within the window, sends
nothing, or one "briefly sold out" message. Keep recording every event; only
the notification is held back, so history stays accurate.

Worth checking first whether the flips are real or the store's categories and
product pages disagreeing, since both are read in one cycle.

## Static publish

No conflict, as long as events themselves aren't suppressed: the public
history is built from them.
