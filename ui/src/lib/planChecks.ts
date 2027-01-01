import type { Derived, Port } from '../api/types';
import { lineKey, type LineView } from './plan';
import { chosenHosts } from './plugs';
import type { Internet, IspPort } from './ispPort';
import { netPortCheck, topSwitch, unitDepths, type NetStats, type PoeHost, type TiedInjector } from './netPorts';
import { nvrCheck, type NvrStats } from './nvrChecks';
import { panelUnits, RACK_MOUNTS, RACK_PANELS, RACK_UNITS, NEEDS_RACK_MOUNT } from './rackMounts';
import { isRack, rackFitCheck, type RackFitOptions, type RackFitStats, type RackItem } from './rackFit';
import { acSocketsOf } from './acSockets';
import { budgetOf, poeBudgetAt, powerOptions, type Powering } from './powering';
import {
  activeQty,
  isGatewayLine,
  isSwitchLine,
  isWanSwitchLine,
  roleCheck,
  shadowPair,
  withoutShadow,
  type Hosting,
  type Role,
} from './roles';
import { internetAtGateways, openPorts, pairRole, shadowChecks, unitLabel } from './shadow';
import { formatSpeed, POE_CLASSES } from './requirements';
import { isInjector } from './injectors';
import { internetModules, moduleCheck, moduleSlug, type ModuleLink } from './modules';

/** What a check found. 'info' is a fact with nothing to judge it against; 'warn' works, but not as well as it could. */
export type CheckVerdict = 'ok' | 'bad' | 'warn' | 'unknown' | 'info';

/** A line of a breakdown: plain, or with a list under it. */
export type DetailRow = string | { text: string; items: string[] };

/** One switch or gateway, by line and which of the line's quantity it is. */
export interface UnitRef {
  line: DerivedLine;
  n: number;
}

/** How a device is plugged in: what the cable runs at, what the port is, and what the device could do given a better port. */
export interface Link {
  /** Mbps; Infinity when the store doesn't say. */
  speed: number;
  /** The port as a person would name it: RJ45, SFP+, and so on. */
  media: string;
  /** The fastest port the device has, in Mbps; Infinity when unknown. */
  capable: number;
}

/** Where the checks put things, for drawing the plan as a graph: filled in by the checks as they run. */
export interface Trace {
  /** The devices on a switch or injector for their power (and so their port). Of the switches among them, only some are here: see `poeSwitches`. */
  poeHosts?: { line: DerivedLine; n: number; host: UnitRef; link: Link }[];
  /** PoE devices with no switch to be on. */
  poeLost?: DerivedLine[];
  /** Every switch that is to run on PoE, and whether anything powers it. */
  poeSwitches?: { unit: UnitRef; powered: boolean }[];
  /**
   * What each switch plugs into; null for the network outside the plan. A `mirror` is its second uplink, to the shadow of its gateway.
   * `via` is the PoE injector on the way, which powers the switch, and the fastest that injector goes; it isn't among `portHosts`.
   */
  uplinks?: {
    unit: UnitRef;
    parent: UnitRef | null;
    link: Link;
    mirror?: true;
    via?: { unit: UnitRef; capable: number };
  }[];
  /** The other devices on a switch or gateway port. */
  portHosts?: { line: DerivedLine; n: number; host: UnitRef; link: Link }[];
  /** The ports each switch or gateway has left once everything is plugged in. */
  spare?: { unit: UnitRef; spare: number }[];
  /** The same, by group of alike ports: how many of each are free (a combo position lists both of its ports, and is one free port). */
  freePorts?: { unit: UnitRef; groups: { ports: Port[]; free: number }[] }[];
  /** The copper links that go into an SFP-style port, which each take an RJ45 module. */
  moduleLinks?: ModuleLink[];
  /** Switches uplinked over copper for want of a free SFP cage upstream. */
  sfpMisses?: UnitRef[];
  /** What each PoE switch carries: watts drawn of its budget (null when not known), and PoE ports left. */
  poe?: { unit: UnitRef; usedW: number; budgetW: number | null; sparePorts: number }[];
  /** Rack height of each line that goes in a rack, per unit of the line; null for one that sits on a shelf or desk. */
  rack?: { line: DerivedLine; units: number | null }[];
  /** Whether the plan has a rack to check what goes in one against. */
  rackFit?: boolean;
  /** What goes in a rack, as the rack fit check takes it: each line, how many of it, and its height. */
  rackItems?: RackItem[];
  /** The lines that take wall outlets, and how many of their units do: those a PDU or UPS has no socket for. */
  outlets?: { line: DerivedLine; n: number }[];
  /** Devices that got no port. */
  portLost?: DerivedLine[];
  /** Of those, the ones that had to be on one switch or gateway: which (by line key), and whether a copper port would have done. */
  chosenLost?: { into: string; copper: boolean }[];
}

export interface PlanCheck {
  id: string;
  label: string;
  verdict: CheckVerdict;
  text: string;
  /** The same, laid out as a list of points, each with a list under it (`text` is those run together). */
  groups?: { text: string; ordered?: boolean; items?: string[] }[];
  /** The same, laid out as a nested list under a heading, with an optional note before it. */
  tree?: { note?: string; sections: { heading: string; nodes: TreeNode[] }[] };
  /** A breakdown to show on request, as blocks of lines (one block per switch, say). */
  detail?: { title: string; rows: DetailRow[] }[];
  /** True when the plan doesn't have the PoE power or ports its devices need, which more switch could fix. */
  shortfall?: boolean;
  /** True when PoE devices have no port or power on a switch but the plan has a switch port to spare, which a PoE injector for each could fix. */
  injectorShortfall?: boolean;
  /** True when there are cameras and no NVR with room for them, which an NVR could fix. */
  nvrShortfall?: boolean;
  /** True when the plan has a shadow mode pair and no WAN switch to split the internet connection between its gateways. */
  wanShortfall?: boolean;
  /** On the RJ45 module check: the links the plan has no module for, when there are any. */
  modulesShort?: ModuleLink[];
  /** On a role check: the role (a gateway, a Network controller...) nothing in the plan that can be had fills, which a product could fix. */
  roleShortfall?: Role;
  /** On a role check: the controller the owner has chosen to run elsewhere (cloud hosting, or self-hosted), which can be undone. */
  hosted?: Role;
  /** On the NVR check: how the cameras came out. */
  nvr?: NvrStats;
  /** On the switch-port check: how the devices that aren't PoE-powered came out. */
  net?: NetStats;
  /** On the layout check: how the placement came out, for comparing switches. */
  stats?: PoeStats;
  /** On the rack fit check: how the racks came out. */
  rackFit?: RackFitStats;
  /** On the stock check: the lines that can't be bought now, dearest first, and what that leaves the plan without. */
  stock?: { items: LineView[]; note?: string };
}

export interface PoeStats {
  /** PoE-powered devices in the plan; the PoE figures mean nothing when there are none. */
  devices: number;
  /** Devices with no port and budget to go on. */
  stranded: number;
  /** Devices on a port slower than their own. */
  slowed: number;
  /** Of those, the ones left below 1 GbE (or below their own speed, for a device slower than that). */
  crawling: number;
  /** The slowest speed any device ends up at, and the speed that device could do; null when none is slowed. */
  slowestMbps: number | null;
  /** What to call it, for a line that isn't a store product (a described device); otherwise the product's title is used. */
  label?: string;
  slowedFromMbps: number | null;
  /** Watts of budget left over; null when a switch's budget isn't known. */
  spareWatts: number | null;
  /** PoE ports with nothing on them. */
  sparePorts: number;
  /** Switch ports of any kind left after every device has one; null when no device that isn't PoE-powered needs a port. */
  netSpare: number | null;
}

/**
 * Why a product has no usable tech specs, when that is known: 'pending' (not read from the store yet, so they may
 * just not be collected), 'none' (the store publishes none), 'unusable' (it publishes some, but nothing the checks can
 * read), or 'not-expected' (someone has said it has none to expect).
 */
export type SpecsGap = 'pending' | 'none' | 'unusable' | 'not-expected';

/** A line with what is derived from its product's specification. */
export interface DerivedLine {
  view: LineView;
  derived: Derived | null;
  /** What is known of why the product has no specs; undefined when it isn't known. */
  gap?: SpecsGap;
  /** What to call it when it isn't a store product (a described device; see devices.ts); otherwise the product's title is. */
  label?: string;
  /** For third-party equipment described in the plan: the part of the network it is, which a product's type says otherwise. */
  stands?: 'switch' | 'gateway';
  /** For a third-party access point described in the plan: where it is, which the store's category says of its own. */
  ap?: 'indoor' | 'outdoor';
  /** The switch or gateway, by line key, that the plan says the line's devices plug into; absent when they go where there is a port. */
  plugsInto?: string;
}

const name = (l: DerivedLine) => l.label ?? l.view.product?.title ?? l.view.line.ref;
const metric = (d: Derived | null, n: string): number | null => {
  const v = d?.metrics.find((m) => m.name === n)?.value;
  return typeof v === 'number' && v > 0 ? v : null;
};
const dataPorts = (d: Derived) => d.ports.filter((p) => p.role === 'data');
/** Ports that take power in (an AP, a camera) and ports that give it out (a PoE switch). */
const poePortsIn = (d: Derived) => dataPorts(d).filter((p) => p.poe_class !== '' && p.poe_direction === 'in');
const poePortsOut = (d: Derived) => dataPorts(d).filter((p) => p.poe_class !== '' && p.poe_direction === 'out');
const list = (ls: DerivedLine[]) => ls.map(name).join(', ');

/**
 * The PoE class a line needs to be powered, or null when it isn't a PoE-powered device. A switch that can be
 * powered several ways is PoE-powered only when it has been chosen to run on a PoE input, and then needs that class.
 */
function needOf(l: DerivedLine, powering: Powering): string | null {
  if (!l.derived) {
    return null;
  }
  if (powerOptions(l.derived)) {
    return budgetOf(l, powering).option?.poeClass ?? null;
  }
  return poeNeed(l.derived);
}

/**
 * Whether a PoE-powered line is a switch that passes power on: one with a choice of inputs, or a third-party one. It can't power
 * itself, isn't drawn as a device, and draws what the devices on it do as well as its own.
 */
const isPoweredSwitch = (l: DerivedLine): boolean => powerOptions(l.derived) !== null || l.stands === 'switch';

/** True when a product is a PoE-powered device. */
export const isPoePowered = (l: DerivedLine, powering: Powering = {}): boolean => needOf(l, powering) !== null;

const rank = (c: string) => POE_CLASSES.indexOf(c as (typeof POE_CLASSES)[number]) + 1;
const lowest = (classes: string[]): string => classes.reduce((a, b) => (rank(b) < rank(a) ? b : a));

/**
 * The PoE class a product needs to be powered, or null when it isn't a PoE-powered device. The ports say
 * so when the store marks one as taking PoE in. Many products (access points, mostly) give no such port
 * and only say "Power Method: PoE++", so that counts too, unless another way of powering it is listed
 * (an AC adapter), since then it needs no PoE at all.
 */
function poeNeed(d: Derived): string | null {
  const inPorts = d.known.ports ? poePortsIn(d) : [];
  if (inPorts.length > 0) {
    return lowest(inPorts.map((p) => p.poe_class));
  }
  const power = d.power ?? [];
  const onlyPoE = power.length > 0 && power.every((s) => s.kind === 'poe' || s.kind === 'passive_poe');
  const classes = power.filter((s) => s.kind === 'poe' && s.poe_class !== '').map((s) => s.poe_class);
  return onlyPoE && classes.length > 0 ? lowest(classes) : null;
}

/**
 * How fast a PoE-powered device's network port is: its PoE-in port if the store marks one, else its fastest
 * copper port (the one a PoE cable would plug into). Null when that isn't known.
 */
function deviceSpeed(d: Derived): number | null {
  const inPorts = d.known.ports ? poePortsIn(d) : [];
  const candidates =
    inPorts.length > 0
      ? inPorts
      : d.known.ports
        ? dataPorts(d).filter((p) => p.media === 'rj45' && p.poe_direction !== 'out')
        : [];
  const best = Math.max(0, ...candidates.map((p) => p.max_speed_mbps));
  return best > 0 ? best : null;
}

interface Socket {
  rank: number;
  /** Infinity when the store doesn't say, so an unknown speed never causes a warning. */
  speed: number;
  /** Which switch (one unit of a line) the port is on; each has its own PoE budget. */
  unit: number;
  /** Index of the port group (a count of alike ports on one switch) the port belongs to. */
  group: number;
  /** On a gateway's port, which is the last resort for a device. */
  gateway: boolean;
  /** How many hops from the gateway the switch is (Infinity when it isn't known, as for an injector). */
  depth: number;
}

/** Which of two ports is nearer the top of the network, which is better: a switch's before a gateway's, then the shallower switch. */
const nearer = (f: Socket, g: Socket): number =>
  Number(f.gateway) - Number(g.gateway) || (f.depth === g.depth ? 0 : f.depth < g.depth ? -1 : 1);

interface Device {
  rank: number;
  speed: number;
  /** Watts; 0 when not known, which the power check reports separately. */
  draw: number;
  /** Switches (by unit) whose ports it can't take: a switch can't be powered by itself. */
  exclude?: ReadonlySet<number>;
  /** Takes the highest class of port left, not the lowest that will do: a switch's budget is that of the port it is on. */
  best?: boolean;
}

interface Placement {
  /** The speed the device ends up at on its port. */
  speed: number;
  unit: number;
  group: number;
}

/**
 * Gives every device a port on a switch: of a high enough class, on a switch with enough budget left. Two
 * orders are tried and the one that places more devices wins. The first favours speed: devices fastest
 * first, each on the lowest class of port that is fast enough (so faster and higher-class ports stay free for
 * those that need them), with the rest put on the fastest port left. The second is by demand: highest class
 * and heaviest draw first. Of the ports a device can use, a switch's is used before a gateway's (whatever their classes), and the switch nearer
 * the top of the network before a deeper one; then the switch with the least budget left that still
 * fits the device, so large budgets stay whole for heavy loads. Returns null for a device that fits nowhere.
 */
function allocate(devices: Device[], sockets: Socket[], budgets: number[]): (Placement | null)[] {
  const attempt = (speedFirst: boolean): (Placement | null)[] => {
    const free = [...sockets];
    const left = [...budgets];
    const result: (Placement | null)[] = devices.map(() => null);
    const idx = devices.map((_, i) => i);
    const put = (i: number, k: number) => {
      const f = free[k]!;
      result[i] = { speed: Math.min(f.speed, devices[i]!.speed), unit: f.unit, group: f.group };
      left[f.unit] = left[f.unit]! - devices[i]!.draw;
      free.splice(k, 1);
    };
    const pick = (i: number, ok: (f: Socket) => boolean, better: (f: Socket, g: Socket) => number): number => {
      const d = devices[i]!;
      let best = -1;
      free.forEach((f, k) => {
        if (f.rank < d.rank || left[f.unit]! < d.draw || !ok(f) || d.exclude?.has(f.unit)) {
          return;
        }
        if (best < 0 || better(f, free[best]!) < 0) {
          best = k;
        }
      });
      return best;
    };
    const demand = (a: number, b: number) => devices[b]!.rank - devices[a]!.rank || devices[b]!.draw - devices[a]!.draw;
    let rest = idx.sort(demand);
    if (speedFirst) {
      rest = [];
      for (const i of [...idx].sort((a, b) => devices[b]!.speed - devices[a]!.speed || demand(a, b))) {
        const k = pick(
          i,
          (f) => f.speed >= devices[i]!.speed,
          devices[i]!.best
            ? (f, g) => g.rank - f.rank || g.speed - f.speed || nearer(f, g) || left[f.unit]! - left[g.unit]!
            : (f, g) =>
                Number(f.gateway) - Number(g.gateway) ||
                f.rank - g.rank ||
                f.speed - g.speed ||
                nearer(f, g) ||
                left[f.unit]! - left[g.unit]!,
        );
        if (k < 0) {
          rest.push(i);
        } else {
          put(i, k);
        }
      }
      rest.sort(demand);
    }
    for (const i of rest) {
      const k = pick(
        i,
        () => true,
        devices[i]!.best
          ? (f, g) => g.rank - f.rank || g.speed - f.speed || nearer(f, g) || left[f.unit]! - left[g.unit]!
          : (f, g) => g.speed - f.speed || f.rank - g.rank || nearer(f, g) || left[f.unit]! - left[g.unit]!,
      );
      if (k >= 0) {
        put(i, k);
      }
    }
    return result;
  };
  const first = attempt(true);
  if (!first.includes(null)) {
    return first;
  }
  const second = attempt(false);
  return second.filter((x) => x === null).length < first.filter((x) => x === null).length ? second : first;
}

/** "6 PoE++ and 2 PoE", highest class first. */
const byClass = (counts: Map<string, number>): string =>
  [...counts]
    .sort((a, b) => rank(b[0]) - rank(a[0]))
    .map(([c, n]) => `${n} ${c}`)
    .join(' and ');

/** Fits devices to ports: each device takes the lowest class of port that can power it. Returns how many have no port. */
function unplaced(need: Map<string, number>, have: Map<string, number>): number {
  const left = new Map(have);
  let lost = 0;
  for (const [cls, n] of [...need].sort((a, b) => rank(b[0]) - rank(a[0]))) {
    for (let i = 0; i < n; i++) {
      const fit = [...left]
        .filter(([c, k]) => rank(c) >= rank(cls) && k > 0)
        .sort((a, b) => rank(a[0]) - rank(b[0]))[0];
      if (fit) {
        left.set(fit[0], fit[1] - 1);
      } else {
        lost++;
      }
    }
  }
  return lost;
}

/** Warns when a device has a faster network port than the PoE port it was given, so it can't run at full speed. */
function speedCheck(devices: { line: DerivedLine; speed: number }[], placed: (Placement | null)[]): PlanCheck[] {
  const slow = new Map<DerivedLine, { n: number; of: number; speed: number; at: number }>();
  devices.forEach((d, i) => {
    const at = placed[i]?.speed;
    const row = slow.get(d.line) ?? { n: 0, of: d.line.view.line.qty, speed: d.speed, at: Infinity };
    if (at !== undefined && at < d.speed) {
      row.n++;
      row.at = Math.min(row.at, at);
    }
    slow.set(d.line, row);
  });
  const limited = [...slow].filter(([, r]) => r.n > 0);
  if (limited.length === 0) {
    return [];
  }
  const parts = limited.map(
    ([l, r]) =>
      `${r.n === r.of ? (r.of === 1 ? '' : 'all ') : `${r.n} of `}${r.of === 1 ? '' : `${r.of} `}${name(l)} (${formatSpeed(r.speed)} port) would run at ${r.at === Infinity ? 'a lower speed' : `${formatSpeed(r.at)}`}`,
  );
  return [
    {
      id: 'poe-speed',
      label: 'Port speed',
      verdict: 'warn',
      shortfall: true,
      text: `The PoE ports on offer aren't fast enough for every device: ${parts.join('; ')}.`,
    },
  ];
}

/** What the PoE check found about where the devices went, for the checks that follow it. */
interface PoeOutcome {
  /** PoE-powered devices that went on a switch's PoE port; null when the check didn't place any. */
  onSwitches: number | null;
  /** Which switch or gateway (by line and unit) each of those went on, the speed of the port group it took, and which switch it is, if it is one. */
  hosted: PoeHost[];
  /** The same, for the switches that went on an injector. */
  injected: PoeHost[];
  /** Devices left with no port or power, on a switch or an injector. */
  stranded: number;
  /** How many units of each injector line have a device on them. */
  carrying: Map<DerivedLine, number>;
  /** The injectors that power a device the plan has a choice for. */
  tied: TiedInjector[];
  /** Devices on a port slower than their own, those below 1 GbE of them, and the Mbps lost in all. */
  slowed: number;
  crawling: number;
  lostMbps: number;
}

/** How many devices of each line are put on an injector whatever the switches could do. */
type Pins = Map<DerivedLine, number>;

/** The speed of the link each injector's units are plugged in by, from the ports check, by line and then unit: what runs through an injector runs no faster. */
type InjectorLinks = Map<DerivedLine, number[]>;

/** How many PoE ports of a switch or gateway (by line key) are kept from devices placed automatically, for others the plan says are to plug into it. */
type Held = ReadonlyMap<string, number>;

function poeCheck(
  lines: DerivedLine[],
  powering: Powering,
  trace?: Trace,
  outcome?: PoeOutcome,
  pins: Pins = new Map(),
  links: InjectorLinks = new Map(),
  internet: Internet = {},
  held: Held = new Map(),
  /** A switch to power from a gateway if one can, ahead of the devices that have no choice. */
  feedFirst?: UnitRef,
): PlanCheck[] {
  const budget = (l: DerivedLine) => budgetOf(l, powering);
  const needs = new Map(lines.map((l) => [l, needOf(l, powering)] as const));
  const consumers = lines.filter((l) => needs.get(l) !== null && needs.get(l) !== undefined);
  const pair = shadowPair(lines);
  const suppliers = lines.filter(
    (l) => l.derived?.known.ports && poePortsOut(l.derived!).length > 0 && activeQty(l, pair) > 0,
  );
  if (consumers.length === 0 && suppliers.length === 0) {
    return [];
  }
  const qty = (l: DerivedLine) => l.view.line.qty;
  // What gives PoE out, one by one. A pair's shadow powers nothing while it stands by, and a gateway's ports are less those that the internet connection and the pair's own cable take.
  const units: UnitRef[] = suppliers.flatMap((l) =>
    Array.from({ length: qty(l) }, (_, n) => ({ line: l, n })).filter((u) => pairRole(u, pair) !== 'shadow'),
  );
  const incoming = internetAtGateways(lines, internet);
  const portsOut = (u: UnitRef): Port[] =>
    poePortsOut({ ...u.line.derived!, ports: openPorts(u.line, pairRole(u, pair), incoming).ports });

  // A switch on a PoE input draws what it uses itself, and what it passes on, which is the devices on it.
  const poweredSwitches = new Set(consumers.filter(isPoweredSwitch));
  // A third-party one whose own draw isn't given is taken to draw all its class allows, whatever is on it.
  const drawsMost = (l: DerivedLine) => l.stands === 'switch' && metric(l.derived, 'power_draw_excl_poe_w') === null;
  const drawOf = (l: DerivedLine): number | null =>
    poweredSwitches.has(l) && !drawsMost(l)
      ? (metric(l.derived, 'power_draw_excl_poe_w') ?? 0)
      : metric(l.derived, 'power_draw_max_w');
  const noDraw = consumers.filter((l) => drawOf(l) === null);
  const noBudget = suppliers.filter((l) => budget(l).watts === null);
  const unchosen = noBudget.filter((l) => budget(l).choose);
  const demand = consumers.reduce((n, l) => n + qty(l) * (drawOf(l) ?? 0), 0);
  const supply = units.reduce((n, u) => n + (budget(u.line).watts ?? 0), 0);
  const devices = consumers.reduce((n, l) => n + qty(l), 0);
  const need = new Map<string, number>();
  for (const l of consumers) {
    need.set(needs.get(l)!, (need.get(needs.get(l)!) ?? 0) + qty(l));
  }
  const have = new Map<string, number>();
  for (const u of units) {
    for (const p of portsOut(u)) {
      have.set(p.poe_class, (have.get(p.poe_class) ?? 0) + p.count);
    }
  }
  const sockets = [...have.values()].reduce((a, b) => a + b, 0);
  const out: PlanCheck[] = [];

  if (suppliers.length === 0) {
    // Nothing supplies PoE, so every device is left without; a PoE injector for each would do.
    const bare = consumers.filter((l) => !isPoweredSwitch(l));
    if (outcome) {
      outcome.stranded = bare.reduce((n, l) => n + qty(l), 0);
    }
    if (trace) {
      trace.poeLost = bare.flatMap((l) => Array.from({ length: qty(l) }, () => l));
      trace.poeSwitches = consumers
        .filter(isSwitchLine)
        .flatMap((line) => Array.from({ length: qty(line) }, (_, n) => ({ unit: { line, n }, powered: false })));
    }
    out.push({
      id: 'poe-power',
      label: 'PoE power',
      verdict: 'bad',
      shortfall: true,
      text: `${devices} PoE-powered ${devices === 1 ? 'device needs' : 'devices need'} up to ${demand} W (${byClass(need)}); nothing in the plan supplies PoE.`,
    });
    return out;
  }
  if (consumers.length === 0) {
    out.push({
      id: 'poe-power',
      label: 'PoE power',
      verdict: 'info',
      text: `${supply} W of PoE budget and ${byClass(have)} ${sockets === 1 ? 'port' : 'ports'}, and no PoE-powered device in the plan yet.`,
    });
    return out;
  }

  // Switches that can't be bought now don't really supply anything.
  const unavailable = suppliers.filter((l) => l.view.state !== 'in');
  if (consumers.length > 0 && unavailable.length > 0) {
    out.push({
      id: 'poe-stock',
      label: 'PoE switches',
      verdict: 'warn',
      shortfall: true,
      text: `${list(unavailable)} ${unavailable.length === 1 && qty(unavailable[0]!) === 1 ? "isn't" : "aren't"} in stock, so the PoE power and ports it gives can't be had now.`,
    });
  }

  // Power. Known demand already over the known supply is bad whatever the unknowns are.
  if (demand > supply && noBudget.length === 0) {
    out.push({
      id: 'poe-power',
      label: 'PoE power',
      verdict: 'bad',
      shortfall: true,
      text: `Devices can draw up to ${demand} W, over the ${supply} W the plan supplies.`,
    });
  } else if (noDraw.length > 0 || noBudget.length > 0) {
    const why = [
      noDraw.length > 0 && `no power draw is known for ${list(noDraw)}`,
      noBudget.length > unchosen.length &&
        `no PoE budget is known for ${list(noBudget.filter((l) => !unchosen.includes(l)))}`,
      unchosen.length > 0 &&
        `how ${list(unchosen)} ${unchosen.length === 1 && qty(unchosen[0]!) === 1 ? 'is' : 'are'} powered hasn't been chosen, and the PoE it passes on depends on that`,
    ]
      .filter(Boolean)
      .join('; ');
    out.push({
      id: 'poe-power',
      label: 'PoE power',
      verdict: 'unknown',
      text: `Can't tell: ${why}. Known so far: ${demand} W drawn, ${supply} W supplied.`,
    });
  } else {
    out.push({
      id: 'poe-power',
      label: 'PoE power',
      verdict: demand <= supply ? 'ok' : 'bad',
      shortfall: demand > supply,
      text: `Devices draw up to ${demand} W of the ${supply} W supplied.`,
    });
  }

  // Ports: a device needs a port of at least its class.
  const lost = unplaced(need, have);
  out.push({
    id: 'poe-ports',
    label: 'PoE ports',
    verdict: lost === 0 ? 'ok' : 'bad',
    shortfall: lost > 0,
    text: `${byClass(need)} ${devices === 1 ? 'device' : 'devices'} for ${byClass(have)} ${sockets === 1 ? 'port' : 'ports'}${lost > 0 ? `: ${lost} can't be given a port of a high enough class` : ''}.`,
  });

  // Which device goes on which switch: each switch has a budget of its own, so the total isn't enough.
  const placing: {
    line: DerivedLine;
    rank: number;
    speed: number;
    draw: number;
    exclude?: ReadonlySet<number>;
    best?: boolean;
  }[] = [];
  for (const l of consumers) {
    for (let i = 0; i < qty(l); i++) {
      placing.push({
        line: l,
        rank: rank(needs.get(l)!),
        speed: (l.derived && deviceSpeed(l.derived)) ?? 0,
        draw: drawOf(l) ?? 0,
      });
    }
  }
  const budgets = units.map((u) => budget(u.line).watts ?? Infinity);
  const groups: { unit: number; label: string; count: number; rank: number; speed: number; poeClass: string }[] = [];
  const depths = unitDepths(lines, internet);
  const socketList: Socket[] = units.flatMap((u, unit) =>
    portsOut(u).flatMap((p) => {
      const group =
        groups.push({
          unit,
          label: `${p.max_speed_mbps > 0 ? `${formatSpeed(p.max_speed_mbps)} ` : ''}${p.poe_class}`,
          count: p.count,
          rank: rank(p.poe_class),
          speed: p.max_speed_mbps > 0 ? p.max_speed_mbps : Infinity,
          poeClass: p.poe_class,
        }) - 1;
      return Array.from({ length: p.count }, () => ({
        rank: rank(p.poe_class),
        speed: p.max_speed_mbps > 0 ? p.max_speed_mbps : Infinity,
        unit,
        group,
        gateway: isGatewayLine(u.line),
        depth: depths.get(u.line)?.[u.n] ?? Infinity,
      }));
    }),
  );
  placing.forEach((d) => {
    if (poweredSwitches.has(d.line)) {
      d.exclude = new Set(units.flatMap((u, k) => (u.line === d.line ? [k] : [])));
      d.best = true;
    }
  });
  // A PoE injector is a one-port supplier that takes a switch port of its own, so a device goes on one only when no switch can power it.
  const injectorUnit = units.map((u) => isInjector(u.line.derived));
  const capOf = (k: number) => (injectorUnit[k] ? (links.get(units[k]!.line)?.[units[k]!.n] ?? Infinity) : Infinity);
  // Devices the search has chosen to go on an injector whatever the switches could do: this many of each line, the first ones.
  const pinned = new Set<number>();
  for (const [line, n] of pins) {
    placing
      .flatMap((d, i) => (d.line === line && !d.exclude ? [i] : []))
      .slice(0, n)
      .forEach((i) => pinned.add(i));
  }
  // What the plan says a device plugs into: there or nowhere, unless an injector powers it (which then plugs in there).
  const chosen = chosenHosts(lines);
  const unitKey = units.map((u) => lineKey(u.line.view.line));
  const place = (): (Placement | null)[] => {
    const result: (Placement | null)[] = placing.map(() => null);
    let open = socketList;
    const left = [...budgets];
    const fill = (idx: number[], on: (x: Socket) => boolean) => {
      const got = allocate(
        idx.map((i) => placing[i]!),
        open.filter(on),
        left,
      );
      idx.forEach((i, k) => {
        const at = got[k]!;
        result[i] = at;
        if (at) {
          const taken = open.findIndex((x) => x.unit === at.unit && x.group === at.group);
          open = open.filter((_, j) => j !== taken);
          left[at.unit] = left[at.unit]! - placing[i]!.draw;
        }
      });
    };
    const onInjector = (x: Socket) => injectorUnit[x.unit]!;
    if (pinned.size > 0) {
      fill([...pinned], onInjector);
    }
    const waiting = (which: (l: DerivedLine) => boolean) =>
      placing.flatMap((d, i) => (result[i] === null && which(d.line) ? [i] : []));
    // Devices with a choice come first, so that the others can't take their ports.
    for (const into of new Set(chosen.values())) {
      fill(
        waiting((l) => chosen.get(l) === into),
        (x) => unitKey[x.unit] === into,
      );
    }
    for (const [into, n] of held) {
      const keep = new Set(
        open
          .filter((x) => unitKey[x.unit] === into)
          .sort((x, y) => x.rank - y.rank || x.speed - y.speed)
          .slice(0, n),
      );
      open = open.filter((x) => !keep.has(x));
    }
    if (feedFirst) {
      const i = placing.findIndex((d) => d.line === feedFirst.line) + feedFirst.n;
      if (placing[i]?.line === feedFirst.line && result[i] === null) {
        fill([i], (x) => x.gateway);
      }
    }
    // Everything else goes on the switches, and what they can't power on whatever injectors are left.
    fill(
      waiting((l) => !chosen.has(l)),
      (x) => !onInjector(x),
    );
    if (injectorUnit.includes(true)) {
      fill(
        waiting((l) => chosen.has(l)),
        onInjector,
      );
      fill(
        waiting(() => true),
        onInjector,
      );
    }
    // What runs through an injector goes no faster than the link the injector is plugged in by.
    return result.map((at) => {
      return at && injectorUnit[at.unit] ? { ...at, speed: Math.min(at.speed, capOf(at.unit)) } : at;
    });
  };
  let placed = place();
  // A switch on a PoE input draws the load of the devices placed on it, which depends on where it goes: settle it in a few rounds.
  if (poweredSwitches.size > 0) {
    const own = placing.map((d) => d.draw);
    for (let round = 0; round < 6; round++) {
      const load = new Map<DerivedLine, number>();
      placing.forEach((d, i) => {
        const at = placed[i];
        if (at) {
          load.set(units[at.unit]!.line, (load.get(units[at.unit]!.line) ?? 0) + d.draw);
        }
      });
      let changed = false;
      const seen = new Map<DerivedLine, number>();
      placing.forEach((d, i) => {
        if (!poweredSwitches.has(d.line)) {
          return;
        }
        const next = own[i]! + (drawsMost(d.line) ? 0 : (load.get(d.line) ?? 0) / qty(d.line));
        if (Math.abs(next - d.draw) > 1e-9) {
          changed = true;
        }
        d.draw = next;
        // Its own budget downstream is that of the port it is on.
        const n = seen.get(d.line) ?? 0;
        seen.set(d.line, n + 1);
        const option = budgetOf(d.line, powering).option;
        const at = placed[i];
        const k = units.findIndex((u) => u.line === d.line && u.n === n);
        if (option?.poeInputs && at && k >= 0) {
          const b = poeBudgetAt(option, groups[at.group]!.rank) ?? 0;
          if (b !== budgets[k]) {
            changed = true;
          }
          budgets[k] = b;
        }
      });
      if (!changed) {
        break;
      }
      placed = place();
    }
    // Two switches can't power each other: where the chain of who powers whom comes back round, none of them is.
    const hostOf = (line: DerivedLine): DerivedLine | null => {
      const i = placing.findIndex((d, k) => d.line === line && placed[k] !== null);
      return i < 0 ? null : units[placed[i]!.unit]!.line;
    };
    placing.forEach((d, i) => {
      if (!poweredSwitches.has(d.line) || !placed[i]) {
        return;
      }
      let at: DerivedLine | null = hostOf(d.line);
      for (let hops = 0; at && hops < 20; hops++) {
        if (at === d.line) {
          placed[i] = null;
          return;
        }
        at = hostOf(at);
      }
    });
  }
  const stranded = placing.filter((_, i) => placed[i] === null);
  const nth = new Map<DerivedLine, number>();
  const unitOf = placing.map((d): UnitRef => {
    const n = nth.get(d.line) ?? 0;
    nth.set(d.line, n + 1);
    return { line: d.line, n };
  });
  if (outcome) {
    // Cameras on an NVR's PoE ports take none of a switch's or gateway's, so only a switch or gateway counts as a host.
    const onNetwork = (k: number) => isSwitchLine(units[k]!.line) || isGatewayLine(units[k]!.line);
    outcome.onSwitches = placed.filter((at) => at !== null && !injectorUnit[at.unit] && onNetwork(at.unit)).length;
    const hosts = placed.flatMap((at, i): (PoeHost & { unit: number })[] =>
      at === null
        ? []
        : [
            {
              unit: at.unit,
              line: units[at.unit]!.line,
              n: units[at.unit]!.n,
              speed: groups[at.group]!.speed,
              poeClass: groups[at.group]!.poeClass,
              ...(isSwitchLine(unitOf[i]!.line) ? { feeds: unitOf[i]! } : {}),
              ...(chosen.has(unitOf[i]!.line) ? { chosen: true as const } : {}),
            },
          ],
    );
    outcome.hosted = hosts.filter((h) => !injectorUnit[h.unit] && onNetwork(h.unit));
    outcome.injected = hosts.filter((h) => injectorUnit[h.unit] && h.feeds);
    outcome.stranded = stranded.length;
    outcome.carrying = new Map();
    placed.forEach((at) => {
      if (at && injectorUnit[at.unit]) {
        outcome.carrying.set(units[at.unit]!.line, (outcome.carrying.get(units[at.unit]!.line) ?? 0) + 1);
      }
    });
    outcome.tied = placed.flatMap((at, i) => {
      const to = chosen.get(placing[i]!.line);
      return at && to !== undefined && injectorUnit[at.unit] ? [{ ...units[at.unit]!, to }] : [];
    });
    const slowedNow = placing.filter((d, i) => placed[i] !== null && placed[i]!.speed < d.speed);
    outcome.slowed = slowedNow.length;
    outcome.crawling = placing.filter(
      (d, i) => placed[i] !== null && placed[i]!.speed < Math.min(1000, d.speed),
    ).length;
    outcome.lostMbps = placing.reduce(
      (n, d, i) => n + (placed[i] !== null && placed[i]!.speed < d.speed ? d.speed - placed[i]!.speed : 0),
      0,
    );
  }
  if (trace) {
    trace.poeHosts = placing.flatMap((d, i) =>
      placed[i] && !poweredSwitches.has(d.line)
        ? [
            {
              line: d.line,
              n: unitOf[i]!.n,
              host: units[placed[i]!.unit]!,
              link: {
                speed: Math.min(
                  groups[placed[i]!.group]!.speed,
                  d.speed > 0 ? d.speed : Infinity,
                  capOf(placed[i]!.unit),
                ),
                media: 'RJ45',
                capable: d.speed > 0 ? d.speed : Infinity,
              },
            },
          ]
        : [],
    );
    trace.poeLost = stranded.filter((d) => !poweredSwitches.has(d.line)).map((d) => d.line);
    trace.poeSwitches = unitOf.flatMap((unit, i) =>
      isSwitchLine(unit.line) ? [{ unit, powered: placed[i] !== null }] : [],
    );
    trace.poe = units.map((u, k) => ({
      unit: u,
      usedW: placing.reduce((n, d, i) => n + (placed[i]?.unit === k ? d.draw : 0), 0),
      budgetW: budgets[k] === Infinity ? null : budgets[k]!,
      sparePorts: socketList.filter((x) => x.unit === k).length - placed.filter((a) => a?.unit === k).length,
    }));
  }
  const loose = stranded.filter((d) => !chosen.has(d.line));
  const atPower = out.findIndex((c) => c.id === 'poe-power');
  if (loose.length > 0 && lost === 0 && demand <= supply && out[atPower]?.verdict === 'ok') {
    const names = [...new Set(loose.map((d) => name(d.line)))].join(', ');
    out[atPower] = {
      id: 'poe-power',
      label: 'PoE power',
      verdict: 'bad',
      shortfall: true,
      text: `The ${supply} W adds up, but each switch has its own budget, and no way of dividing the devices among them powers all: ${loose.length} of ${names} ${loose.length === 1 ? 'is' : 'are'} left without.`,
    };
  }
  // What has to go on one switch and can't be powered there is short whatever the plan adds up to, so the switch is named.
  for (const into of new Set(stranded.flatMap((d) => chosen.get(d.line) ?? []))) {
    const host = lines.find((l) => lineKey(l.view.line) === into)!;
    const counts = new Map<string, number>();
    stranded
      .filter((d) => chosen.get(d.line) === into)
      .forEach((d) => counts.set(name(d.line), (counts.get(name(d.line)) ?? 0) + 1));
    const what = `${[...counts].map(([nm, c]) => `${c} × ${nm}`).join(', ')}, set to plug into it`;
    const known = !!host.derived?.known.ports;
    const text = known
      ? `${name(host)} has no PoE port of a high enough class, or not enough power, left for ${what}.`
      : `The ports of ${name(host)} aren't known, so it may not power ${what}.`;
    const was = out[atPower]!;
    const passed = was.verdict === 'ok';
    out[atPower] = {
      ...was,
      verdict: known || was.verdict === 'bad' ? 'bad' : 'unknown',
      shortfall: known || was.shortfall,
      text: passed ? text : `${was.text} ${text}`,
    };
  }
  // With a class shortfall the ports check above says it all. The placement still ran for the trace, so the topology can show what fit and what didn't.
  if (lost > 0) {
    return out;
  }

  // Each device on a port group, spelled out: one valid arrangement, not the only one.
  const label = (u: UnitRef) => unitLabel(u, pairRole(u, pair));
  const detail: NonNullable<PlanCheck['detail']> = units.map((u, k) => {
    const used = placing.reduce((n, d, i) => n + (placed[i]?.unit === k ? d.draw : 0), 0);
    const rows = groups.flatMap((g, gi) => {
      if (g.unit !== k) {
        return [];
      }
      const on = new Map<string, number>();
      let taken = 0;
      placing.forEach((d, i) => {
        const at = placed[i];
        if (at?.group !== gi) {
          return;
        }
        taken++;
        const key = `${name(d.line)}${at.speed < d.speed ? ` (runs at ${formatSpeed(at.speed)})` : ''}`;
        on.set(key, (on.get(key) ?? 0) + 1);
      });
      const what = [...on].map(([nm, c]) => `${c} × ${nm}`);
      if (taken < g.count) {
        what.push(`${g.count - taken} spare`);
      }
      return [{ text: `${g.count} × ${g.label} ports:`, items: what }];
    });
    return { title: `${label(u)}: ${used} of ${budgets[k] === Infinity ? '?' : budgets[k]} W`, rows };
  });
  if (stranded.length > 0) {
    const counts = new Map<string, number>();
    for (const d of stranded) {
      counts.set(name(d.line), (counts.get(name(d.line)) ?? 0) + 1);
    }
    detail.push({ title: 'No port or power left for', rows: [...counts].map(([nm, c]) => `${c} × ${nm}`) });
  }
  const finite = budgets.every((b) => b !== Infinity);
  const slowedDevices = placing
    .map((d, i) => ({ d, i }))
    .filter(({ d, i }) => placed[i] !== null && placed[i]!.speed < d.speed);
  const slowest = slowedDevices.reduce<(typeof slowedDevices)[number] | undefined>(
    (a, b) => (a === undefined || placed[b.i]!.speed < placed[a.i]!.speed ? b : a),
    undefined,
  );
  const stats: PoeStats = {
    stranded: stranded.length,
    slowed: slowedDevices.length,
    crawling: placing.filter((d, i) => placed[i] !== null && placed[i]!.speed < Math.min(1000, d.speed)).length,
    slowestMbps: slowest ? placed[slowest.i]!.speed : null,
    slowedFromMbps: slowest ? slowest.d.speed : null,
    // What is left on the switches: an injector in the plan is a way of powering one device, not room for more.
    spareWatts: finite
      ? budgets.reduce((n, b, k) => n + (injectorUnit[k] ? 0 : b), 0) -
        placing.reduce((n, d, i) => n + (placed[i] && !injectorUnit[placed[i]!.unit] ? d.draw : 0), 0)
      : null,
    sparePorts:
      socketList.filter((x) => !injectorUnit[x.unit]).length -
      placed.filter((at) => at !== null && !injectorUnit[at.unit]).length,
    devices: placing.length,
    netSpare: null,
  };
  const layout: PlanCheck = {
    id: 'poe-layout',
    label: 'PoE layout',
    verdict: 'info',
    text: `One way to put each device on a port${units.length > 1 ? `, across ${units.length} switches` : ''}.`,
    detail,
    stats,
  };

  if (stranded.length > 0 && demand <= supply) {
    out.push(layout);
    return out;
  }
  out.push(layout);
  out.push(...speedCheck(placing, placed));
  return out;
}

/** The product types that could go in a rack, so a desktop one is worth a mention. An access point or camera never would. */
const RACKABLE_TYPES = new Set(['Switches', 'Gateways', 'Storage']);
/** Store categories that could too: the recorders and consoles filed with the cameras (the Instant and the CloudKey+ are desktop). */
const RACKABLE_CATEGORIES = new Set(['physical-security-nvr']);

/** Rack-mount accessories in the plan, and how many of each device that needs one have none (so are loose, on a shelf). */
function rackMounting(lines: DerivedLine[]): { mounts: DerivedLine[]; loose: Map<DerivedLine, number> } {
  const slugOf = (l: DerivedLine) => l.view.product?.slug ?? '';
  // Rack-mount accessories take rack space themselves, and hold the devices that fit them: those are no longer loose.
  const mounts = lines.filter((l) => RACK_MOUNTS[slugOf(l)]);
  const room = mounts.map((l) => ({
    mount: RACK_MOUNTS[slugOf(l)]!,
    left: RACK_MOUNTS[slugOf(l)]!.capacity * l.view.line.qty,
  }));
  const loose = new Map<DerivedLine, number>(); // how many of a device that needs a mount have none
  for (const l of lines.filter((x) => NEEDS_RACK_MOUNT.has(slugOf(x)))) {
    let need = l.view.line.qty;
    for (const r of room) {
      const take = r.mount.fits.includes(slugOf(l)) ? Math.min(need, r.left) : 0;
      r.left -= take;
      need -= take;
    }
    loose.set(l, need);
  }
  return { mounts, loose };
}

/** How many units of each line go in a rack: rack-mount equipment, and what is held by a rack-mount accessory in the plan. */
function rackedUnits(lines: DerivedLine[]): Map<DerivedLine, number> {
  const slugOf = (l: DerivedLine) => l.view.product?.slug ?? '';
  const { loose } = rackMounting(lines);
  const out = new Map<DerivedLine, number>();
  for (const l of lines) {
    const stated =
      RACK_UNITS[slugOf(l)] !== undefined || (RACK_PANELS.has(slugOf(l)) && panelUnits(l.view.line.sku) !== null);
    const mounted = !!l.derived?.known.rack && l.derived.rack.mountable && !NEEDS_RACK_MOUNT.has(slugOf(l));
    if (stated || mounted) {
      out.set(l, l.view.line.qty);
    } else if (NEEDS_RACK_MOUNT.has(slugOf(l))) {
      out.set(l, l.view.line.qty - (loose.get(l) ?? l.view.line.qty));
    }
  }
  return out;
}

/**
 * The rack checks alone (rack space, and rack fit when the plan has a rack), for the rack finders, which also ask for room
 * for equipment that isn't in the plan and for rack units left free.
 */
export const rackChecks = (lines: DerivedLine[], opts: RackFitOptions = {}, trace?: Trace): PlanCheck[] =>
  rackCheck(lines, trace, opts);

function rackCheck(lines: DerivedLine[], trace?: Trace, opts: RackFitOptions = {}): PlanCheck[] {
  const slugOf = (l: DerivedLine) => l.view.product?.slug ?? '';
  const rackable = (l: DerivedLine) =>
    !!l.stands ||
    RACKABLE_TYPES.has(l.view.product?.type ?? '') ||
    RACKABLE_CATEGORIES.has(l.view.product?.category ?? '') ||
    NEEDS_RACK_MOUNT.has(slugOf(l));

  const { mounts, loose } = rackMounting(lines);

  // Rack equipment the store doesn't describe as such (a PDU, a patch panel), of a height known here.
  const statedUnits = (l: DerivedLine) =>
    RACK_UNITS[slugOf(l)] ?? (RACK_PANELS.has(slugOf(l)) ? panelUnits(l.view.line.sku) : null) ?? undefined;
  const stated = lines.filter((l) => statedUnits(l) !== undefined);
  // What is stated here isn't counted again when the product's specs (an override, say) say it is rack-mount too.
  const mounted = lines.filter(
    (l) =>
      statedUnits(l) === undefined &&
      l.derived?.known.rack &&
      l.derived.rack.mountable &&
      !NEEDS_RACK_MOUNT.has(slugOf(l)),
  );
  // Equipment that sits on a shelf or desk, and equipment whose mounting isn't known (not the same thing).
  const desktop = lines.filter(
    (l) =>
      (rackable(l) && l.derived?.known.rack && !l.derived.rack.mountable && !NEEDS_RACK_MOUNT.has(slugOf(l))) ||
      (loose.get(l) ?? 0) > 0,
  );
  const unsureMounting = lines.filter((l) => rackable(l) && !l.derived?.known.rack && !NEEDS_RACK_MOUNT.has(slugOf(l)));
  if (
    mounted.length === 0 &&
    stated.length === 0 &&
    mounts.length === 0 &&
    desktop.length === 0 &&
    unsureMounting.length === 0
  ) {
    if (trace) {
      trace.rackItems = [];
    }
    return rackFitCheck(lines, [], opts);
  }

  if (trace) {
    trace.rack = [
      ...mounted.filter((l) => l.derived!.rack.units > 0).map((l) => ({ line: l, units: l.derived!.rack.units })),
      ...stated.map((l) => ({ line: l, units: statedUnits(l)! })),
      ...desktop.map((l) => ({ line: l, units: null })),
    ];
  }
  const unitsOf = (l: DerivedLine) => l.derived!.rack.units;
  const unsureHeight = mounted.filter((l) => unitsOf(l) <= 0);
  const sized = [
    ...mounted.filter((l) => unitsOf(l) > 0).map((l) => ({ l, u: unitsOf(l) })),
    ...stated.map((l) => ({ l, u: statedUnits(l)! })),
    ...mounts.map((l) => ({ l, u: RACK_MOUNTS[slugOf(l)]!.units })),
  ];
  const total = sized.reduce((n, x) => n + x.l.view.line.qty * x.u, 0);
  // A panel is named with its variant, since the product alone doesn't say which one ("Brush Panel", the 1U being said after).
  const rackName = (l: DerivedLine) => {
    if (!RACK_PANELS.has(slugOf(l))) {
      return name(l);
    }
    const kind = (l.view.variant?.title || l.view.line.sku).replace(/^\d+U\s+/i, '');
    return `${name(l)} (${kind})`;
  };
  // One line for each rack unit, so the numbers run with the rack: a 2U device is listed twice.
  const units = sized.flatMap((x) => Array.from({ length: x.l.view.line.qty * x.u }, () => `${rackName(x.l)} ${x.u}U`));
  const parts = sized.map((x) => `${x.l.view.line.qty > 1 ? `${x.l.view.line.qty} × ` : ''}${rackName(x.l)} ${x.u}U`);
  const heading =
    sized.length > 0 || unsureHeight.length > 0 ? `${total}U of rack space` : 'Nothing in the plan goes in a rack';
  const unsure = unsureHeight.length > 0 || unsureMounting.length > 0;
  // A device that needs a mount may be only partly covered by the ones in the plan.
  const shelf = desktop.map((l) =>
    (loose.get(l) ?? 0) > 0 && (loose.get(l) ?? 0) < l.view.line.qty
      ? `${name(l)} (${loose.get(l)} of ${l.view.line.qty})`
      : name(l),
  );
  const groups: NonNullable<PlanCheck['groups']> = [
    ...(unsureHeight.length > 0
      ? [{ text: `Can't tell: the height of ${list(unsureHeight)} isn't known. ${heading} so far.` }]
      : []),
    { text: unsureHeight.length > 0 ? 'Counted so far' : heading, ordered: true, items: units },
    ...(desktop.length > 0 ? [{ text: 'Not rack-mount, so it needs a shelf or desk space:', items: shelf }] : []),
    ...(unsureMounting.length > 0
      ? [
          {
            text: `Can't tell whether ${list(unsureMounting)} ${unsureMounting.length === 1 ? 'is' : 'are'} rack-mount.`,
          },
        ]
      : []),
  ];
  const flat = [
    unsureHeight.length > 0
      ? `Can't tell: the height of ${list(unsureHeight)} isn't known. ${heading}${parts.length > 0 ? ` (${parts.join(', ')})` : ''} so far.`
      : `${heading}${parts.length > 0 ? ` (${parts.join(', ')})` : ''}.`,
    desktop.length > 0 && `Not rack-mount, so it needs a shelf or desk space: ${shelf.join(', ')}.`,
    unsureMounting.length > 0 &&
      `Can't tell whether ${list(unsureMounting)} ${unsureMounting.length === 1 ? 'is' : 'are'} rack-mount.`,
  ].filter(Boolean);
  // What the racks have to take: everything counted above, what sits in a rack-mount accessory, and what is of unknown height.
  const held = lines
    .filter((l) => NEEDS_RACK_MOUNT.has(slugOf(l)))
    .map((l) => ({ line: l, name: name(l), count: l.view.line.qty - (loose.get(l) ?? 0), units: 0 }));
  const items: RackItem[] = [
    ...sized.map((x) => ({ line: x.l, name: rackName(x.l), count: x.l.view.line.qty, units: x.u })),
    ...unsureHeight.map((l) => ({ line: l, name: name(l), count: l.view.line.qty, units: null })),
    ...held,
  ];
  if (trace) {
    trace.rackItems = items;
  }
  const fit = rackFitCheck(lines, items, opts);
  if (trace && lines.some(isRack)) {
    trace.rackFit = true;
  }
  return [
    { id: 'rack', label: 'Rack space', verdict: unsure ? 'unknown' : 'info', text: flat.join(' '), groups },
    ...fit,
  ];
}

/** A point in a nested list: a device, with what is plugged into it under it. */
export interface TreeNode {
  text: string;
  children?: TreeNode[];
}

/** A PDU or UPS in the plan (one unit of it), and what is plugged into its sockets. */
interface SocketHost {
  line: DerivedLine;
  sockets: number;
  pdus: SocketHost[];
  devices: Map<DerivedLine, number>;
}

const hostUsed = (h: SocketHost) => h.pdus.length + [...h.devices.values()].reduce((a, b) => a + b, 0);

/** Where everything in one place (the rack, or outside it) is plugged in: the tree of it, and what is left for the wall. */
function plugIn(
  pdus: SocketHost[],
  upses: SocketHost[],
  leaf: { l: DerivedLine; n: number }[],
): { nodes: TreeNode[]; wall: Map<DerivedLine, number> } {
  // PDUs first, into the first UPS socket free.
  const wallPdus: SocketHost[] = [];
  for (const p of pdus) {
    const ups = upses.find((u) => hostUsed(u) < u.sockets);
    if (ups) {
      ups.pdus.push(p);
    } else {
      wallPdus.push(p);
    }
  }
  // Then the devices: PDU sockets, then UPS sockets, then the wall.
  const loose = new Map<DerivedLine, number>();
  for (const { l, n } of leaf) {
    let left = n;
    for (const h of [...pdus, ...upses]) {
      const take = Math.min(left, h.sockets - hostUsed(h));
      if (take > 0) {
        h.devices.set(l, (h.devices.get(l) ?? 0) + take);
      }
      left -= Math.max(take, 0);
    }
    if (left > 0) {
      loose.set(l, left);
    }
  }
  const wall = new Map<DerivedLine, number>();
  for (const h of [...upses, ...wallPdus]) {
    wall.set(h.line, (wall.get(h.line) ?? 0) + 1);
  }
  for (const [l, n] of loose) {
    wall.set(l, (wall.get(l) ?? 0) + n);
  }

  const deviceNode = (l: DerivedLine, n: number): TreeNode => ({ text: `${n > 1 ? `${n} × ` : ''}${name(l)}` });
  const hostNode = (h: SocketHost): TreeNode => {
    const u = hostUsed(h);
    const children = [...h.pdus.map(hostNode), ...[...h.devices].map(([l, n]) => deviceNode(l, n))];
    return {
      text: `${name(h.line)}${u > 0 ? ` (${u} of ${h.sockets} outlets used)` : ''}`,
      ...(children.length > 0 ? { children } : {}),
    };
  };
  return {
    nodes: [...upses.map(hostNode), ...wallPdus.map(hostNode), ...[...loose].map(([l, n]) => deviceNode(l, n))],
    wall,
  };
}

/**
 * The wall outlets the plan needs. A device that runs on mains power (its own cord or an adapter) and isn't powered over
 * PoE has a plug to place. A UPS is plugged into the wall. PDUs are plugged in next: into a UPS socket if there is one,
 * else the wall. Then each other device takes a PDU socket, failing that a UPS socket, failing that a wall outlet. Only
 * what is left for the wall is counted. What is in the rack is plugged in among the rack's PDUs and UPSes, and what
 * is outside it among the others. A switch that can run either way counts by the input chosen for it; until that's
 * chosen it can't be told.
 */
function outletCheck(lines: DerivedLine[], powering: Powering, trace?: Trace): PlanCheck[] {
  const socketsOf = (l: DerivedLine) => acSocketsOf(l.view.product?.slug ?? '');
  const racked = rackedUnits(lines);
  const inRack = (l: DerivedLine) => (socketsOf(l)?.rack ? l.view.line.qty : (racked.get(l) ?? 0));
  const leaf: { l: DerivedLine; n: number }[] = [];
  const undecided: DerivedLine[] = [];
  for (const l of lines) {
    const d = l.derived;
    if (socketsOf(l) || !d || !d.power.some((p) => p.kind === 'ac') || isPoePowered(l, powering)) {
      continue;
    }
    const b = budgetOf(l, powering);
    if (b.choose) {
      undecided.push(l);
    } else if (!b.option || b.option.poeClass === null) {
      leaf.push({ l, n: l.view.line.qty });
    }
  }
  // The units of each PDU and UPS, the first of each line's that are in the rack going there.
  const hosts = (kind: 'pdu' | 'ups'): { inside: SocketHost[]; outside: SocketHost[] } => {
    const out = { inside: [] as SocketHost[], outside: [] as SocketHost[] };
    for (const l of lines.filter((x) => socketsOf(x)?.kind === kind)) {
      for (let i = 0; i < l.view.line.qty; i++) {
        (i < inRack(l) ? out.inside : out.outside).push({
          line: l,
          sockets: socketsOf(l)!.sockets,
          pdus: [],
          devices: new Map(),
        });
      }
    }
    return out;
  };
  const pdus = hosts('pdu');
  const upses = hosts('ups');
  if (
    leaf.length === 0 &&
    undecided.length === 0 &&
    pdus.inside.length + pdus.outside.length + upses.inside.length + upses.outside.length === 0
  ) {
    return [];
  }

  const inside = plugIn(
    pdus.inside,
    upses.inside,
    leaf.map(({ l, n }) => ({ l, n: Math.min(n, inRack(l)) })).filter((x) => x.n > 0),
  );
  const outside = plugIn(
    pdus.outside,
    upses.outside,
    leaf.map(({ l, n }) => ({ l, n: n - Math.min(n, inRack(l)) })).filter((x) => x.n > 0),
  );
  const count = (m: Map<DerivedLine, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  const outlets = (n: number) => `${n} AC ${n === 1 ? 'outlet' : 'outlets'}`;
  const wall = new Map<DerivedLine, number>();
  for (const m of [inside.wall, outside.wall]) {
    for (const [l, n] of m) {
      wall.set(l, (wall.get(l) ?? 0) + n);
    }
  }
  if (trace) {
    trace.outlets = [...wall].map(([line, n]) => ({ line, n }));
  }

  const total = count(wall);
  const unsure =
    undecided.length > 0
      ? `Can't tell how ${list(undecided)} will be powered, so ${undecided.length === 1 ? 'it is' : 'they are'} not counted.`
      : '';
  const so = undecided.length > 0 ? ' so far' : '';
  const items = [...wall].map(([l, n]) => `${n > 1 ? `${n} × ` : ''}${name(l)}`);
  const used = (hs: SocketHost[]) => hs.reduce((n, h) => n + hostUsed(h), 0);
  const cap = (hs: SocketHost[]) => hs.reduce((n, h) => n + h.sockets, 0);
  const allPdus = [...pdus.inside, ...pdus.outside];
  const allUpses = [...upses.inside, ...upses.outside];
  const sockets = [
    allPdus.length > 0 && `${used(allPdus)} of ${cap(allPdus)} PDU ${cap(allPdus) === 1 ? 'socket' : 'sockets'} used`,
    allUpses.length > 0 &&
      `${used(allUpses)} of ${cap(allUpses)} UPS ${cap(allUpses) === 1 ? 'socket' : 'sockets'} used`,
  ].filter((x): x is string => !!x);
  const socketText = sockets.length > 0 ? `${sockets.join(', ')}.` : '';

  // The rack's and the rest's get a heading each, unless there is only one.
  const placed = [
    { who: 'The rack requires', p: inside },
    { who: 'Other items require', p: outside },
  ].filter((x) => x.p.nodes.length > 0);
  const sections = placed.map(({ who, p }) => ({
    heading:
      placed.length === 1 && inside.nodes.length === 0
        ? `Requires ${outlets(count(p.wall))}${so}`
        : `${who} ${outlets(count(p.wall))}${so}`,
    nodes: p.nodes,
  }));
  return [
    {
      id: 'outlets',
      label: 'AC outlets',
      verdict: undecided.length > 0 ? 'unknown' : 'info',
      text: [`${outlets(total)}${so}${items.length > 0 ? ` (${items.join(', ')})` : ''}.`, socketText, unsure]
        .filter(Boolean)
        .join(' '),
      tree: {
        ...(unsure ? { note: unsure } : {}),
        sections: sections.length > 0 ? sections : [{ heading: `Requires ${outlets(total)}${so}`, nodes: [] }],
      },
    },
  ];
}

/** A switch set to run on an adapter the store sells separately needs one for each, in the plan. */
function powerInputCheck(lines: DerivedLine[], powering: Powering): PlanCheck[] {
  const have = (slug: string) =>
    lines.filter((l) => l.view.product?.slug === slug).reduce((n, l) => n + l.view.line.qty, 0);
  const short: string[] = [];
  const wanted = new Map<string, number>();
  for (const l of lines) {
    const a = budgetOf(l, powering).option?.adapter;
    if (a) {
      wanted.set(a.slug, (wanted.get(a.slug) ?? 0) + l.view.line.qty);
    }
  }
  for (const l of lines) {
    const a = budgetOf(l, powering).option?.adapter;
    if (!a || have(a.slug) >= wanted.get(a.slug)!) {
      continue;
    }
    short.push(
      `${name(l)} runs on the ${a.watts} W AC adapter, which is sold separately: the plan has ${have(a.slug)} of the ${wanted.get(a.slug)} it needs`,
    );
  }
  if (short.length === 0) {
    return [];
  }
  return [{ id: 'power-adapter', label: 'Power adapter', verdict: 'warn', text: `${[...new Set(short)].join('; ')}.` }];
}

/** True when nothing could be read from a product's specification: it has none yet (newly announced, or not collected yet), or none of it is usable. Not for a product none are expected for, nor for an RJ45 module, whose are stated in the code. */
export function lacksSpecs(l: DerivedLine): boolean {
  if (l.gap === 'not-expected' || moduleSlug(l.view.product?.slug)) {
    return false;
  }
  const d = l.derived;
  if (!d) {
    return true;
  }
  const k = d.known;
  return !k.ports && !k.poe && !k.radios && !k.rack && !k.dims && d.metrics.length === 0 && d.power.length === 0;
}

/**
 * Says which products have no tech specs to check against. The other checks can only judge what the specs state, so
 * a product without them is left out of them (it may need PoE, a port, rack space or an outlet, or be a controller
 * or recorder, and the plan won't know). That is common for newly announced products, and for a catalog just
 * collected from the store. A product that has none and shouldn't is not named (see `SpecsGap`).
 */
function specsCheck(lines: DerivedLine[]): PlanCheck[] {
  const missing = lines.filter((l) => l.view.product && lacksSpecs(l));
  if (missing.length === 0) {
    return [];
  }
  const n = missing.length;
  const pending = missing.filter((l) => l.gap === 'pending');
  const none = missing.filter((l) => l.gap === 'none');
  const unusable = missing.filter((l) => l.gap === 'unusable');
  const why = [
    pending.length > 0
      ? `${list(pending)} ${pending.length === 1 ? "hasn't" : "haven't"} been read from the store yet`
      : '',
    none.length > 0 ? `the store publishes none for ${list(none)}` : '',
    unusable.length > 0 ? `what the store publishes for ${list(unusable)} gives nothing to check with` : '',
  ].filter(Boolean);
  return [
    {
      id: 'specs',
      label: 'Tech specs',
      verdict: 'unknown',
      text: `No tech specs are known yet for ${list(missing)}, so ${n === 1 ? 'it is' : 'they are'} left out of the checks: ${n === 1 ? 'its' : 'their'} power, ports, rack space, and whether ${n === 1 ? 'it is' : 'they are'} a controller or recorder, aren't counted. The results may be incomplete.${why.length > 0 ? ` (${why.join('; ')}.)` : ''}`,
    },
  ];
}

/**
 * What the plan adds up to, from the products' derived specifications: whether the PoE switches can
 * power the PoE devices, whether every other device has a switch port, and how much rack they take. A check appears only when the plan has something
 * for it, and says "can't tell" rather than guessing when a number is missing. `keepDays` is how long the plan's NVRs are to keep
 * footage, if there is a target, and `ispMbps` and `ispPort` the speed of its internet connection and the kind of port it comes in on,
 * if they are given.
 */
export function planChecks(
  lines: DerivedLine[],
  hosting: Hosting = {},
  powering: Powering = {},
  trace?: Trace,
  keepDays?: number,
  ispMbps?: number,
  ispPort?: IspPort,
): PlanCheck[] {
  const internet: Internet = { mbps: ispMbps, port: ispPort };
  let first = layout(lines, powering, internet, new Map());
  // A switch that another powers can't be the root, so the one that should be is powered by a gateway where one can, unless that leaves a device
  // stranded or slower: one that needed the gateway's port, or that the switch has less power for on it.
  const top = topSwitch(lines);
  if (
    top &&
    isPoePowered(top.line, powering) &&
    lines.some((l) => isGatewayLine(l) && l.derived && poePortsOut(l.derived).length > 0)
  ) {
    const fed = layout(lines, powering, internet, new Map(), undefined, top);
    if (lex(fed.score.slice(0, 3), first.score.slice(0, 3)) <= 0) {
      first = fed;
    }
  }
  let best = first;
  // The checks above put each device where its own port and power are best and use an injector only for what is left over. An injector
  // already in the plan is also a way to run a device at the speed of the port it is plugged into, so where the plan has devices stranded or
  // slowed, try giving some of them to injectors and keep whichever way of dividing them leaves the plan best off.
  const injectors = lines.reduce((n, l) => n + (isInjector(l.derived) ? l.view.line.qty : 0), 0);
  if (injectors > 0 && first.score.slice(0, 3).some((x) => x > 0)) {
    const movable = lines.filter((l) => isPoePowered(l, powering) && !isPoweredSwitch(l) && !isInjector(l.derived));
    let tried = 0;
    const walk = (i: number, left: number, pins: Pins) => {
      if (tried > MAX_LAYOUTS) {
        return;
      }
      if (i === movable.length) {
        if (pins.size === 0) {
          return;
        }
        tried++;
        const r = layout(lines, powering, internet, pins, undefined, first.feedFirst);
        if (lex(r.score, best.score) < 0) {
          best = r;
        }
        return;
      }
      const l = movable[i]!;
      for (let n = 0; n <= Math.min(left, l.view.line.qty); n++) {
        const next = new Map(pins);
        if (n > 0) {
          next.set(l, n);
        }
        walk(i + 1, left - n, next);
      }
    };
    walk(0, injectors, new Map());
  }
  const run = best === first && !trace ? best : layout(lines, powering, internet, best.pins, trace, best.feedFirst);
  const all = [
    ...specsCheck(lines),
    ...run.poe,
    ...powerInputCheck(lines, powering),
    ...run.net,
    ...moduleCheck(lines, [...internetModules(lines, internet), ...run.moduleLinks]),
    ...shadowChecks(lines, run.onPrimary, ispMbps, ispPort),
    ...nvrCheck(withoutShadow(lines), keepDays),
    ...roleCheck(lines, hosting, ispMbps, ispPort),
    ...rackCheck(lines, trace),
    ...outletCheck(lines, powering, trace),
  ];
  // The PoE and NVR checks each notice a switch or NVR that can't be bought, and say what a replacement could fix. That is reported once, with the rest of the plan's stock.
  const inStock = (c: PlanCheck) => c.id !== 'poe-stock' && c.id !== 'nvr-stock';
  return [
    ...stockCheck(
      lines,
      all.filter((c) => !inStock(c)),
    ),
    ...all.filter(inStock),
  ];
}

/**
 * Whether everything in the plan can be bought now. That it can is a note, not a pass: it says nothing about whether the plan adds up,
 * so it doesn't count towards the answer. What can't be bought is listed dearest line first (the costliest are the biggest decisions: wait, or find
 * another), and carries the shortfalls of a switch or NVR that can't, so that the finders still offer a replacement.
 */
function stockCheck(lines: DerivedLine[], unavailable: PlanCheck[]): PlanCheck[] {
  if (lines.length === 0) {
    return [];
  }
  // A line that is all owned counts as in stock (see viewLine), so only what is still to be bought is listed.
  const out = lines.map((l) => l.view).filter((v) => v.state !== 'in');
  if (out.length === 0) {
    return [{ id: 'stock', label: 'Stock', verdict: 'info', text: 'Everything in the plan is in stock.' }];
  }
  const poe = unavailable.some((c) => c.shortfall);
  const nvr = unavailable.some((c) => c.nvrShortfall);
  const effects = [
    poe && "The PoE power and ports a switch gives can't be had now.",
    nvr && "The camera capacity an NVR gives can't be had now.",
  ].filter(Boolean);
  const items = out
    .map((v, i) => ({ v, i }))
    .sort((a, b) => (b.v.totalCents ?? -1) - (a.v.totalCents ?? -1) || a.i - b.i)
    .map((x) => x.v);
  return [
    {
      id: 'stock',
      label: 'Stock',
      verdict: 'warn',
      ...(poe ? { shortfall: true } : {}),
      ...(nvr ? { nvrShortfall: true } : {}),
      text: "The following items aren't in stock:",
      stock: { items, ...(effects.length > 0 ? { note: effects.join(' ') } : {}) },
    },
  ];
}

/** The most rounds of keeping PoE ports for what the plan says is to plug in there: each keeps at least one more. */
const MAX_HOLDS = 64;

/** The most ways of dividing devices between switches and injectors that are tried. */
const MAX_LAYOUTS = 400;

/** Compares two lists of numbers, the first difference deciding; negative when `a` is better (lower). */
const lex = (a: number[], b: number[]): number => a.reduce((d, x, i) => d || x - b[i]!, 0);

/**
 * One way of putting the plan's devices on ports: the PoE check and the ports check, the first working out which injectors carry something
 * and how fast their links are for the second and the second saying how fast the first's devices end up. `pins` are devices put on
 * injectors by choice, and `feedFirst` a switch to power from a gateway if one can. The score says how well it came out, lower being
 * better: devices with no port or power, devices below 1 GbE, Mbps lost to slow ports, devices on a gateway's ports, and devices put on
 * injectors.
 */
function layout(
  lines: DerivedLine[],
  powering: Powering,
  internet: Internet,
  pins: Pins,
  trace?: Trace,
  feedFirst?: UnitRef,
) {
  let held: Held = new Map();
  if (chosenHosts(lines).size > 0) {
    // The PoE check comes first, so devices it placed automatically can have the ports of a switch that others are to plug into without
    // PoE. Where one of those finds no port, one is kept from the automatic ones, until all have theirs or there are none to be had.
    for (let round = 0; round < MAX_HOLDS; round++) {
      const { hosted, chosenLost } = arrange(lines, powering, internet, pins, held, undefined, feedFirst);
      const next = new Map(held);
      for (const into of new Set(chosenLost.map((x) => x.into))) {
        const lost = chosenLost.filter((x) => x.into === into && x.copper).length;
        const others = hosted.filter((h) => !h.chosen && lineKey(h.line.view.line) === into).length;
        if (lost > 0 && others > 0) {
          next.set(into, (held.get(into) ?? 0) + Math.min(lost, others));
        }
      }
      if ([...next].every(([k, n]) => held.get(k) === n)) {
        break;
      }
      held = next;
    }
  }
  return arrange(lines, powering, internet, pins, held, trace, feedFirst);
}

/** One round of `layout`, with so many PoE ports held back. */
function arrange(
  lines: DerivedLine[],
  powering: Powering,
  internet: Internet,
  pins: Pins,
  held: Held,
  trace?: Trace,
  feedFirst?: UnitRef,
) {
  const outcome: PoeOutcome = {
    onSwitches: null,
    hosted: [],
    injected: [],
    stranded: 0,
    carrying: new Map(),
    tied: [],
    slowed: 0,
    crawling: 0,
    lostMbps: 0,
  };
  const hasInjector = lines.some((l) => isInjector(l.derived));
  let poe = poeCheck(
    lines,
    powering,
    hasInjector ? undefined : trace,
    outcome,
    pins,
    undefined,
    internet,
    held,
    feedFirst,
  );
  // Only the devices on a switch's PoE port take one of its ports: those on an injector take its (which is a device with a port of its own), and those with nothing take none.
  let hosted = outcome.hosted;
  const scratch: Trace = trace ?? {};
  const wired = () =>
    netPortCheck(
      lines,
      hosted,
      (l) => isPoePowered(l, powering),
      scratch,
      false,
      outcome.carrying,
      internet,
      outcome.injected,
      outcome.tied,
    );
  let net = wired();
  const stranded = outcome.stranded;
  if (hasInjector) {
    // What runs through an injector goes no faster than the port the injector is on, so the PoE check is run again knowing those.
    // That can put a switch on another injector, and then the wiring, which runs through it, is done again: a few rounds settle it.
    const fed = () =>
      outcome.injected
        .map((h) => `${lines.indexOf(h.line)}#${h.n}>${lines.indexOf(h.feeds!.line)}#${h.feeds!.n}`)
        .sort()
        .join();
    for (let round = 0; round < 3; round++) {
      const links: InjectorLinks = new Map();
      const add = (u: UnitRef, speed: number) => {
        const row = links.get(u.line) ?? [];
        row[u.n] = speed;
        links.set(u.line, row);
      };
      for (const h of scratch.portHosts ?? []) {
        if (isInjector(h.line.derived)) {
          add(h, h.link.speed);
        }
      }
      for (const l of scratch.uplinks ?? []) {
        if (l.via) {
          add(l.via.unit, l.link.speed);
        }
      }
      const before = fed();
      poe = poeCheck(lines, powering, trace, outcome, pins, links, internet, held, feedFirst);
      if (fed() === before) {
        break;
      }
      hosted = outcome.hosted;
      net = wired();
    }
  }
  // An injector for each device left without needs a switch port to plug into: say so when there is one to spare.
  // A gateway with only PoE devices on it has no ports check to show, but still has ports to spare.
  const spare =
    (
      net.find((c) => c.id === 'net-ports') ??
      (stranded > 0
        ? netPortCheck(lines, hosted, (l) => isPoePowered(l, powering), undefined, true, undefined, internet).find(
            (c) => c.id === 'net-ports',
          )
        : undefined)
    )?.net?.spare ?? 0;
  const short =
    stranded > 0 && spare > 0
      ? poe.find((c) => c.shortfall && (c.id === 'poe-ports' || c.id === 'poe-power'))
      : undefined;
  if (short) {
    short.injectorShortfall = true;
  }
  // Devices on the primary of a shadow mode pair itself, with one cable to a gateway that can fail.
  const primary = shadowPair(lines)?.primary;
  const isPrimary = (u: UnitRef) => u.line === primary?.line && u.n === primary.n;
  const onPrimary =
    hosted.filter(isPrimary).length +
    (scratch.portHosts ?? []).filter((h) => isPrimary(h.host) && !isWanSwitchLine(h.line)).length;
  const stats = net.find((c) => c.id === 'net-ports')?.net;
  const score = [
    outcome.stranded + (stats?.unplaced ?? 0),
    outcome.crawling,
    outcome.lostMbps,
    stats?.onGateways ?? 0,
    [...pins.values()].reduce((a, b) => a + b, 0),
  ];
  return {
    poe,
    net,
    score,
    pins,
    feedFirst,
    onPrimary,
    hosted,
    chosenLost: scratch.chosenLost ?? [],
    moduleLinks: scratch.moduleLinks ?? [],
  };
}

/** The sections the checks are shown in, in order. */
export const CHECK_SECTIONS = ['In Stock', 'Controllers', 'Network', 'Physical Space', 'Power'] as const;
export type CheckSection = (typeof CHECK_SECTIONS)[number];

/** Which section a check belongs in, or null for one that is about the plan as a whole (the missing tech specs). */
export function sectionOf(c: PlanCheck): CheckSection | null {
  if (c.id === 'stock') {
    return 'In Stock';
  }
  if (c.id === 'role-gateway' || c.id.startsWith('role-gateway-')) {
    return 'Network';
  }
  if (c.id.startsWith('role-') || c.id.startsWith('nvr')) {
    return 'Controllers';
  }
  if (c.id === 'rack' || c.id === 'rack-fit') {
    return 'Physical Space';
  }
  if (
    c.id === 'poe-power' ||
    c.id === 'poe-ports' ||
    c.id === 'poe-layout' ||
    c.id === 'power-adapter' ||
    c.id === 'outlets'
  ) {
    return 'Power';
  }
  if (c.id.startsWith('poe-') || c.id.startsWith('net-')) {
    return 'Network';
  }
  return null;
}

/** The checks under their section headings, in section order and each section's checks in their own order; checks with no section come first, with no heading. Empty sections are left out. */
export function groupChecks(checks: PlanCheck[]): { title: CheckSection | null; checks: PlanCheck[] }[] {
  const groups = [null, ...CHECK_SECTIONS].map((title) => ({
    title,
    checks: checks.filter((c) => sectionOf(c) === title),
  }));
  return groups.filter((g) => g.checks.length > 0);
}

export interface Answer {
  word: string;
  emoji: string;
  tone: 'ok' | 'warn' | 'bad' | 'unsure';
}

/**
 * The one-line answer to "does it add up?": no if anything is wrong (whatever else is unknown), unsure if a product has
 * no tech specs to check it with (which could change any answer), mostly if anything is a warning or can't be told,
 * yes if every check passed. Notes (info) don't count; with nothing but notes there is no answer.
 */
export function overall(checks: PlanCheck[]): Answer | null {
  const vs = checks.map((c) => c.verdict).filter((v) => v !== 'info');
  if (vs.length === 0) {
    return null;
  }
  if (vs.includes('bad')) {
    return { word: 'No.', emoji: '❌', tone: 'bad' };
  }
  if (checks.some((c) => c.id === 'specs')) {
    return { word: 'Unsure', emoji: '🤷🏻‍♂️', tone: 'unsure' };
  }
  if (vs.some((v) => v !== 'ok')) {
    return { word: 'Mostly', emoji: '👍', tone: 'warn' };
  }
  return { word: 'Yes!', emoji: '🎉', tone: 'ok' };
}
