# Third-party gateways, switches and racks

Real networks are often mixed: a MikroTik switch, an OPNsense or pfSense
router, a rack bought anywhere, with UniFi access points and cameras. A plan
can hold only products from the UniFi store, so such a setup can't be planned:
the role and port checks in [`planChecks`](../../ui/src/lib/planChecks.ts)
see a missing gateway or too few ports, and the finders suggest UniFi products
to fill the gap.

## Goal

Leave room for heterogeneous setups. No pricing and no stock for third-party
items: they are there so the rest of the plan's checks are right.

## Ideas

Not decided. One shape: a plan line the user describes, with only the facts
the checks need:

- **Gateway:** WAN and LAN ports (count, type, speed, PoE out if any). It
  fills the gateway role only; UniFi Network then needs a controller from
  elsewhere (self-hosted, a Cloud Key, UniFi hosting).
- **Switch:** ports by type and speed, PoE ports and budget, uplinks.
- **Rack:** width (19" or 10"), height in U, depth.

Checks run on what was given and say what they can't check (Unknown is not
false, as in [ui-roadmap.md](../ui-roadmap.md#principles)): no adoption into
UniFi, no power draw unless given. A described line has no price, isn't in
the totals or store cart, and is never offered by a finder.

Related pieces that already exist:

- **Hosting** (`hosting`, running a role yourself) is the nearest thing: a
  third-party gateway could be a richer form of it.
- **Owned** counts mark store products already owned; a third-party item is
  in effect always owned.
- **Devices and drops** (`ui/src/lib/devices.ts`) describe port demand the
  same way (port type, speed, PoE), and stand in for products in the checks as
  lines with a made-up specification; a third-party item could do the same.

## Open questions

- How much does a third-party item need to say for the checks to be useful,
  and what is the least the user can enter?
- Does a third-party switch appear in the topology, and how are UniFi
  devices placed behind it?
- The share link encodes store variants by number; described items need a
  new record type in `encodePlan`.
- Which other roles are worth the same later (NVR, access points)?

## Static publish

No conflict; plans live in the browser.
