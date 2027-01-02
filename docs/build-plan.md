# The build plan

`/plan` collects the products you intend to use, each with a variant and a
quantity, at live prices, with a total and whether it is all in stock. Nothing
is bought here. From the same derived specs it checks that the plan works: PoE,
ports, rack space, NVR storage and controllers. It can also suggest products
that fix what falls short.

## The toolbar

- **Which plan** is being edited, with a "⋯" menu of what can be done to it as a
  whole: rename it, start another, [mark what you own](#what-you-already-own),
  convert it to another region, clear it or delete it. Clearing and deleting ask
  first.
- **"Add"** opens a dialog with [everything that puts something in a plan](#adding-to-a-plan).
- **What is done with a finished plan** has buttons of its own: the UniFi cart,
  watching it (on the public site) and sharing it.

A shared plan has none of the first two: it can be converted, put in the cart and
shared.

## Adding to a plan

The "Add" dialog has a tab for each way to add something. It stays open, so
several things can be added in a row, and says what the last one was. Starting a
new plan opens it.

- **UniFi products** is a quick search (name, SKU, category; arrow keys and
  Enter, or click). What was typed stays, selected: typing starts another search,
  and Enter adds another of the same.
- **Devices & drops** and **Third-party gear** are described instead. After one is
  added, the name and the number start again and the rest is kept, for another
  like it.
- **Access points** and **Cameras** are [finders](#the-finders). What they suggest
  is worked out again after each one added.
- **The focus** goes to the first thing to type in on each tab. On a touch screen
  the finders don't take it, since the keyboard would cover what they suggest. A
  tab keeps what was typed in it while another is shown.
- **"Import from UniFi"** is in the corner and not a tab, since it makes a new plan.
- **On a phone** the dialog fills the screen, with "Done" and what was last added
  at the top, where the keyboard doesn't cover them.

## The rows

A row says what is in the plan and, in words under its name, what has been
chosen for it: "White · 2 owned · plugs into Garage switch". What was left alone
(nothing owned, "Automatic") isn't mentioned. The words are a button that opens
the row's options: its variant, power, drives, what is sold with it, what it
plugs into and how many you already own, and the ways to replace or remove it.
Only the quantity can be changed without opening the row.

- **What needs an answer is asked anyway.** A switch whose power has to be chosen
  before the checks can tell shows that choice while the row is closed, until it
  is made. So does the offer to replace a line from another region's store.
- **Any number of rows can be open.** A row stays open when a choice in it makes
  it another variant or product. Which are open isn't kept with the plan.
- **Your own devices and self-hosted controllers** have the same rows, with what
  can be done to them inside.
- **A shared plan** shows only the words.

## What you already own

A plan is the whole build, so it can hold what you have as well as what you mean
to buy. Everything about the build counts all of it; the total, the stock check,
the cart and a watch count only what is left to buy.

- A row's options say how many of it you own.
- **"Mark what I own"**, in the "⋯" menu, does it for the whole plan: a checkbox
  for each product, one for everything, and a count where there is more than one
  of something. It says what would be left to buy, and changes nothing until it
  is saved.
- What is imported from a UniFi console is all marked as owned.

## Plans and sharing

- You can keep up to 20 plans in the browser. Everyone starts with one called
  "My Plan"; the "⋯" menu renames, adds and deletes them.
- A name is up to 50 characters and unique among your plans (capitals don't
  count). A clash is refused.
- A short link, `/plan/{slug}`, carries a plan to someone else. The slug holds
  the plan's name, then each line's variant number and quantity, and the
  choices below that belong to the plan (how switches are powered, what devices
  plug into, which controllers you run yourself, how many days of footage to
  keep, the internet speed).
- Whoever opens it sees the name and can save a copy, under that name or one
  they type. A name already taken is suggested as "name (2)".

Converting a plan to another region and importing one from a UniFi console are
described in the [README](../README.md#web-ui).

## Settings for the whole plan

The internet connection (its speed, and what it comes in on) and how many days of
footage to keep concern the plan and not one thing in it. They are in one place,
under the answer to "Does it add up?", since the checks and the finders are what
go by them.

- They read as words, as the rows do: "1 Gbps internet on SFP · 30 days of
  footage". The words are a button that opens the fields.
- **Each is asked only when it matters**: the internet connection once the plan
  needs a gateway, the footage once it has cameras or an NVR. Until it is given,
  the words say so. One that was given stays there, whatever is in the plan.
- **A shared plan** shows only the words, and only what was given.

## The checks

Every check says "can't tell" where a number isn't known, rather than guessing.

### Tech specs

A product whose tech specs aren't known yet (newly announced, or not collected
from the store yet) is listed first, because the other checks leave it out.
The answer is then "Unsure" unless something is plainly wrong, which is still
"No".

A product the store publishes no specs for, and none are expected (a cable, a
bracket), is left out of that list. An editor marks it on its product page or
in the status page's list, and the mark covers it in every region.

### PoE

- The PoE devices must fit the switches' budgets, and there must be ports of a
  high enough class for them (a PoE++ device needs a PoE++ port).
- A warning appears when a device has a faster port than the PoE ports it would
  be given (a 10 GbE access point on a 2.5 GbE port).
- Each PoE device is placed on a specific switch and port group, each switch
  with its own budget.

**Switches with several power options.** Some switches have a different PoE
budget for each way they can be powered (the Flex 2.5G PoE: 16 W on PoE+, up to
196 W on its optional 210 W adapter). Such a switch gets a "Power for" choice on
its row, kept with the plan and in its share link.

- Until it is chosen, the PoE check says it can't tell. A switch with its power
  supply in the box needs no choice.
- Choosing an adapter the store sells separately adds it to the plan, one for
  each switch.
- Choosing PoE makes the switch a PoE device on the switch upstream. It draws
  its own power and that of the devices on it, within the budget of the port it
  is plugged into (PoE+ or PoE++ gives that class's figure).
- A product of the same range that comes with an adapter (the Ultra 60W, the
  210W) is also an option, and changes the product.

**A third-party switch powered by PoE** is described with its class and, if
known, its own draw. It needs a PoE port upstream and no outlet, one of its RJ45
ports is taken by the power, and what it passes on to the devices on it counts
as part of its draw. With no draw given it counts as the most its class allows.

### Ports and placement

Every device with a network port needs a switch port, and so does every switch,
for its uplink. The gateway needs none, but the internet connection takes one of
its ports. The plan is wired the way a network builder would:

- **The internet connection** takes a port of every gateway before anything else
  does, whether or not the plan
  [describes it](#controllers-and-gateways). Any port of a UniFi gateway can be
  WAN or LAN, so it is the slowest that is fast enough, of the kind the
  connection comes in on (copper, if the plan doesn't say), and not a PoE port if
  there is another. The details of the check say which. A third-party gateway is
  described by its LAN ports, so it loses none.
- **Switches.** The switch with the most SFP-style cages is the root and
  uplinks to the gateway. Every other switch uplinks to the root while it has a
  port, and only then to another switch (flat before deep).
- **Gateway ports** are a last resort among ports that give a device the same
  speed. A device that would run faster on a gateway's port than on any
  switch's takes it, and a switch uplinks to the slowest gateway port that gives
  it its speed, so a faster one stays free.
- **Devices** are placed fastest first, each on the switch nearest the root that
  has a port giving it its best speed, and among ports equally near, on the
  slowest that gives that speed.
- **SFP and copper.** SFP-style cages are preferred for every uplink and for
  devices with an SFP port, then copper. A copper-only device may use a cage
  through a module when no copper port is left; a device with only an SFP port
  needs a cage.
- **Uplinks** keep to ports that aren't PoE where they can. A switch's PoE-in
  port is its own uplink, and a combo pair counts once.
- **A switch powered by PoE** hangs from the switch or gateway that powers it: one
  cable is both its power and its uplink, and takes one port upstream. When
  another uplink would be faster (it has an SFP+ port, say, and there is a free
  cage upstream), it has both, and takes two. It is never the root when another
  switch powers it, so when the switch with the most cages runs on PoE, the
  gateway powers it if it has the port and the power. Another switch does if a
  device would otherwise have no power or run slower, because it needs the
  gateway's port, say. The same goes for one powered by an
  [injector](#poe-injectors): its uplink runs through the injector, which then
  takes no port of its own. When it has a faster uplink as well, the injector is
  plugged in upstream of it, never into the switch it powers.

**Choosing what a device plugs into.** What a device plugs into often depends on
where it is in the building: two cameras in the garage are on the garage's
switch. Once the plan has two or more switches and gateways to choose from, third-party
ones included, each row that needs a port has "Plugs into": "Automatic", which
is all of the above, or one of them. They are listed in the order the plan is
wired: the switches, those with the most SFP-style cages first, then the gateway.

- **It is firm.** The device goes there or nowhere. When that has no port or
  power left for it, the check fails and names the switch, however much room
  another has. When its ports aren't known, the check can't tell.
- **It comes first.** Devices with a choice get their ports and power before the
  automatic ones, though after the internet connection and the switches'
  uplinks.
- **A whole row at a time.** All four of "4 × U7 Pro" go on the same switch, or,
  when the row chosen is several of a switch, on any of those.
- **Devices only.** What a switch uplinks to is always automatic, since choosing
  it could make a loop.
- **PoE injectors** have no choice of their own. One that powers a device with a
  choice is plugged into what was chosen for the device.
- **Changes to the plan.** Replacing the chosen switch, with a finder or by its
  variant, moves its devices to the replacement, and the finders check what they
  suggest that way. Removing it puts them back to "Automatic".

A switch with SFP cages that has to be uplinked over copper for want of a free
cage upstream gets a warning recommending something with more SFP connections
(usually an aggregation switch; a Pro HD with four SFP+ can act as a small one).

### RJ45 modules

A copper cable that goes into an SFP-style port needs an RJ45 module in that
port. The plan counts the links that do, and whether it has a module for each:

- **What is counted.** Devices and uplinks that are
  [wired that way](#ports-and-placement), and the internet connection when the
  plan says it is copper and only an SFP-style port will do. Both gateways of a
  [shadow mode](#shadow-mode) pair need one for it, unless a WAN switch takes it.
- **Which module.** The store sells two: one for links up to 1 Gbps, which goes
  in any SFP-style port, and one for 1 to 10 Gbps, which doesn't go in a plain SFP
  one. A link that either would do for takes the slower, if the plan has one to
  spare. The details list each link with its speed and port.
- **Missing modules are a warning,** and "Find RJ45 modules" adds them.
- Modules and cables for links between two SFP-style ports aren't checked: which
  one is right depends on the distance.

### Shadow mode

Some gateways support shadow mode: two of the same model, one working and one
standing by to take over if it fails (a VRRP pair). The first two gateways of
one model that support it are taken to be such a pair, whether on one line of
the plan or two. Two different models that support it can't be paired, which is
a warning, and they count as separate gateways. The pair follows
[Ubiquiti's guide](https://help.ui.com/hc/en-us/articles/19581768432535):

- **They count as one gateway.** The shadow adds no ports, PoE, camera capacity
  or second Network controller. It does take its rack space and outlet.
- **A cable joins them,** which takes a port on each. The store doesn't say
  which, so it is counted as one of the slowest copper ports, as it is on every
  model that supports shadow mode today. On a Dream Machine SE that is a PoE
  port.
- **A switch on the gateway has two uplinks,** one to each, so it needs two
  ports for them.
- **A device plugged into the gateway itself** has one cable, to the primary, and
  would be cut off when the shadow takes over. That is a warning.
- **Drives** go in the primary only, so the drive choice on the pair's row is for
  one gateway.

**WAN switch.** Both gateways need the internet connection. A plan with a pair
and no WAN switch gets a warning recommending one, with "Find a WAN switch". It
is only a warning, since each gateway may have a connection of its own, or
another switch may split it. Either way the connection takes a port on each
gateway, of the kind the WAN switch connects by when there is one. A WAN switch
that passes on less than the plan's internet speed, or has no port for the
connection, is a warning too, and so is a WAN switch in a plan with no pair,
which says what would make one.

A WAN switch isn't a switch to the other checks, with a pair or without: nothing
is plugged into it, "Find a switch" never suggests one, and it takes one switch
port, for its management port.

### PoE injectors

A PoE device the switches can't power, because the port is below its class (or
isn't PoE) or the switch's budget is spent, can be powered by an injector
instead, when the plan has a switch port to spare. An injector is also used for
a device that a switch would power but slower than it could run.

- An injector counts as a one-port PoE supplier of its own that takes a switch
  port and an AC outlet. What runs through it goes no faster than the port it is
  plugged into, which is why the plan may put an injector on a gateway's 10 GbE
  port. It is drawn under the switch it plugs into, with the device, or the
  switch, that it powers under it.
- The plan is tried both ways, with some devices given to injectors, and the
  arrangement that leaves the fewest devices without a port wins; ties go to the
  fewest below 1 GbE, then the least speed lost, then the fewest on a gateway's
  ports.
- The store gives an injector no ports, class or speed (every one says "Gigabit
  LAN Port", the 10G ones too). They are read from the name ("UniFi 10G PoE++
  Adapter (60W)" gives the class, the watts and the speed), else the "Max. PoE+
  Wattage per Port by PSE" some have, else the output rating (48 V at 0.65 A is
  PoE+). A source that disagrees with the one used is recorded as an issue on
  the product.

### Rack space and outlets

- The rack space of the plan is added up. Desktop equipment that needs a shelf
  is named instead (the Instant and the Cloud Key+ included). The list is
  numbered by rack unit, a 2U device appearing twice, and the OCD panels count
  by the height in their variant.
- A rack-mount accessory in the plan counts its own rack space and takes what it
  holds off the desktop list: six AI Ports, three AI Keys, or one each of a
  Cloud Key+, a Pro Max 16 and a Cloud Gateway Industrial. The store doesn't say
  what an accessory fits, so that is in the
  [product facts](#what-the-store-doesnt-say).
- Each device that runs on the mains rather than PoE takes an AC outlet; a
  switch counts by the input chosen for it.

### Rack fit

With a rack in the plan (a UniFi cabinet, the Toolless Mini Rack or the
Vertical Mount Bracket), everything that goes in a rack is put in one and
checked for:

- **Rack units.** More than the racks hold, or no one rack with room for a
  device, is a "No".
- **Width.** Only a third-party rack can be 10-inch: every rack and all the rack
  equipment the store sells today is 19-inch. Something in a 10-inch rack passes
  if it is no wider than 222 mm, the opening between the posts, and is a "No" if
  it is wider than 254 mm, a 10-inch panel with its ears. In between, or when the
  store doesn't say which size is the width and they disagree, it is "can't
  tell". Third-party equipment says which rack it is made for. 10-inch equipment
  in a 19-inch rack fits, with a note that it needs an adapter or a shelf.
- **Depth.** A device deeper than the farthest the posts can be set is a "No".
  An open frame takes any depth. A device that doesn't say which of its sizes is
  the depth passes if every candidate fits, and otherwise is "can't tell".
- **Posts.** A device the store says needs a 4-post rack is a warning on a
  2-post one (the bracket), since a center-mount bracket or cantilever shelf
  also supports it.
- **Rails.** A device that fits but whose rails need a greater post depth than
  the rack gives, or four posts, is noted. This doesn't count against the plan.

The store doesn't give the open frames' number of posts, so it is in the
[product facts](#what-the-store-doesnt-say).

### NVRs and storage

With cameras in the plan, the check looks for an NVR with room for them. Each
camera takes 1/capacity of an NVR for its resolution class, a rough linear
estimate. It offers "Find an NVR" when there is none, it is full, or one in the
plan is sold out.

It warns when an NVR that cameras are on has a drive bay or SSD slot and nothing
in it, since nothing is recorded there. It is only a warning: the setup is
allowed. The UNVR Instant Kit counts the drive it comes with.

An NVR with drive bays (a UNVR, an ENVR, a Dream Machine) gets a drive choice on
its row: a size (1, 4, 10, 16 or 24 TB, what the store sells) and a number up to its
bays. That puts the drives in the plan with it. The drive line has a size
choice of its own, since the store sells each size as its own product rather
than a variant: changing it makes the line that size, in the same place and
quantity (no longer owned, since drives you have aren't the new size), and the
NVR's choice follows. For each NVR the check then gives:

- the effective storage for each way the drives can be protected (two are
  mirrored, three or more RAID 5, nine or more can be RAID 6, an even number
  from four RAID 10);
- how many days of its cameras' footage that holds, at an assumed bitrate for
  each camera by resolution and number of sensors. The bitrates are those of
  [UniFi's capacity calculator](https://ui.com/cloud-gateways/resource-calculator)
  (HD 1.85, 2K 2.8 and 4K 6 Mbps), which are for Super Encoding. Without it a
  camera can record about twice as much, so the check says that footage may last
  only half as long.

"Keep footage for … days", among the
[plan's settings](#settings-for-the-whole-plan), sets how long the plan's footage
should be kept (1 to 365 days, or empty for no target). An NVR whose storage
holds fewer days than that is a warning, since the days are an estimate, and the
warning names the smallest drives that would hold enough with every bay filled.
The storage counted is what the default way of protecting the drives leaves (a
mirror for two, RAID 5 for more). "Find a camera" then says when the cameras
would leave too few days. The target is kept with the plan, carried in its share
link, and stays when the plan is converted to another region.

It also warns when an NVR's cameras would write more to each drive in a year
than the drive is rated for (the store's "Workload Rating": 180 TB a year for
the 1 and 4 TB Basic Capacity drives, 550 for the Enterprise ones). Each drive
takes the footage over the storage the array leaves: all of it on one drive or
a mirror, a third of it on each of four drives in RAID 5. 180 TB a year is
about 46 Mbps around the clock, or seven 4K cameras on a mirrored pair, with
Super Encoding.

The same goes for the SSD a gateway is sold with and storage that comes built
in. Gateways that record too (Cloud Gateways, Dream Machines and Routers) count
as NVRs, and the finder may suggest one. The UNVR Instant's built-in PoE ports
take part in the PoE checks.

### Controllers and gateways

The plan needs something to fill each role it uses:

| Role | Needed for |
|---|---|
| Gateway and Network controller | anything on the network. Many products are both; a Cloud Key is only a controller, a UXG-Lite only a gateway |
| Access controller | door hubs, intercoms, readers and kits |
| Talk controller | phones |
| Protect controller | cameras, which the NVR check already covers |

A role filled only by something that can't be bought now counts as missing.

An NVR or controller of another make can't be added as third-party gear: UniFi
cameras and devices don't work with them.

- **Capacity.** The Network controller must manage at least as many UniFi
  devices as the plan has (gateways, switches, access points, UPSes, PDUs and
  the like; a published "100+" is a minimum, so exceeding it only warns). The
  Access controller must manage as many hubs as the plan has door hubs,
  intercoms and kits. The largest controller in the plan counts. Protect's
  limit is the camera counts of the NVR check, and Talk states none. A
  controller whose capacity the store doesn't state is offered after those that
  can be shown to fit.
- **Gateways.** The UXG gateways, which the store files as accessories, count as
  gateways, as does any product stating an IDS/IPS throughput. A gateway is
  always a product. More than one thing running UniFi Network is a warning (a
  site has one; the extras probably belong to another site).
- **Internet speed.** The [plan's settings](#settings-for-the-whole-plan) can
  give the speed of your internet connection, in Mbps or Gbps (up to 100 Gbps).
  A gateway whose IDS/IPS throughput is lower is a warning, since it still routes
  faster than that with IDS/IPS off, and one that doesn't state its throughput is
  "can't tell". With several gateways the fastest counts. The speed is kept with
  the plan, carried in its share link, and stays when the plan is converted to
  another region.
- **Internet port.** Beside the speed you can say what the connection comes in on:
  RJ45 (copper, as from most modems) or SFP (fiber). A gateway with no port of
  that kind, or only slower ones than the connection, is a warning, and "Find a
  gateway" replaces it. A copper connection can also go in an SFP-style port, up
  to 10 Gbps, and the check then says that it needs an RJ45 module. The port it
  takes [isn't there for anything else](#ports-and-placement).
  With several gateways the one that takes it best counts. With a shadow mode
  pair and a WAN switch, the WAN switch is checked instead. A third-party gateway
  is described by its LAN ports, so it is "can't tell". It is kept and shared as
  the speed is.
- **Self-hosting.** The Network, Access and Talk controllers can be run on your
  own machine: an entry in the plan, not a product, so with no price or stock.
  It counts as filling the role (capacity isn't checked), is carried in the
  share link and can be removed.
- **Official UniFi Hosting**, the cloud-hosted Network controller (a monthly
  subscription, up to 1,000 devices), is a product like any other. The store
  gives it no specifications, so what it runs is in the
  [product facts](#what-the-store-doesnt-say).

### What the store doesn't say

Some of what the checks need isn't in the store's specs, or only in words that
aren't read: what a rack-mount accessory holds, an open frame's posts, the height
of a few pieces of rack equipment, a PDU's or UPS's sockets, which product is the
210 W adapter, what an RJ45 module suits, what the hosted controller runs and the
drive that comes in the UNVR Instant kit. It is kept by product in
`ui/src/data/product-facts.json`, so a new accessory or module is an entry there
and no code. `ProductFacts` in `ui/src/lib/productFacts.ts` says what each fact
means, and a test checks the file for mistakes.

## Topology

A collapsible "Topology" section draws the plan as a family tree: one
arrangement the checks found, not to scale.

- The gateway is at the top, the switches under what they uplink to, and the
  devices under the switch they were given a port or PoE power on. Identical
  devices share a box with a count unless they are plugged in differently.
  A switch powered by PoE is drawn once, as a switch.
- The gateways of a [shadow mode](#shadow-mode) pair are side by side in one
  frame, and what hangs from it is plugged into both. A WAN switch is above the
  gateways.
- Each box says how it is plugged in: the uplink's speed and port, in the
  warning colour (with the link drawn dashed) when slower than the device could
  do. A switch also shows its spare ports, PoE load and spare PoE ports. Every
  box shows its rack height, wall outlets and, when it can't be had now, its
  stock.
- What has nothing to plug into hangs from the first root as a dashed red box.
  A switch that is to run on PoE and has nothing to power it is dashed red
  too, under what it uplinks to.
- Hovering a check outlines the boxes it is about, and the reverse.
- It sits below the plan, shut on a narrow screen, or across the full width
  above the plan and the checks, open, in the two-column layout. A zoom control
  (50% to 200%) scales it, since it is wider than it is tall.

## The finders

When something falls short, the plan offers to fix it, with a button under the
check that says so. When one finder could fix several checks, each has its
button. Finders open one at a time, and the page scrolls to the one opened. Each
suggestion says how a switch is powered, and the full list of what would work can
be expanded.

Some can be used when nothing falls short too. A switch or a rack has its button
at the foot of the checks' "Network" or "Physical Space" section when no check
offers it, and access points and cameras are in the
["Add" dialog](#adding-to-a-plan).

**Find a switch** covers a shortfall of PoE power, ports or SFP uplinks. It
tries every PoE switch we track added to the plan (and a few of the same) and
suggests the cheapest that fits, the cheapest at full speed, and the one with
the most room. When no one model does, or two different switches cost less (a
10G one for the access points and a gigabit one for the cameras), it suggests a
pair.

- It is also offered when a port-speed warning or a sold-out switch is the
  problem; a sold-out switch is checked without, and replaced.
- It is offered when nothing is short too, for asking for ports (below).
  Choosing a switch closes it.
- It never suggests a switch that leaves a device below 1 GbE.
- Another switch is no help to a device that is
  [to plug into](#ports-and-placement) one that is full. Replacing that one is.
- A power filter (AC and PoE by default, DC optional) narrows the list.
- Ports can be asked for, in the finder's terms ("24 2.5 GbE ports with PoE++
  out"), for devices that aren't in the plan yet. They count only once the
  plan's devices and the uplinks have their ports, on any switch or gateway in
  the plan. A port whose speed or PoE direction isn't stated doesn't count. They
  reserve ports, not PoE budget.

**Find a PoE injector** adds each candidate to the plan, one up to as many as
there are devices, and keeps those after which the checks find power, a high
enough class and a port for each. Those run every device at its full speed; a
slower injector is offered only when no other would do. It suggests the
cheapest in stock, a cheaper one that isn't, and, where no one model does or two
kinds cost less (a PoE+ one for the cameras and a PoE++ one for the access
point), a pair.

**Find RJ45 modules** is offered when copper links go into SFP-style ports and the
plan has too few [modules](#rj45-modules) for them. It adds one for each link that
has none. Where either of the store's modules would do for a link, it offers both
ways, those in stock first and then the cheaper.

**Find a WAN switch** is offered for a [shadow mode](#shadow-mode) pair without
one. It lists every WAN switch we track, those in stock first, with the speed
and kind of port it connects to the gateways by. It says when one is slower than
the plan's internet connection or has no port for it, or the plan has no switch
port left to manage it by.

**Find an NVR** suggests an NVR for cameras that have none or more than it
manages. In a plan with a [shadow mode](#shadow-mode) pair, a gateway that also
records is suggested only as another pair in place of that one.

**Find a gateway or controller** suggests the cheapest product that fills every
missing role (or a pair when none does), and the one running the most
applications. Gateways are described by their IDS/IPS throughput ("5 Gbps
gateway"). It also offers pairs that fill the roles between them (a Gateway Lite
and a Cloud Key can undercut a console) and self-hosting the Network, Access and
Talk controllers. A controller that is too small is replaced.

With an internet speed in the plan, it suggests among the gateways whose IDS/IPS
is at least that fast, if there are any. The others stay in the full list, after
those and marked as slower. A gateway in the plan that is slower than the
connection is replaced, and only one that isn't slower is offered for it. The
kind of port the connection comes in on works the same way.

With "Shadow Mode HA Pairs only" checked, gateways are offered two at a time, as
a [shadow mode](#shadow-mode) pair, at the price of both. It starts out checked
when the plan has a pair (which is then what is being replaced) or a WAN switch.

**Find a rack** is offered when anything in the plan goes in a rack, or the plan
has a rack. It tries every rack we track, in each height it comes in (the
Vertical Mount Bracket is sold in 3U to 6U), added to the plan, and keeps those
after which the rack fit check passes; a rack already in the plan still counts.
It suggests the cheapest in stock and a cheaper one that isn't. Racks that may
fit, but where a device's depth or height isn't known, are listed apart. A rack
in the plan that can't be bought now is checked without, and replaced.

- Equipment that isn't sold here (a server, a NAS of another make) can be given
  by its size: its rack units, its depth, and whether it needs four posts.
- Rack units can be left free for equipment that isn't in the plan yet.
- That equipment is taken to be 19-inch, so it never goes in a 10-inch rack in
  the plan. No 10-inch rack is suggested, since the store sells none.

**Find an access point** and **Find a camera** are always offered, even for
an empty plan, since wanting one is not a shortfall. Each tries as many of every
candidate as asked for in the plan and says whether the plan takes them as it is
or what it would then fall short on (PoE power or ports, a switch port, room on
the NVR, the Network controller's capacity). A missing gateway, controller or
NVR isn't held against a device, since any of them would need one and each has
its own finder. They suggest the cheapest in stock that the plan takes as it
is, a cheaper one that would need more, and, when nothing in stock fits, one
that would once back.

- Access points are those the store files under its access point categories,
  not bridges or travel routers. They can be narrowed to indoors, in-wall or
  outdoors (by the store's category), a Wi-Fi generation, and a 6 GHz radio.
- Cameras are those of known resolution, not a lens that needs a hub or a
  chime. They can be narrowed by kind (bullet, dome or turret, compact, PTZ,
  doorbell) and resolution class (2K or more, 4K).
- Access points can be given an area to cover, in square feet in the US and
  square metres elsewhere, and the floors it is spread over. Each is then tried in
  the number that takes, going by the coverage the store gives for one, and never
  fewer than asked for, so the cheapest is the cheapest for the whole area.
  - **Overlap.** One that covers a floor by itself is enough for it. When a floor
    takes more, each counts for 75% of its coverage, since neighbours have to
    overlap: circles leave no gaps at 83% at best, and roaming needs more overlap
    than that.
  - **Floors.** The area is split evenly between them, and each has access points
    of its own.
  - **What the plan has** counts first: its access points, and gateways with Wi-Fi
    built in. Nothing says which floor they are on, so they are taken to be where
    they help most. Outdoor ones don't count toward an indoor area, nor indoor
    ones toward an outdoor one. A third-party access point is described with
    whether it is outdoors and, if known, what one covers, and counts the same.
  - **Unknown coverage.** An access point the store gives no coverage for is
    listed last and not suggested. One in the plan whose coverage isn't known is
    named as not counted.
  - This is a rough guide: walls and placement aren't counted.

The finders can be narrowed to:

- rackmount or not (a switch, gateway or NVR that needs an accessory to go in a
  rack comes with it, priced and added together);
- hot-swappable power supplies (CRPS);
- for gateways, hardware PPPoE acceleration, shadow mode, shadow mode pairs, and
  a minimum IDS/IPS throughput. The store doesn't publish PPPoE acceleration: add it to the
  product as a fact, a flag labelled "PPPoE Hardware Acceleration" that is true.

A product that doesn't state a property isn't taken to have it. The finders
don't pick storage: "Find an NVR" goes by the number of cameras alone.
