# Third-party equipment: what's left

Third-party switches, gateways and racks can be described in a plan (see the
paragraph on them in [DESIGN.md](../../DESIGN.md), after devices and drops):
the switch, gateway and rack checks count them, with no price or stock. What
the first version leaves out:

- **Rack width.** A rack is taken to fit whatever goes in it, 19" or 10". No
  check knows a product's width yet, so asking a rack's would check nothing.
- **Other roles.** Access points, an NVR or a controller of another make. A
  self-hosted Network controller is already covered by Hosting.
- **Power draw.** A third-party switch or gateway takes an outlet, but its own
  draw isn't asked, and a switch powered over PoE isn't offered.
- **Placing devices behind a third-party switch** on purpose: the topology
  places them where the checks find a port, as for any switch.

## Static publish

No conflict; plans live in the browser.
