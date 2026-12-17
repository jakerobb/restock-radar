# UI roadmap

What is not built yet. What exists is in [README.md](../../README.md#web-ui),
[DESIGN.md](../../DESIGN.md) and [the build plan](../build-plan.md); how alerts
work is in [subscriptions](../subscriptions.md), and what is left of them in
[docs/todo](README.md).

The goal is to turn the collected data into something people can use: find
products by what they must do, plan a system from them, and be told when they
are available. The finder, the build plan with its checks and finders, the
recommended setups and alerts on specific products are built; what follows is
what is left.

## Principles

- **One requirement language.** A *requirement* ("has a 10GbE PoE+++ port",
  "6 GHz radio", "PoE budget >= 200 W", "fits a 10-inch rack") is the common
  currency. The finder takes requirements from the user, saved searches store
  them, and the system builder generates them.
- **Unknown is not false.** Matching has three outcomes: matches, doesn't match,
  can't tell. Products that can't be told are shown in their own group, never
  dropped silently.
- **Explain every answer.** A match says which port or radio satisfied which
  requirement; a recommendation says why it was chosen and what it assumed.
  Wrong advice costs more than a missing field.
- **Published values stay visible.** Wherever an override changes a value, the
  published value is shown beside it.
- **The browser filters; the API stays light.** The UI fetches the whole
  derived catalogue once and matches locally; the public site reads the same
  data from a static snapshot. A server-side `/v1/find` is added only if a
  non-browser client needs it.
- **Live price and stock is the edge.** Static design tools can't say "this
  build is in stock now for $X". Everything that recommends products shows
  current availability.

## Saved searches and plan watches

Alerts on specific products and variants are built: public visitors subscribe
from the web app under an anonymous subscriber ID and get web push
([DESIGN.md](../../DESIGN.md#push-alerts)). Plans stay in the browser.

So are alerts for a whole plan: "tell me when everything in this build can be
had", and optionally when any line comes back or its price drops. The watch
holds the plan's lines still to buy and follows the plan as it is edited
([stock watch for a full plan](../build-plan-watch.md)). A limit on the plan's
total and substitutes are left out.

One kind of alert is left, lower priority and building on those
subscriptions:

- **Saved searches:** a set of requirements plus optional limits ("under $X",
  "in stock") that alerts when a matching product becomes available or drops
  below the limit, which extends the radar's job from a watch list to needs.
  A draft design is in [saved-search alerts](saved-search-alerts.md).

## Alternatives

On the product page: cheaper or in-stock products with similar derived specs.
The plan's finders already replace a sold-out switch, rack or controller in a
plan, but a product page offers nothing like it.

## 10-inch racks

Rack space, depth, posts and rails are checked against the racks in a plan,
"Find a rack" suggests one, and the finder takes "a rack that holds this
equipment" as a requirement ([build plan](../build-plan.md#rack-fit)). Width
isn't checked, so a 10-inch rack isn't told apart from a 19-inch one. Adding it
means a usable-width rule for 10-inch racks, checked against each product's
sorted dimensions.

## System builder

Not a monolithic wizard. The builder is a **requirement generator**; the finder
is the **engine**; a **bill-of-materials step** assembles the results.

Much of it exists in another shape: the build plan checks PoE, ports, rack
space, NVR storage and controllers, and each shortfall offers a finder that
suggests the cheapest product that fits, the cheapest in stock, or the one with
the most room ([build plan](../build-plan.md#the-finders)). `/recommendations`
offers starting sets, and devices that aren't store products (a NAS, wall
drops) can be added to a plan. What is left is asking the questions and turning
the answers into requirements:

- ISP speed and WAN type: gateway ports and an IDS/IPS throughput at least the
  ISP speed. The gateway finder takes a minimum throughput, but nothing asks for
  the ISP speed.
- Wi-Fi coverage: area in sq ft or m² against AP `coverage_m2`, as a labelled
  heuristic. The access point finder doesn't work coverage out. No floor-plan
  or RF modelling; Ubiquiti has its own design tools.
- Camera retention: a number of days that the NVR's storage must hold. Today the
  NVR check says how many days the chosen drives hold, but takes no target.
- Budget tiers for the whole system (cheapest that meets the need, balanced
  with headroom, future-proof with 10G and 6 GHz), rather than per finder.
- Curated rules the specs don't contain kept as data, not code. What a
  rack-mount accessory holds, an open frame's posts and the hosted controller's
  applications are stated in the code today, and SFP modules and cables aren't
  matched: the plan notes a link that needs a module but doesn't add one.

Roles (gateway, switches, APs, NVR) are mostly independent, so a greedy or
brute-force pick per role is enough; no solver. Every pick explains itself and
lists its assumptions.

## Camera bitrate

The store publishes no camera bitrate, so the NVR check estimates one by
resolution class (H.264: HD 3, 2K 6, 4K 12 Mbps, times the sensors). A camera
with a "Recording Bitrate" fact added as an override uses that instead
([DESIGN.md](../../DESIGN.md#nvr-storage-and-retention)). What is left is tuning
the estimates against the UniFi capacity calculator by hand and recording the
findings as such overrides, with a `source_url`, so they are visible, editable
and attributable.

## Open questions

- The usable-width rule for a 10-inch rack.
