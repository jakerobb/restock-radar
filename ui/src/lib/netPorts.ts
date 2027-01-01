import type { Port } from '../api/types';
import type { DerivedLine, Link, PlanCheck, Trace, UnitRef } from './planChecks';
import { formatSpeed } from './requirements';
import { lineKey } from './plan';
import { chosenHosts } from './plugs';
import { isInjector } from './injectors';
import type { ModuleLink } from './modules';
import { isGatewayLine, isSwitchLine, isWanSwitchLine, shadowPair } from './roles';
import type { Internet } from './ispPort';
import { internetAtGateways, openPorts, unitLabel } from './shadow';

export interface NetStats {
  /** Devices and switch uplinks that got no port. */
  unplaced: number;
  /** Ports left over once everything that needs one has one (PoE-powered devices included). */
  spare: number;
  /** Switches with SFP-style cages that, for want of a free cage upstream, are uplinked over copper (or through a module). */
  sfpMisses: number;
  /** Devices that ended up on a gateway's port, the last resort. */
  onGateways: number;
}

/** A PoE-powered device on a switch's or gateway's PoE port (or an injector's): which unit (by line and number) and the speed of the group of ports it took. */
export interface PoeHost {
  line: DerivedLine;
  n: number;
  speed: number;
  /** The PoE class of that group of ports, so the same group is taken here when two differ only by class. */
  poeClass?: string;
  /** Set when the device is itself a switch: which one. The cable that powers it can be its uplink too. */
  feeds?: { line: DerivedLine; n: number };
  /** Set when the plan says that is what the device plugs into. */
  chosen?: true;
}

/** An injector that powers a device the plan has a choice for, which it is then plugged in by: into that switch or gateway (by line key). */
export interface TiedInjector {
  line: DerivedLine;
  n: number;
  to: string;
}

/** Which kind of device plugs in where: copper, an SFP-style cage (SFP, SFP+, SFP28), or a combo position that takes either. */
type Media = 'rj45' | 'sfp' | 'either';

/** A run of alike ports on one switch or gateway. */
interface Group {
  unit: Unit;
  media: Media;
  /** Infinity when the store doesn't say, so an unknown speed never causes a complaint. */
  speed: number;
  free: number;
  /** Whether the ports can power a device (they are also what PoE-powered devices take). */
  poe: boolean;
  /** A port that takes PoE in: a switch's own way of being uplinked, no use to anything below it. */
  uplinkOnly: boolean;
  label: string;
  /** The kind of cage (SFP, SFP+, SFP28) when there is one, as the store names it. */
  cage: string;
  /** The PoE class the ports give out; '' for none. */
  poeClass: string;
  /** The ports as the specification lists them: two for a combo position, which can be either. */
  ports: Port[];
}

/** One switch or gateway (one unit of a line). */
interface Unit {
  line: DerivedLine;
  n: number;
  kind: 'switch' | 'gateway';
  groups: Group[];
  /** SFP-style cages the unit has to begin with (a combo position counts). */
  cages: number;
  /** How many hops from the gateway: 1 for the root switch. */
  depth: number;
  /** Set on the gateways of a shadow mode pair. The shadow's ports mirror the primary's, so nothing but a switch's second uplink goes on them. */
  pair?: 'primary' | 'shadow';
  /** The port of a gateway that the internet connection takes, which isn't among the groups. */
  wan?: Port;
}

/** A device that needs a port: which kinds of port it has and how fast each is (null when it has none of that kind). */
interface Device {
  line: DerivedLine;
  /** Which of the line's quantity it is. */
  n: number;
  rj45: number | null;
  sfp: number | null;
  /** False for a device whose speed means nothing (an injector with no device on it): it takes a port by the other rules, not the fastest. */
  fast: boolean;
  /** The line (by key) it has to be plugged into; absent when any will do. */
  into?: string;
}

const isSfp = (m: string) => m.startsWith('sfp'); // QSFP is left out: nothing here assumes an adapter
const isNetwork = (p: Port) => p.role === 'data' && (p.media === 'rj45' || isSfp(p.media));
const speedOf = (p: Port) => (p.max_speed_mbps > 0 ? p.max_speed_mbps : Infinity);
/** An unknown speed ranks below every known one when ports are compared. */
const rankSpeed = (s: number) => (s === Infinity ? 1 : s);
const name = (l: DerivedLine) => l.label ?? l.view.product?.title ?? l.view.line.ref;
const unitName = (u: Unit) => unitLabel(u, u.pair);
/** What to call a device: a WAN switch is on the network only by its management port. */
const deviceName = (d: Pick<Device, 'line'>) => `${name(d.line)}${isWanSwitchLine(d.line) ? ' (management)' : ''}`;
const portsLabel = (n: number) => `${n} ${n === 1 ? 'port' : 'ports'}`;
const mediaLabel = (m: string) => (m === 'rj45' ? 'RJ45' : m.toUpperCase());
const speedLabel = (s: number) => (s === Infinity ? '' : `${formatSpeed(s)} `);
const unique = (xs: string[]) => [...new Set(xs)].join(', ');

/** The product types that are the network itself: switches (which each need an uplink) and gateways (the top, which need none). */
const isSwitch = isSwitchLine;
const isGateway = isGatewayLine;

/** The ports of a switch (or gateway) that something can plug into, grouped, with combo pairs counted once; a switch's PoE-in port is kept apart as its own way of uplinking. */
function groupsOf(unit: Unit, open: Port[]): Group[] {
  const ports = open.filter(isNetwork);
  const mk = (p: Port, over: Partial<Group> = {}): Group => ({
    unit,
    media: p.media === 'rj45' ? 'rj45' : 'sfp',
    speed: speedOf(p),
    free: p.count,
    poe: p.poe_class !== '' && p.poe_direction === 'out',
    uplinkOnly: false,
    label: `${speedLabel(speedOf(p))}${mediaLabel(p.media)}`,
    cage: isSfp(p.media) ? mediaLabel(p.media) : '',
    poeClass: p.poe_direction === 'out' ? p.poe_class : '',
    ports: [p],
    ...over,
  });
  const poeIn = ports.filter((p) => p.poe_direction === 'in');
  const out = ports.filter((p) => p.poe_direction !== 'in');
  const groups = out.filter((p) => !p.combo).map((p) => mk(p));
  const combo = out.filter((p) => p.combo);
  // A combo RJ45/SFP+ pair is one position that takes either, so the two halves aren't both counted.
  if (combo.length > 0) {
    const copper = combo.filter((p) => p.media === 'rj45');
    const fiber = combo.filter((p) => p.media !== 'rj45');
    const n = (ps: Port[]) => ps.reduce((a, p) => a + p.count, 0);
    const speed = Math.max(...combo.map(speedOf));
    groups.push({
      ...mk(combo[0]!),
      cage: fiber[0] ? mediaLabel(fiber[0].media) : '',
      media: copper.length > 0 && fiber.length > 0 ? 'either' : copper.length > 0 ? 'rj45' : 'sfp',
      speed,
      free: Math.max(n(copper), n(fiber)),
      poe: false,
      poeClass: '',
      ports: combo,
      label: `${speedLabel(speed)}${[...new Set(combo.map((p) => mediaLabel(p.media)))].join('/')} combo`,
    });
  }
  if (unit.kind === 'switch') {
    groups.push(
      ...poeIn.map((p) =>
        mk(p, { uplinkOnly: true, poe: false, label: `${speedLabel(speedOf(p))}${mediaLabel(p.media)} (PoE in)` }),
      ),
    );
  }
  return groups.filter((g) => g.free > 0);
}

/** What a device plugs in with, from its ports that don't give power out; null when it has no network port we know of. */
function deviceOf(l: DerivedLine): Omit<Device, 'n'> | null {
  const d = l.derived;
  if (!d?.known.ports) {
    return null;
  }
  const ports = d.ports.filter((p) => isNetwork(p) && p.poe_direction !== 'out');
  if (isWanSwitchLine(l)) {
    // Its other ports are the internet connection's and the gateways'. The slowest copper one manages it.
    const copper = ports.filter((p) => p.media === 'rj45').map(speedOf);
    return copper.length === 0 ? null : { line: l, rj45: Math.min(...copper), sfp: null, fast: true };
  }
  const best = (ps: Port[]) => (ps.length === 0 ? null : Math.max(...ps.map(speedOf)));
  const rj45 = best(ports.filter((p) => p.media === 'rj45'));
  const sfp = best(ports.filter((p) => isSfp(p.media)));
  return rj45 === null && sfp === null ? null : { line: l, rj45, sfp, fast: true };
}

/** Whether what a line plugs into can be chosen, as far as its ports go: a device with a network port, not a switch or gateway. An injector goes where what it powers does. */
export const takesPort = (l: DerivedLine): boolean =>
  !isSwitch(l) && !isGateway(l) && !isInjector(l.derived) && deviceOf(l) !== null;

/** What a link's port is called when it is a copper one in a cage. */
export const MODULE_MEDIA = 'RJ45 via SFP module';

type LinkKind = 'sfp' | 'copper' | 'module';
const KIND_RANK: Record<LinkKind, number> = { sfp: 0, copper: 1, module: 2 };

/** How two groups of ports connect: cage to cage (SFP, a DAC or fibre), copper to copper, or copper to a cage through a module. */
function linkOf(a: Group, b: Group): { kind: LinkKind; speed: number } | null {
  const speed = Math.min(a.speed, b.speed);
  if (a.media === 'rj45' && b.media === 'rj45') {
    return { kind: 'copper', speed };
  }
  if (a.media === 'rj45' || b.media === 'rj45') {
    return { kind: a.media === 'either' || b.media === 'either' ? 'copper' : 'module', speed };
  }
  return { kind: 'sfp', speed };
}

/** Compares two lists of numbers, the first difference deciding; negative when `a` is better (lower). */
function lex(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! !== b[i]!) {
      return a[i]! - b[i]!;
    }
  }
  return 0;
}

interface Uplink {
  unit: Unit;
  /** The unit it plugs into; null when that is outside the plan (an existing router, say). */
  parent: Unit | null;
  kind: LinkKind | 'external';
  speed: number;
  group: Group;
  parentGroup: Group | null;
  /** True for a switch's second uplink, to the shadow of the gateway its first goes to. */
  mirror?: true;
  /** True when the cable is also the one that powers the switch. */
  powers?: true;
  /** The PoE injector the cable goes through on its way, which is what powers the switch. It takes no other port. */
  via?: UnitRef;
}

/** The best way for `child` to plug into one of `parents` (or, with none, into the network outside); null when no port is free. */
function findUplink(child: Unit, parents: Unit[] | null): Uplink | null {
  type Cand = { cg: Group; pg: Group | null; kind: LinkKind | 'external'; speed: number };
  const cands: Cand[] = [];
  for (const cg of child.groups) {
    if (cg.free <= 0) {
      continue;
    }
    if (parents === null) {
      cands.push({ cg, pg: null, kind: 'external', speed: cg.speed });
    } else {
      for (const p of parents) {
        for (const pg of p.groups) {
          if (pg.free <= 0 || pg.uplinkOnly) {
            continue;
          }
          const l = linkOf(cg, pg);
          if (l) {
            cands.push({ cg, pg, ...l });
          }
        }
      }
    }
  }
  // Cages before copper before modules; then the fastest; then the slowest port upstream that gives that (so a quicker one stays free for a device that could use it);
  // then ports that aren't PoE (those are for devices), a PoE-in port first as it's no use to anything else.
  const key = (c: Cand) => [
    c.kind === 'external' ? (c.cg.media === 'rj45' ? 1 : 0) : KIND_RANK[c.kind],
    -rankSpeed(c.speed),
    c.pg ? rankSpeed(c.pg.speed) : 0,
    (c.cg.poe ? 1 : 0) + (c.pg?.poe ? 1 : 0),
    c.cg.uplinkOnly ? 0 : 1,
  ];
  cands.sort((a, b) => lex(key(a), key(b)));
  const c = cands[0];
  if (!c) {
    return null;
  }
  return { unit: child, parent: c.pg?.unit ?? null, kind: c.kind, speed: c.speed, group: c.cg, parentGroup: c.pg };
}

/** Takes the ports an uplink uses. */
function consume(l: Uplink): Uplink {
  l.group.free--;
  if (l.parentGroup) {
    l.parentGroup.free--;
  }
  return l;
}

/** Gives back the ports an uplink took. */
function release(l: Uplink): void {
  l.group.free++;
  if (l.parentGroup) {
    l.parentGroup.free++;
  }
}

/** The group of PoE ports with one free that a PoE-powered device took: the one the PoE check says, or failing that the slowest. */
function poeGroup(unit: Unit | undefined, h: PoeHost): Group | undefined {
  const open = (unit?.groups ?? []).filter((g) => g.poe && g.free > 0);
  return (
    open.find((x) => x.speed === h.speed && (h.poeClass === undefined || x.poeClass === h.poeClass)) ??
    open.find((x) => x.speed === h.speed) ??
    [...open].sort((a, b) => a.speed - b.speed)[0]
  );
}

/** The port a switch takes its PoE on: its PoE-in port, or the best copper port when the store marks none. */
const powerPort = (child: Unit): Group | undefined =>
  child.groups
    .filter((g) => g.free > 0 && g.media !== 'sfp')
    .sort(
      (a, b) =>
        Number(b.uplinkOnly) - Number(a.uplinkOnly) ||
        Number(a.poe) - Number(b.poe) ||
        rankSpeed(b.speed) - rankSpeed(a.speed),
    )[0];

/** The cable that powers a switch from a PoE port of `host`, as an uplink. */
function powerCable(child: Unit, host: Unit | undefined, h: PoeHost): Uplink | null {
  const pg = poeGroup(host, h);
  const cg = powerPort(child);
  return host && pg && cg
    ? {
        unit: child,
        parent: host,
        kind: 'copper',
        speed: Math.min(cg.speed, pg.speed),
        group: cg,
        parentGroup: pg,
        powers: true,
      }
    : null;
}

/** The best way for a switch that the injector `h` powers to plug into one of `parents` through it, no faster than the injector; null when no port is free. */
function throughInjector(child: Unit, h: PoeHost, parents: Unit[] | null): Uplink | null {
  const group = powerPort(child);
  const end = group && { ...group, speed: Math.min(group.speed, h.speed) };
  const found = end && findUplink({ ...child, groups: [end] }, parents);
  return found ? { ...found, unit: child, group, powers: true, via: { line: h.line, n: h.n } } : null;
}

/** Every unit of the switches and gateways with known ports, with nothing plugged in yet. */
function unitsOf(lines: DerivedLine[], internet: Internet): Unit[] {
  const pair = shadowPair(lines);
  const incoming = internetAtGateways(lines, internet);
  return lines
    .filter((l) => isSwitch(l) || isGateway(l))
    .flatMap((l) =>
      l.derived?.known.ports
        ? Array.from({ length: l.view.line.qty }, (_, n): Unit => {
            const u: Unit = { line: l, n, kind: isGateway(l) ? 'gateway' : 'switch', groups: [], cages: 0, depth: 0 };
            for (const role of ['primary', 'shadow'] as const) {
              if (pair?.[role].line === l && pair[role].n === n) {
                u.pair = role;
              }
            }
            const { ports, wan } = openPorts(l, u.pair, incoming);
            if (wan) {
              u.wan = wan;
            }
            u.groups = groupsOf(u, ports);
            u.cages = u.groups.filter((g) => g.media !== 'rj45' && !g.uplinkOnly).reduce((a, g) => a + g.free, 0);
            return u;
          })
        : [],
    );
}

const freePorts = (u: Unit) => u.groups.reduce((n, g) => n + g.free, 0);
/** The order switches are wired in, the first being the root: most SFP-style cages first, then most ports free. */
const bySize = (a: Unit, b: Unit): number => b.cages - a.cages || freePorts(b) - freePorts(a);

/** The switch that is the root unless another switch powers it; undefined when no switch has known ports. */
export function topSwitch(lines: DerivedLine[]): UnitRef | undefined {
  const top = unitsOf(lines.filter(isSwitch), {}).sort(bySize)[0];
  return top && { line: top.line, n: top.n };
}

/**
 * Switches and gateways in the order the checks turn to them: the switches as they are wired, then the gateways, whose ports are the
 * last resort. A switch whose ports aren't known comes after the others, and those that are alike stay in the plan's order.
 */
export function rankHosts(hosts: DerivedLine[]): DerivedLine[] {
  const ranked = unitsOf(hosts.filter(isSwitch), {})
    .sort(bySize)
    .map((u) => u.line);
  const known = new Set(ranked);
  return [...known, ...hosts.filter((l) => isSwitch(l) && !known.has(l)), ...hosts.filter((l) => !isSwitch(l))];
}

/**
 * The network as wired: the units of every switch and gateway with known ports, and how the switches uplink. A switch in
 * `poeHosted` is powered by the switch or gateway it is on there, and that cable is its uplink too, unless another would be faster.
 * So is the cable through the injector for one in `injected`, which can come from any switch or gateway.
 */
function wire(lines: DerivedLine[], internet: Internet, poeHosted: PoeHost[] = [], injected: PoeHost[] = []) {
  const units = unitsOf(lines, internet);
  const switches = units.filter((u) => u.kind === 'switch');
  const ranked = [...switches].sort(bySize); // before any port is taken, so the order is that of `topSwitch` and `rankHosts`
  const gateways = units.filter((u) => u.kind === 'gateway' && u.pair !== 'shadow');
  const shadow = units.find((u) => u.pair === 'shadow');

  // The cables that power switches come first: they are needed whatever the uplinks are, so no uplink can have their ports.
  const cables = new Map<Unit, Uplink>();
  const cabled = new Set<PoeHost>();
  for (const h of poeHosted) {
    const child = h.feeds && switches.find((u) => u.line === h.feeds!.line && u.n === h.feeds!.n);
    const host = units.find((u) => u.line === h.line && u.n === h.n);
    const cable = child && powerCable(child, host, h);
    if (cable) {
      cables.set(child, consume(cable));
      cabled.add(h);
    }
  }
  /** The switch that powers a switch; undefined for one that isn't powered by one. */
  const feeder = (u: Unit): Unit | undefined => {
    const host = cables.get(u)?.parent;
    return host?.kind === 'switch' ? host : undefined;
  };
  /** The cables to injectors that power a switch whose uplink is another, faster one. */
  const apart: Uplink[] = [];
  /** The uplink a switch gets, taking its ports: the cable that powers it, unless what `find` finds is faster. */
  const settle = (u: Unit, find: (how: (parents: Unit[] | null) => Uplink | null) => Uplink | null): Uplink | null => {
    const found = find((parents) => findUplink(u, parents));
    const injector = injected.find((h) => h.feeds?.line === u.line && h.feeds.n === u.n);
    const cable = cables.get(u) ?? (injector ? find((parents) => throughInjector(u, injector, parents)) : null);
    if (cable && !(found && cable.speed !== Infinity && rankSpeed(found.speed) > cable.speed)) {
      return cable.via ? consume(cable) : cable; // one from a switch has had its ports taken already
    }
    if (!found || !cable?.via) {
      return found && consume(found);
    }
    // The injector then needs a port of its own, and gets it now: later it could be given one on this switch, or on one below it, which would
    // be a loop. With none to be had for it, the one cable has to do.
    consume(found);
    const second = find((parents) => throughInjector(u, injector!, parents));
    if (second?.parentGroup) {
      apart.push(consume(second));
      return found;
    }
    release(found);
    return consume(cable);
  };

  // The wiring: the switch with the most cages is the root (not one that another switch powers); the rest attach to it, then to whatever is nearest, flattest first.
  const links: Uplink[] = [];
  const noUplink: Unit[] = [];
  const attach = (u: Unit, to: Uplink | null) => {
    if (!to) {
      noUplink.push(u);
    } else {
      u.depth = (to.parent && to.parent.kind === 'switch' ? to.parent.depth : 0) + 1;
      links.push(to);
      // What plugs into a pair's primary plugs into its shadow too, or it would be cut off when that takes over.
      const second = to.parent?.pair === 'primary' && shadow ? findUplink(u, [shadow]) : null;
      if (second) {
        links.push({ ...consume(second), mirror: true });
      }
    }
  };
  const root = ranked.find((u) => !feeder(u)) ?? ranked[0];
  if (root) {
    attach(
      root,
      settle(root, (how) => how(gateways.length > 0 ? gateways : null)),
    );
    const waiting = ranked.filter((u) => u !== root);
    while (waiting.length > 0) {
      // A switch that another powers comes after that one, which it may hang from.
      const next = waiting.findIndex((u) => !waiting.includes(feeder(u)!));
      const u = waiting.splice(Math.max(next, 0), 1)[0]!;
      const attached = switches.filter((s) => s.depth > 0 && s !== u);
      const depths = [...new Set(attached.map((s) => s.depth))].sort((a, b) => a - b);
      const to = settle(u, (how) => {
        for (const d of depths) {
          const up = how(attached.filter((s) => s.depth === d));
          if (up) {
            return up;
          }
        }
        return gateways.length > 0 ? how(gateways) : null;
      });
      attach(u, to);
    }
  }
  return { units, switches, gateways, links, noUplink, root, cabled, apart };
}

/**
 * How many hops from the gateway each switch is (1 for the root switch), by line and then unit number: what the
 * PoE check needs to prefer a switch nearer the top. A switch with no uplink is as deep as it gets; a gateway is 0.
 */
export function unitDepths(lines: DerivedLine[], internet: Internet = {}): Map<DerivedLine, number[]> {
  const depths = new Map<DerivedLine, number[]>();
  for (const u of wire(lines, internet).units) {
    const row = depths.get(u.line) ?? [];
    row[u.n] = u.kind === 'gateway' ? 0 : u.depth > 0 ? u.depth : Infinity;
    depths.set(u.line, row);
  }
  return depths;
}

interface Placed {
  group: Group;
  speed: number;
  module: boolean;
  cage: boolean;
}

/**
 * Whether the plan's network has the ports it needs, and how it would be wired.
 *
 * Every switch needs an uplink, a port on it and a port upstream. The switch with the most SFP-style cages is the
 * root and uplinks to the gateway (or to the network outside the plan, when there is no gateway). Every other
 * switch uplinks to the root where it can, and only when the root is full to another switch, as flat as possible;
 * a gateway's other ports are the last resort. A switch powered by PoE uplinks over the cable that powers it, so the two take one port
 * upstream, unless another uplink would be faster; the same goes for one that a PoE injector powers (`injected`), whose uplink runs through
 * the injector, which then needs no port of its own. SFP-style cages are preferred for uplinks and for devices that have
 * one, then copper, then a copper port in a cage through a module. Gateways need no uplink, but the internet connection takes a port of each before anything else does (`openPorts`).
 *
 * The two gateways of a shadow mode pair count as one: a port of each joins them, a switch on the primary has a second uplink to
 * the shadow, and the shadow's other ports are nobody's to use. A WAN switch is no switch here, only a device with a management port.
 *
 * Devices that aren't PoE-powered then take the ports that are left, a spare PoE port included (PoE-powered
 * devices already take PoE ports, on the switch each was put on: `poeHosted`). A copper-only device may use a cage through a module,
 * but only when no copper port is left; one with only an SFP port needs a cage.
 *
 * A device takes the fastest port it can use before it is sent to a gateway's: a gateway's port is the last resort among ports
 * that give a device the same speed, not a reason to leave it slower than it could be.
 *
 * A device the plan says what to plug into (`plugsInto`) goes there or nowhere, and is placed before those it says nothing of. So is an
 * injector that powers such a device (`tied`).
 *
 * With `forSpare`, a gateway alone (with only PoE devices) is still counted, to say how many ports are spare; the result is not for display.
 *
 * `carrying` says how many of an injector's units have a device on them: only those take a port for their speed, since
 * what runs through an injector runs at the speed of its link, and an idle one has nothing to carry.
 *
 * A second check warns when a switch with SFP cages has been uplinked over copper for want of a free cage upstream.
 */
export function netPortCheck(
  lines: DerivedLine[],
  poeHosted: PoeHost[],
  poePowered: (l: DerivedLine) => boolean,
  trace?: Trace,
  forSpare = false,
  carrying?: Map<DerivedLine, number>,
  internet: Internet = {},
  injected: PoeHost[] = [],
  tied: TiedInjector[] = [],
): PlanCheck[] {
  const { units, switches, gateways, links, noUplink, root, cabled, apart } = wire(
    lines,
    internet,
    poeHosted,
    injected,
  );
  const inline = (line: DerivedLine, n: number) => links.some((l) => l.via?.line === line && l.via.n === n);
  const chosen = chosenHosts(lines);
  const intoOf = (l: DerivedLine, n: number) => chosen.get(l) ?? tied.find((t) => t.line === l && t.n === n)?.to;
  const devices: Device[] = lines.flatMap((l) => {
    if (isSwitch(l) || isGateway(l) || poePowered(l)) {
      return [];
    }
    const d = deviceOf(l);
    if (!d) {
      return [];
    }
    const busy = carrying && isInjector(l.derived) ? (carrying.get(l) ?? 0) : Infinity;
    // An injector on a switch's uplink has its port already.
    return Array.from({ length: l.view.line.qty }, (_, n) => ({
      ...d,
      n,
      fast: n < busy,
      into: intoOf(l, n),
    })).filter((x) => !inline(l, x.n));
  });
  const suppliers = lines.filter((l) => isSwitch(l) || isGateway(l));
  const unsure = suppliers.filter((l) => !l.derived?.known.ports);
  if (devices.length === 0 && switches.length === 0 && !(forSpare && gateways.length > 0)) {
    return [];
  }

  if (units.length === 0 && unsure.length === 0) {
    return [
      {
        id: 'net-ports',
        label: 'Switch ports',
        verdict: 'info',
        shortfall: true,
        text: `${devices.length} ${devices.length === 1 ? 'device needs' : 'devices need'} a switch port (${unique(devices.map((d) => deviceName(d)))}); nothing in the plan provides switch ports.`,
      },
    ];
  }

  const downstream = (g: Group) => !g.uplinkOnly;

  // PoE-powered devices are on the PoE ports of the switch the PoE check put each on, in the group of ports it took. The uplinks have
  // already taken theirs (from ports that aren't PoE where there are any); if that leaves a switch too few PoE ports, the PoE check,
  // which doesn't know about uplinks, has missed it. A switch powered this way has its port already, from the wiring.
  // One the plan says to plug in there comes before those that are there for want of a choice.
  let poeShort = 0;
  const powered = poeHosted.filter((x) => !cabled.has(x));
  for (const h of [...powered.filter((x) => x.chosen), ...powered.filter((x) => !x.chosen)]) {
    const unit = units.find((u) => u.line === h.line && u.n === h.n);
    const g = poeGroup(unit, h);
    if (g) {
      g.free--;
    } else if (unit) {
      poeShort++;
    }
  }
  const working = units.filter((u) => u.pair !== 'shadow');
  const taken = `the PoE-powered devices${working.some((u) => u.wan) ? ' and the internet connection' : ''}`;
  const total = working.flatMap((u) => u.groups).reduce((n, g) => n + (g.uplinkOnly ? 0 : g.free), 0) + apart.length;

  // Devices take what is left: a cage for one that has an SFP port, then the fastest port; the gateway's ports last of all.
  const order = devices
    .map((_, i) => i)
    .sort((a, b) => {
      const kind = (d: Device) => (d.rj45 === null ? 0 : d.sfp === null ? 2 : 1);
      return (
        Number(!devices[a]!.into) - Number(!devices[b]!.into) ||
        Number(!devices[a]!.fast) - Number(!devices[b]!.fast) ||
        kind(devices[a]!) - kind(devices[b]!) ||
        Math.max(devices[b]!.rj45 ?? 0, devices[b]!.sfp ?? 0) - Math.max(devices[a]!.rj45 ?? 0, devices[a]!.sfp ?? 0)
      );
    });
  const sockets = working.flatMap((u) => u.groups.filter(downstream));
  const freeOn = (u: Unit) => u.groups.filter(downstream).reduce((n, g) => n + g.free, 0);
  const fit = (dev: Device, g: Group): { speed: number; module: boolean; cage: boolean } | null => {
    if (g.media === 'either') {
      return { speed: Math.min(g.speed, Math.max(dev.rj45 ?? 0, dev.sfp ?? 0)), module: false, cage: dev.sfp !== null };
    }
    if (g.media === 'rj45') {
      return dev.rj45 === null ? null : { speed: Math.min(g.speed, dev.rj45), module: false, cage: false };
    }
    if (dev.sfp !== null) {
      return { speed: Math.min(g.speed, dev.sfp), module: false, cage: true };
    }
    return dev.rj45 === null ? null : { speed: Math.min(g.speed, dev.rj45), module: true, cage: false };
  };
  const placed: (Placed | null)[] = devices.map(() => null);
  for (const i of order) {
    const dev = devices[i]!;
    const own = apart.find((l) => l.via!.line === dev.line && l.via!.n === dev.n);
    if (own) {
      placed[i] = { group: own.parentGroup!, speed: own.speed, module: own.kind === 'module', cage: false };
      continue;
    }
    let best: { g: Group; key: number[]; f: NonNullable<ReturnType<typeof fit>> } | null = null;
    for (const g of sockets) {
      if (g.free <= 0 || (dev.into && lineKey(g.unit.line.view.line) !== dev.into)) {
        continue;
      }
      const f = fit(dev, g);
      if (!f) {
        continue;
      }
      // No module; a cage for a device with an SFP port; the fastest port; a switch's before a gateway's; the switch nearest the root; then, among ports that
      // are equally near, the slowest that gives that speed; a plain port over a combo. Ties then go to the switch with the most ports left, so the result doesn't
      // depend on the order of the plan's lines. Nothing is kept back for a faster device: those were placed first, so what is left is no use to one.
      const key = [
        f.module ? 1 : 0,
        dev.sfp !== null && !f.cage ? 1 : 0,
        dev.fast ? -rankSpeed(f.speed) : 0,
        g.unit.kind === 'gateway' ? 1 : 0,
        g.unit.depth,
        rankSpeed(g.speed),
        g.media === 'either' ? 1 : 0,
        -freeOn(g.unit),
      ];
      if (!best || lex(key, best.key) < 0) {
        best = { g, key, f };
      }
    }
    if (best) {
      best.g.free--;
      placed[i] = { group: best.g, speed: best.f.speed, module: best.f.module, cage: best.f.cage };
    }
  }

  // Switches with cages that are uplinked over copper because a cage wasn't free upstream. (No gateway cage to be had is not something a switch can fix,
  // and one on the cable that powers it loses nothing unless it has a faster cage.)
  const misses = links.filter(
    (l) =>
      !l.mirror &&
      l.unit.cages > 0 &&
      (!l.powers || l.unit.groups.some((g) => g.media !== 'rj45' && rankSpeed(g.speed) > rankSpeed(l.speed))) &&
      l.kind !== 'sfp' &&
      l.kind !== 'external' &&
      l.parent !== null &&
      (l.parent.kind === 'switch' || l.parent.cages > 0),
  );
  const lostDevices = devices.filter((_, i) => placed[i] === null);
  if (trace) {
    const ref = (u: Unit) => ({ line: u.line, n: u.n });
    const media = (cage: string, copper: boolean) => (copper ? 'RJ45' : cage || 'SFP');
    trace.uplinks = links.map((l) => ({
      unit: ref(l.unit),
      parent: l.parent && ref(l.parent),
      ...(l.mirror ? { mirror: l.mirror } : {}),
      ...(l.via ? { via: { unit: l.via, capable: deviceOf(l.via.line)?.rj45 ?? Infinity } } : {}),
      link: {
        speed: l.speed,
        media:
          l.kind === 'module'
            ? MODULE_MEDIA
            : media(
                l.group.cage || l.parentGroup?.cage || '',
                l.kind === 'copper' || (l.kind === 'external' && l.group.media === 'rj45'),
              ),
        capable: Math.max(0, ...l.unit.groups.map((g) => g.speed)),
      },
    }));
    trace.portHosts = devices.flatMap((d, i) => {
      const at = placed[i];
      if (!at) {
        return [];
      }
      const link: Link = {
        speed: at.speed,
        media: at.module ? MODULE_MEDIA : media(at.group.cage, !at.cage),
        capable: Math.max(d.rj45 ?? 0, d.sfp ?? 0),
      };
      return [{ line: d.line, n: d.n, host: ref(at.group.unit), link }];
    });
    trace.moduleLinks = [
      ...links.flatMap((l): ModuleLink[] => {
        const cage = [l.group, l.parentGroup].find((g) => g?.media === 'sfp')?.cage;
        return l.kind === 'module' && l.parent && cage
          ? [{ what: `${unitName(l.unit)} → ${unitName(l.parent)}`, speed: l.speed, cage }]
          : [];
      }),
      ...devices.flatMap((d, i): ModuleLink[] => {
        const at = placed[i];
        return at?.module
          ? [{ what: `${deviceName(d)} → ${unitName(at.group.unit)}`, speed: at.speed, cage: at.group.cage }]
          : [];
      }),
    ];
    trace.sfpMisses = misses.map((l) => ref(l.unit));
    trace.spare = working.map((u) => ({
      unit: ref(u),
      spare: u.groups.reduce((n, g) => n + (g.uplinkOnly ? 0 : g.free), 0),
    }));
    trace.freePorts = working.map((u) => ({
      unit: ref(u),
      groups: u.groups.filter((g) => !g.uplinkOnly && g.free > 0).map((g) => ({ ports: g.ports, free: g.free })),
    }));
    trace.portLost = lostDevices.map((d) => d.line);
    trace.chosenLost = lostDevices.flatMap((d) => (d.into ? [{ into: d.into, copper: d.rj45 !== null }] : []));
  }
  const lost = lostDevices.length + noUplink.length + poeShort;
  const uplinks = switches.length + links.filter((l) => l.mirror).length;
  const demands = devices.length + uplinks + poeShort;
  const spare = working.flatMap((u) => u.groups).reduce((n, g) => n + (g.uplinkOnly ? 0 : g.free), 0);
  const modules = placed.filter((p) => p?.module).length + links.filter((l) => l.kind === 'module').length;

  const stats: NetStats = {
    unplaced: lost,
    spare,
    sfpMisses: misses.length,
    onGateways: placed.filter((p) => p?.group.unit.kind === 'gateway').length,
  };

  const how = (l: Uplink) =>
    `${speedLabel(l.speed)}${l.kind === 'sfp' ? l.group.cage || l.parentGroup?.cage || 'SFP' : l.kind === 'copper' ? 'copper' : 'copper through an SFP module'}`;
  const wiring = links.map(
    (l) =>
      `${unitName(l.unit)} → ${l.parent ? unitName(l.parent) : 'the network outside the plan'}${l.unit === root && !l.mirror ? ' (root)' : ''}: ${l.kind === 'external' ? `${l.group.label} port` : how(l)}${l.via ? `, through ${unitLabel(l.via)}, which powers it` : l.powers ? ', which also powers it' : ''}`,
  );
  const detail: NonNullable<PlanCheck['detail']> = [];
  if (wiring.length > 0) {
    detail.push({ title: 'Uplinks', rows: wiring });
  }
  for (const u of units) {
    const on = new Map<string, { group: string; what: string; n: number }>();
    devices.forEach((d, i) => {
      const at = placed[i];
      if (!at || at.group.unit !== u) {
        return;
      }
      const best = Math.max(d.rj45 ?? 0, d.sfp ?? 0);
      const what = `${deviceName(d)}${at.module ? ' (needs an SFP module)' : ''}${at.speed < best ? ` (runs at ${formatSpeed(at.speed)})` : ''}`;
      const key = `${at.group.label}|${what}`;
      on.set(key, { group: at.group.label, what, n: (on.get(key)?.n ?? 0) + 1 });
    });
    const rows = [
      ...(u.wan ? [`${speedLabel(speedOf(u.wan))}${mediaLabel(u.wan.media)} port: the internet connection`] : []),
      ...[...on.values()].map((r) => `${r.group} ports: ${r.n} × ${r.what}`),
    ];
    if (rows.length > 0) {
      detail.push({ title: unitName(u), rows });
    }
  }
  if (lost > 0) {
    const counts = new Map<string, number>();
    lostDevices.forEach((d) => counts.set(deviceName(d), (counts.get(deviceName(d)) ?? 0) + 1));
    noUplink.forEach((u) => counts.set(`${unitName(u)} (uplink)`, 1));
    detail.push({ title: 'No port left for', rows: [...counts].map(([nm, c]) => `${c} × ${nm}`) });
  }
  const withDetail = detail.length > 0 ? { detail } : {};

  const out: PlanCheck[] = [];
  const what = [
    devices.length > 0 &&
      `${devices.length} ${devices.length === 1 ? 'device' : 'devices'} (${unique(devices.map((d) => deviceName(d)))})`,
    uplinks > 0 && `${uplinks} switch ${uplinks === 1 ? 'uplink' : 'uplinks'}`,
  ]
    .filter(Boolean)
    .join(' and ');
  if (lost > 0) {
    const missing = [
      ...lostDevices.map((d) => deviceName(d)),
      ...noUplink.map((u) => `${unitName(u)}'s uplink`),
      ...(poeShort > 0
        ? [`${poeShort} PoE-powered ${poeShort === 1 ? 'device' : 'devices'}, whose ports went to uplinks`]
        : []),
    ];
    const sfpOnly = lostDevices.filter((d) => d.rj45 === null);
    const why =
      sfpOnly.length > 0
        ? `; ${unique(sfpOnly.map((d) => deviceName(d)))} ${sfpOnly.length === 1 ? 'needs' : 'need'} an SFP-style port`
        : '';
    // What has to go on one switch, and has no port there, for each switch. That is certain as long as that switch's own ports are known.
    const firm = [...new Set(lostDevices.flatMap((d) => d.into ?? []))].map((into) => {
      const host = suppliers.find((l) => lineKey(l.view.line) === into)!;
      const counts = (ds: Device[]) => {
        const by = new Map<string, number>();
        ds.forEach((d) => by.set(deviceName(d), (by.get(deviceName(d)) ?? 0) + 1));
        return [...by].map(([nm, n]) => `${n} × ${nm}`).join(', ');
      };
      const here = lostDevices.filter((d) => d.into === into);
      const own = here.filter((d) => !isInjector(d.line.derived));
      const carriers = here.filter((d) => isInjector(d.line.derived));
      const what = [
        own.length > 0 && `${counts(own)}, set to plug into it`,
        carriers.length > 0 && `${counts(carriers)}, powering what is set to plug into it`,
      ].filter(Boolean);
      const known = !!host.derived?.known.ports;
      return {
        known,
        text: known
          ? ` ${name(host)} has no port left for ${what.join('; nor for ')}.`
          : ` The ports of ${name(host)} aren't known, so there may be none for ${what.join('; nor for ')}.`,
      };
    });
    const firmText = firm.map((f) => f.text).join('');
    if (unsure.length > 0 && !firm.some((f) => f.known)) {
      out.push({
        id: 'net-ports',
        label: 'Switch ports',
        verdict: 'unknown',
        text: `Can't tell: no ports are known for ${unsure.map(name).join(', ')}. Without them, ${lost} of ${demands} ${demands === 1 ? 'port' : 'ports'} needed (${unique(missing)}) can't be had: ${portsLabel(total)} free after ${taken}.${firmText}`,
        net: stats,
        ...withDetail,
      });
    } else {
      out.push({
        id: 'net-ports',
        label: 'Switch ports',
        verdict: 'bad',
        shortfall: true,
        text: `${lost} of ${demands} ${demands === 1 ? 'port' : 'ports'} needed can't be had (${unique(missing)}): ${portsLabel(total)} free after ${taken}${why}.${firmText}`,
        net: stats,
        ...withDetail,
      });
    }
  } else {
    const sentences = [
      `${what} ${demands === 1 ? 'needs' : 'need'} a port; ${portsLabel(spare)} ${spare === 1 ? 'is' : 'are'} spare after ${taken}.`,
      modules > 0 && `${modules} ${modules === 1 ? 'link goes' : 'links go'} through an SFP module.`,
      unsure.length > 0 && `No ports are known for ${unsure.map(name).join(', ')}, so its ports aren't counted.`,
    ].filter(Boolean);
    out.push({
      id: 'net-ports',
      label: 'Switch ports',
      verdict: 'ok',
      text: sentences.join(' '),
      net: stats,
      ...withDetail,
    });
  }

  if (misses.length > 0) {
    const n = unique(misses.map((l) => unitName(l.unit)));
    out.push({
      id: 'net-sfp',
      label: 'SFP uplinks',
      verdict: 'warn',
      shortfall: true,
      net: stats,
      text: `${n} ${misses.length === 1 ? 'has' : 'have'} SFP ports but ${misses.length === 1 ? 'is' : 'are'} uplinked over copper: ${root ? unitName(root) : 'the root switch'}, the switch with the most SFP cages, hasn't enough free. Something with more SFP connections (usually an aggregation switch; one with four SFP+ ports can serve as a small one) would let every uplink run over SFP.`,
    });
  }
  return out;
}
