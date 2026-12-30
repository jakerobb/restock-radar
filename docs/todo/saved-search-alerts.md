# Saved-search alerts

**Deferred:** Jake hasn't decided whether to build this. The daily to-do skill
should ignore this file.

Status: a draft design, **lower priority**. It comes after the first version
of [alert subscriptions](../subscriptions.md), which alerts on specific
products and variants, and builds on it. Nothing here is scheduled.

A saved search alerts on any product that fits a need ("a switch with eight
10GbE ports and PoE+, under $600"), not on a named one. It uses what the
first version builds: the [subscriber ID](../accounts.md), the delivery
targets and sending in [notifications](../notifications.md), and the
matching on the home server. It counts as one subscription toward the cap,
however many products it matches. The idea is in
[ui-roadmap.md](ui-roadmap.md#saved-searches-and-plan-watches).

## What one holds

- The Find page's product type, requirements and text query (`type`, `r` and
  `q` in `FindSearch`), with the requirements in their existing text form
  (`serializeRequirement`).
- A price limit, optional.
- A name, optional; otherwise the requirements' own description
  (`describeRequirement`).

Not the Find page's sort, columns or compare list. The region is the
subscriber's home region, or any, as for other subscriptions. "A rack that
holds this equipment" (`holds`) isn't allowed at first: judging it needs the
whole catalog, and it belongs to plans more than to searches.

## When it alerts

When a product **enters its results**: it meets every requirement, a variant
is in stock in the region, and that variant is at or under the price limit,
where just before the event none was. That covers a restock, a price drop
below the limit and a new product. Entering its results is a saved search's
one event; the event table in [alert subscriptions](../subscriptions.md#events)
is for products and variants.

It is checked only when a stock, price or new-product event arrives for that
product, against the product's specs at that moment. A re-derived or
overridden spec alone never alerts, so a change in how specs are read can't
set off hundreds of alerts at once.

**Unknown is not a match.** A requirement the specs don't settle ("unknown"
in `judge`) doesn't count, or a product whose specs can't be read would alert
every search it might fit. The Find page still shows such products as it does
now.

**Grouping.** A match that a restock brought in goes out at once, as any
restock does. Matches from a new product or a price drop are grouped with the
subscriber's price events, over the same short window
([grouping](../subscriptions.md#grouping)).

## Judging requirements in Go

Requirements are judged only in the UI today (`judge` in
`ui/src/lib/requirements.ts`). The home server derives the specs but doesn't
judge them, so the judging is ported to Go in a package of its own, with a
parser for the text form. A shared file of cases (requirement text, specs,
expected verdict) runs in both the TypeScript and the Go tests, so the two
can't drift apart.

Each event is judged against the saved searches in its region: one product's
specs against each search. At hundreds of events a day and thousands of
searches that is trivial; nothing needs an index.

## Creating and editing one

- **From the Find page:** "Alert me" saves the current search, asking for a
  name and a price limit.
- **From a product page:** "Alert me about products like this" opens the same
  dialog, filled with the product's type and requirements describing what it
  has: its fastest ports and how many, its PoE output, its radios, its main
  numbers. Each can be removed or loosened before saving, and the price limit
  starts at the product's current price. That asks for "this, or anything as
  good, under $X"; the product itself matches, so its own restock alerts too.
- **Turning a product into requirements** can start from `requirementsFor` in
  `ui/src/lib/alternatives.ts`, which the product page's alternatives use
  ([DESIGN.md](../../DESIGN.md#alternatives)). It returns sets, any one of
  which will do: a gateway has one for each of its jobs. Some of what they ask
  (camera resolution, an NVR's cameras, the applications a console runs) has
  no text form yet, since the Find page doesn't offer it.
- **Editing:** the app's subscription list shows each saved search by its
  name and description; opening one loads it into the Find page, and saving
  there updates it.

## What the plan must still answer

- **Requirements from a product.** Which of a product's specs the product
  page proposes as requirements, for each type of product. The alternatives'
  choice is a first answer, but it leaves out kinds of product and suits
  matching more than editing.

## Static publish

The Find page and the "Alert me" dialogs are part of the static UI; storing a
saved search is the public service's, and matching and sending the home
server's, as for every subscription.
