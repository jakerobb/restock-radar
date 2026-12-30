# Third-party equipment: what's left

Third-party switches, gateways and racks can be described in a plan (see the
paragraph on them in [DESIGN.md](../../DESIGN.md), after devices and drops):
the switch, gateway and rack checks count them, with no price or stock. What
the first version leaves out:

- **Other roles.** Access points, an NVR or a controller of another make. A
  self-hosted Network controller is already covered by Hosting.
- **Placing devices behind a switch** on purpose, third-party or not: the
  topology places them where the checks find a port. The design is
  [below](#choosing-what-a-device-plugs-into).

## Choosing what a device plugs into

What a device plugs into often depends on where it is in the building: two
cameras in the garage are on the garage's switch. A plan can't say so. The checks
may put them on another switch, and pass when the one they are really on can't
power them.

- **The choice.** Each row that needs a port gets "Plugs into": "Automatic", as
  now and the default, or any switch or gateway in the plan. It isn't only for
  third-party ones, since where a device is has nothing to do with who made the
  switch.
- **It is firm.** A device goes on what was chosen or nowhere. When that has no
  port or power left for it, the check fails and names the switch, rather than
  moving the device. Devices with a choice get their ports before the automatic
  ones, so those can't take them.
- **A whole row at a time.** All four of "4 × U7 Pro" go on the same switch. When
  the row chosen is several of a switch, they may go on any of those.
- **Devices only.** What a switch uplinks to stays automatic: choosing that could
  make a loop.
- **PoE injectors** may still power a device with a choice, plugged into the
  switch chosen for it.
- **The finders** keep to the choices when they try something in the plan. One
  that replaces the chosen switch moves the choice to its replacement.
- **Kept with the plan** and in its share link, as a new kind of entry. Links made
  before it read as all "Automatic". Removing the chosen switch puts its devices
  back to "Automatic".

PoE ports and the other network ports are given out separately (`poeCheck` in
`ui/src/lib/planChecks.ts`, and `ui/src/lib/netPorts.ts`), so both have to keep to
the choice.

Left out at first: splitting a row between switches, and choosing uplinks.

## Static publish

No conflict; plans live in the browser.
