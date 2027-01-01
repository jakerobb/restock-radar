import { lineKey, type LineState } from './plan';
import { isDescribed } from './devices';
import type { Internet } from './ispPort';
import { planChecks, type DerivedLine, type Link, type Trace, type UnitRef } from './planChecks';
import type { Hosting } from './roles';
import { isGatewayLine, isSwitchLine, isWanSwitchLine, shadowPair } from './roles';
import { MODULE_MEDIA } from './netPorts';
import { pairRole } from './shadow';
import type { Powering } from './powering';

/** The states of a line the store has but won't sell now, which the graph marks on its box. */
const UNBUYABLE = ['out', 'soon', 'preorder', 'distributors'] as const;
const isUnbuyable = (state: LineState): state is (typeof UNBUYABLE)[number] =>
  (UNBUYABLE as readonly string[]).includes(state);

/** A box in the plan drawn as a graph: a WAN switch, a gateway, a switch, or devices of one product plugged into the same one. */
export interface TopoNode {
  key: string;
  /** The product's name; for a switch or gateway the line's own units are told apart by a number. */
  title: string;
  kind: 'wan' | 'gateway' | 'switch' | 'device';
  /** How many identical devices the box stands for. */
  qty: number;
  /** Set for a device or piece of equipment described in the plan rather than a store product: it has no price or stock. */
  described?: true;
  /** How it is plugged in, as "10GbE SFP+"; absent for a gateway, and for what has no port to be on. */
  uplink?: {
    label: string;
    /** Just the speed, "10GbE"; empty when unknown. */ speed: string;
    /** True when the link runs slower than the device could. */ slow: boolean;
    /** The second uplink of a switch on a shadow mode pair, to the shadow, as "10GbE SFP+". */ mirror?: string;
  };
  /** On the primary of a shadow mode pair: the gateway that takes over from it, drawn beside it. What hangs from the primary is on both. */
  shadow?: TopoNode;
  /** Ports left free on a switch. */
  spare?: number;
  /** On a switch that gives PoE: the watts its devices can draw of its budget (null when unknown), and the PoE ports left. */
  poe?: { usedW: number; budgetW: number | null; sparePorts: number };
  /** Rack height of all the box's units together; 'desktop' when it goes on a shelf. Absent when the plan doesn't say. */
  rack?: number | 'desktop';
  /** Wall outlets all the box's units take. */
  outlets?: number;
  /** Set when the product can't be had now. */
  stock?: (typeof UNBUYABLE)[number];
  /** Set when the box has nothing to plug into, or a switch nothing to power it: what is missing. It is drawn where it would have gone. */
  problem?: string;
  /** The checks (by id) that have something to say about the box, so that it and they can be shown together. */
  checks: string[];
  /** What is plugged into it: other switches first, then devices. */
  children: TopoNode[];
}

export interface Topology {
  /**
   * The gateways, or the root switch when there is none, each with what hangs from it; under the WAN switch, when there is one.
   * What has nothing to plug into hangs from the first gateway or switch, as a problem.
   */
  roots: TopoNode[];
}

const name = (l: DerivedLine) => l.label ?? l.view.product?.title ?? l.view.line.ref;
const unitKey = (u: UnitRef) => `${lineKey(u.line.view.line)}#${u.n}`;
/** A speed as "10GbE", "2.5GbE" or "100Mbps"; empty when the store doesn't say. */
const speedText = (mbps: number) => (!Number.isFinite(mbps) ? '' : mbps >= 1000 ? `${mbps / 1000}GbE` : `${mbps}Mbps`);
const uplinkOf = (l: Link): NonNullable<TopoNode['uplink']> => ({
  label: [speedText(l.speed), l.media].filter(Boolean).join(' '),
  speed: speedText(l.speed),
  slow: Number.isFinite(l.speed) && Number.isFinite(l.capable) && l.speed < l.capable,
});
const isSwitch = isSwitchLine;

/**
 * The plan as a tree for drawing: the gateway (or the pair of them in shadow mode) at the top, under a WAN switch if there is one, the switches under what they uplink to, and the devices under
 * the switch or gateway they were given a port on (or, for PoE devices, a PoE port, which is the switch that powers them).
 * It is one arrangement the checks found, not the only one. Null when the plan has no gateway or switch to hang anything
 * from, or only one box to show.
 */
export function buildTopology(
  lines: DerivedLine[],
  hosting: Hosting = {},
  powering: Powering = {},
  internet: Internet = {},
): Topology | null {
  const trace: Trace = {};
  planChecks(lines, hosting, powering, trace, undefined, internet.mbps, internet.port);
  const units: { ref: UnitRef; kind: 'gateway' | 'switch' }[] = lines.flatMap((l) => {
    const kind = isGatewayLine(l) ? 'gateway' : isSwitch(l) ? 'switch' : null;
    return kind ? Array.from({ length: l.view.line.qty }, (_, n) => ({ ref: { line: l, n }, kind })) : [];
  });
  if (units.length === 0) {
    return null;
  }
  const qty = (l: DerivedLine) => l.view.line.qty;
  const pair = shadowPair(lines);
  const title = (u: UnitRef) => `${name(u.line)}${qty(u.line) > 1 && !pairRole(u, pair) ? ` #${u.n + 1}` : ''}`;
  const gateways = units.filter((u) => u.kind === 'gateway' && pairRole(u.ref, pair) !== 'shadow');

  const uplinks = (trace.uplinks ?? []).filter((l) => !l.mirror);
  const parentOf = new Map<string, UnitRef | null>(uplinks.map((l) => [unitKey(l.unit), l.parent]));
  const linkOf = new Map(uplinks.map((l) => [unitKey(l.unit), uplinkOf(l.link)]));
  for (const l of trace.uplinks ?? []) {
    const first = linkOf.get(unitKey(l.unit));
    if (l.mirror && first) {
      first.mirror = uplinkOf(l.link).label;
    }
  }
  const spareOf = new Map(trace.spare?.map((s) => [unitKey(s.unit), s.spare]));
  const poeOf = new Map(
    trace.poe?.map((p) => [unitKey(p.unit), { usedW: p.usedW, budgetW: p.budgetW, sparePorts: p.sparePorts }]),
  );
  /** The switches that run on PoE, and whether anything powers each. */
  const poweredOf = new Map(trace.poeSwitches?.map((s) => [unitKey(s.unit), s.powered]));
  const sfpMissed = new Set(trace.sfpMisses?.map(unitKey));
  const rackOf = new Map(trace.rack?.map((r) => [lineKey(r.line.view.line), r.units]));
  const outletsOf = new Map(trace.outlets?.map((o) => [lineKey(o.line.view.line), o.n]));
  const children = new Map<string, TopoNode[]>();
  const add = (host: UnitRef, node: TopoNode) =>
    children.set(unitKey(host), [...(children.get(unitKey(host)) ?? []), node]);

  const POE_CHECKS = ['poe-power', 'poe-ports', 'poe-layout'];
  const NO_POE = 'No PoE port or power left';
  /** What a box of `count` units of a line says about stock, rack space and outlets, and which of those checks it belongs to. */
  const extras = (
    line: DerivedLine,
    count: number,
  ): Pick<TopoNode, 'rack' | 'outlets' | 'stock'> & { checks: string[] } => {
    const k = lineKey(line.view.line);
    const state = line.view.state;
    const u = rackOf.get(k);
    return {
      ...(rackOf.has(k) ? { rack: u === null || u === undefined ? ('desktop' as const) : u * count } : {}),
      ...(outletsOf.has(k) ? { outlets: Math.min(count, outletsOf.get(k)!) } : {}),
      ...(isUnbuyable(state) ? { stock: state } : {}),
      checks: [
        ...(isUnbuyable(state) ? ['stock'] : []),
        ...(rackOf.has(k) ? ['rack'] : []),
        ...(trace.rackFit && typeof u === 'number' ? ['rack-fit'] : []),
        ...(outletsOf.has(k) ? ['outlets'] : []),
      ],
    };
  };

  // Devices on the same switch that are the same product share a box, unless they are plugged in differently, which would otherwise be hidden.
  const groups = new Map<
    string,
    { host: UnitRef; line: DerivedLine; units: number[]; uplink: TopoNode['uplink']; poe: boolean; module: boolean }
  >();
  const hosted = [
    ...(trace.portHosts ?? []).map((h) => ({ ...h, poe: false })),
    ...(trace.poeHosts ?? []).filter((h) => !isSwitch(h.line)).map((h) => ({ ...h, poe: true })), // a switch has a box of its own
  ].filter((h) => !isWanSwitchLine(h.line)); // drawn above the gateway, not by its management port
  for (const h of hosted) {
    const uplink = uplinkOf(h.link);
    const key = `${unitKey(h.host)}|${lineKey(h.line.view.line)}|${uplink.label}|${uplink.slow}`;
    const g = groups.get(key);
    if (g) {
      g.units.push(h.n);
    } else {
      groups.set(key, {
        host: h.host,
        line: h.line,
        units: [h.n],
        uplink,
        poe: h.poe,
        module: h.link.media === MODULE_MEDIA,
      });
    }
  }
  const devices = [...groups.entries()].sort((a, b) => name(a[1].line).localeCompare(name(b[1].line)));
  /** The boxes of a line's units that other devices can be plugged into (an NVR with PoE ports), and which units each holds. */
  const deviceBoxes = new Map<string, { node: TopoNode; units: number[] }[]>();
  const addBox = (line: DerivedLine, node: TopoNode, units: number[]) => {
    const lk = lineKey(line.view.line);
    deviceBoxes.set(lk, [...(deviceBoxes.get(lk) ?? []), { node, units }]);
  };
  for (const [key, g] of devices) {
    const { checks, ...rest } = extras(g.line, g.units.length);
    const node: TopoNode = {
      key,
      title: name(g.line),
      kind: 'device',
      qty: g.units.length,
      uplink: g.uplink,
      ...(isDescribed(g.line) ? { described: true as const } : {}),
      ...rest,
      checks: [...(g.poe ? POE_CHECKS : ['net-ports']), ...(g.module ? ['net-modules'] : []), ...checks],
      children: [],
    };
    add(g.host, node);
    addBox(g.line, node, g.units);
  }

  const node = (u: { ref: UnitRef; kind: 'gateway' | 'switch' }): TopoNode => {
    const k = unitKey(u.ref);
    const { checks, ...rest } = extras(u.ref.line, 1);
    const poe = poeOf.get(k);
    return {
      key: k,
      title: title(u.ref),
      kind: u.kind,
      qty: 1,
      ...(isDescribed(u.ref.line) ? { described: true as const } : {}),
      ...(u.kind === 'switch' ? { uplink: linkOf.get(k), spare: spareOf.get(k) } : {}),
      ...(poe ? { poe } : {}),
      ...rest,
      ...(poweredOf.get(k) === false ? { problem: NO_POE } : {}),
      checks: [
        'net-ports',
        ...(pairRole(u.ref, pair) ? ['net-shadow'] : []),
        ...(poe || poweredOf.has(k) ? POE_CHECKS : []),
        ...(sfpMissed.has(k) ? ['net-sfp'] : []),
        ...(uplinks.some((l) => l.link.media === MODULE_MEDIA && unitKey(l.unit) === k) ? ['net-modules'] : []),
        ...checks,
      ],
      children: [],
    };
  };
  const nodes = new Map(units.map((u) => [unitKey(u.ref), node(u)] as const));
  if (pair) {
    nodes.get(unitKey(pair.primary))!.shadow = nodes.get(unitKey(pair.shadow))!;
  }
  const roots: TopoNode[] = gateways.map((g) => nodes.get(unitKey(g.ref))!);
  const orphans: TopoNode[] = [];
  /** A switch's box, under that of the injector its uplink goes through when there is one. */
  const throughInjector = (n: TopoNode, key: string): TopoNode => {
    const up = uplinks.find((l) => l.via && unitKey(l.unit) === key);
    if (!up?.via) {
      return n;
    }
    const { line, n: at } = up.via.unit;
    n.uplink = uplinkOf({ ...up.link, media: 'RJ45' });
    const { checks, ...rest } = extras(line, 1);
    const box: TopoNode = {
      key: `via:${unitKey(up.via.unit)}`,
      title: name(line),
      kind: 'device',
      qty: 1,
      uplink: uplinkOf({ ...up.link, capable: up.via.capable }),
      ...rest,
      checks: ['net-ports', ...POE_CHECKS, ...checks],
      children: [n],
    };
    addBox(line, box, [at]);
    return box;
  };
  for (const u of units.filter((u) => u.kind === 'switch')) {
    const key = unitKey(u.ref);
    const n = throughInjector(nodes.get(key)!, key);
    if (!parentOf.has(key)) {
      orphans.push({ ...n, problem: 'No uplink port' });
    } // no uplink was found for it
    else if (parentOf.get(key) === null) {
      roots.push(n);
    } // it uplinks outside the plan
    else {
      add(parentOf.get(key)!, n);
    }
  }
  // A switch before a device under each unit, as the lists were built devices first.
  for (const [k, kids] of children) {
    const n = nodes.get(k);
    if (n) {
      n.children = [...kids.filter((c) => c.kind === 'switch'), ...kids.filter((c) => c.kind !== 'switch')];
    }
  }
  // What is plugged into a device that isn't a switch or gateway (cameras on an NVR's PoE ports) hangs from the box holding that unit.
  for (const [k, kids] of children) {
    if (nodes.has(k)) {
      continue;
    }
    const cut = k.lastIndexOf('#');
    const at = Number(k.slice(cut + 1));
    const box = deviceBoxes.get(k.slice(0, cut))?.find((b) => b.units.includes(at));
    if (box) {
      box.node.children = [...box.node.children, ...kids];
    }
  }
  // An orphan is a copy of its node, so it has to be given what was hung from it.
  for (const o of orphans) {
    o.children = nodes.get(o.key)!.children;
  }

  const lost = new Map<string, TopoNode>();
  const lose = (list: DerivedLine[] | undefined, problem: string, checks: string[]) => {
    for (const l of list ?? []) {
      const k = `${problem}|${lineKey(l.view.line)}`;
      const prev = lost.get(k);
      if (prev) {
        prev.qty++;
        const e = extras(l, prev.qty);
        prev.rack = e.rack;
        prev.outlets = e.outlets;
      } else {
        const { checks: more, ...rest } = extras(l, 1);
        lost.set(k, {
          key: `lost:${k}`,
          title: name(l),
          kind: 'device',
          qty: 1,
          ...(isDescribed(l) ? { described: true as const } : {}),
          ...rest,
          problem,
          checks: [...checks, ...more],
          children: [],
        });
      }
    }
  };
  lose(trace.portLost, 'No port left', ['net-ports']);
  lose(
    trace.poeLost?.filter((l) => !isSwitch(l)),
    NO_POE,
    POE_CHECKS,
  );

  const wans = lines.filter(isWanSwitchLine).map((l): TopoNode => {
    const { checks, ...rest } = extras(l, qty(l));
    return {
      key: `wan:${lineKey(l.view.line)}`,
      title: name(l),
      kind: 'wan',
      qty: qty(l),
      ...rest,
      checks: ['net-wan', ...checks],
      children: [],
    };
  });
  const count = (n: TopoNode): number => 1 + (n.shadow ? 1 : 0) + n.children.reduce((a, c) => a + count(c), 0);
  if (roots.length === 0 || [...wans, ...roots].reduce((a, r) => a + count(r), 0) < 2) {
    return null;
  }
  // What has nothing to plug into hangs from the first root, drawn as a problem.
  roots[0]!.children = [...roots[0]!.children, ...orphans, ...lost.values()];
  // The internet connection comes in through the WAN switch, so the gateways hang from it. A second kind of WAN switch stands beside it.
  const [wan, ...moreWans] = wans;
  if (wan && gateways.length > 0) {
    wan.children = roots.filter((r) => r.kind === 'gateway');
    return { roots: [wan, ...moreWans, ...roots.filter((r) => r.kind !== 'gateway')] };
  }
  return { roots: [...wans, ...roots] };
}
