import { derived, port, product } from '../test/fixtures';
import { viewLine, type PlanLine } from './plan';
import type { DerivedLine } from './planChecks';
import { buildTopology, type TopoNode } from './topology';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
type P = Parameters<typeof port>[0];
const item = (slug: string, qty: number, type: string, d: Parameters<typeof derived>[0]): DerivedLine => {
  const l: PlanLine = { ref: `us/${slug}`, sku: 'SKU-1', qty, addedCents: null };
  return {
    view: viewLine(l, new Map([[l.ref, product({ slug, title: slug.toUpperCase(), type })]])),
    derived: derived({ slug, known, ...d }),
  };
};
const metric = (name: string, value: number) => ({ name, value, unit: 'W', at_least: false, raw: '' });
const gw = (n = 4) => item('gw', 1, 'Gateways', { ports: [port({ count: n, max_speed_mbps: 1000 })] });
const sw = (slug: string, ports: P[] = [{ count: 8, max_speed_mbps: 1000 }], qty = 1) =>
  item(slug, qty, 'Switches', { ports: ports.map((p) => port(p)), metrics: [metric('poe_budget_w', 200)] });
const poeOut = (count: number): P => ({ count, poe_class: 'PoE', poe_direction: 'out', max_speed_mbps: 1000 });
const cam = (qty: number) =>
  item('cam', qty, 'Cameras', {
    ports: [port({ poe_class: 'PoE', poe_direction: 'in' })],
    metrics: [metric('power_draw_max_w', 5)],
  });
const nvr = () => item('nvr', 1, 'Storage', { ports: [port({ max_speed_mbps: 1000 })] });

/** A node as text: "GW[SW[CAM × 4]]". */
const show = (n: TopoNode): string =>
  `${n.title}${n.qty > 1 ? ` × ${n.qty}` : ''}${n.children.length > 0 ? `[${n.children.map(show).join(', ')}]` : ''}`;

describe('buildTopology', () => {
  it('hangs the switch from the gateway and the devices from the switch, identical ones in one box', () => {
    const t = buildTopology([gw(), sw('sw', [{ count: 8, max_speed_mbps: 1000 }, poeOut(8)]), cam(4), nvr()])!;
    expect(t.roots.map(show)).toEqual(['GW[SW[CAM × 4, NVR]]']);
  });

  it('hangs the devices an NVR powers from the NVR', () => {
    const recorder = item('nvr', 1, 'Storage', { ports: [port({ max_speed_mbps: 1000 }), port(poeOut(4))] });
    const t = buildTopology([gw(), sw('sw', [{ count: 8, max_speed_mbps: 1000 }]), recorder, cam(2)])!;
    expect(t.roots.map(show)).toEqual(['GW[SW[NVR[CAM × 2]]]']);
  });

  it('puts a switch that uplinks to another under it, switches before devices', () => {
    const t = buildTopology([
      gw(2),
      sw('a', [
        { count: 1, max_speed_mbps: 10000, media: 'sfp+' },
        { count: 4, max_speed_mbps: 1000 },
      ]),
      sw('b', [{ count: 8, max_speed_mbps: 1000 }]),
      nvr(),
    ])!;
    expect(t.roots).toHaveLength(1);
    expect(t.roots[0]!.title).toBe('GW');
    expect(t.roots[0]!.children.length).toBeGreaterThan(0);
  });

  it('numbers the units of a line that has several', () => {
    const t = buildTopology([gw(), sw('sw', [{ count: 8, max_speed_mbps: 1000 }], 2)])!;
    const titles = (n: TopoNode): string[] => [n.title, ...n.children.flatMap(titles)];
    expect(t.roots.flatMap(titles)).toEqual(expect.arrayContaining(['SW #1', 'SW #2']));
  });

  it('has the root switch at the top when there is no gateway', () => {
    const t = buildTopology([sw('sw', [{ count: 8, max_speed_mbps: 1000 }]), nvr()])!;
    expect(t.roots.map(show)).toEqual(['SW[NVR]']);
  });

  it('hangs devices with no port from the first root, as problems', () => {
    const t = buildTopology(
      [gw(2), nvr(), nvr()].slice(0, 2).concat(item('nvr2', 1, 'Storage', { ports: [port({ max_speed_mbps: 1000 })] })),
    )!;
    const lost = t.roots[0]!.children.filter((n) => n.problem);
    expect(lost.map((n) => [n.title, n.problem])).toEqual([['NVR2', 'No port left']]);
    expect(lost[0]!.checks).toContain('net-ports');
  });

  it('still draws the devices when no PoE port is of a high enough class for one of them', () => {
    const ap = item('ap', 1, 'Access Points', {
      ports: [port({ poe_class: 'PoE+', poe_direction: 'in' })],
      metrics: [metric('power_draw_max_w', 20)],
    });
    const t = buildTopology([gw(), sw('sw', [{ count: 8, max_speed_mbps: 1000 }, poeOut(2)]), cam(2), ap])!;
    expect(t.roots.map(show)).toEqual(['GW[SW[CAM × 2], AP]']);
    const lost = t.roots[0]!.children.filter((n) => n.problem);
    expect(lost.map((n) => [n.title, n.problem])).toEqual([['AP', 'No PoE port or power left']]);
  });

  it('labels how each box is plugged in, and how many ports a switch has spare', () => {
    const t = buildTopology([gw(), sw('sw', [{ count: 8, max_speed_mbps: 1000 }]), nvr()])!;
    const swNode = t.roots[0]!.children[0]!;
    expect(t.roots[0]!.uplink).toBeUndefined();
    expect(swNode.uplink).toEqual({ label: '1GbE RJ45', speed: '1GbE', slow: false });
    expect(swNode.spare).toBe(6);
    expect(swNode.children[0]!.uplink).toEqual({ label: '1GbE RJ45', speed: '1GbE', slow: false });
    expect(swNode.children[0]!.spare).toBeUndefined();
  });

  it('marks an uplink slower than the device could do', () => {
    const fast: P = { count: 2, max_speed_mbps: 10000, media: 'sfp+' };
    const t = buildTopology([gw(2), sw('sw', [{ count: 8, max_speed_mbps: 1000 }, fast])])!;
    const swNode = t.roots[0]!.children[0]!;
    // The gateway has no cage, so the switch's 10G cage can't be used: it runs at 1 GbE.
    expect(swNode.uplink).toEqual({ label: '1GbE RJ45', speed: '1GbE', slow: true });
  });

  it("says how much of a switch's PoE budget is drawn, and how many PoE ports are left", () => {
    const t = buildTopology([gw(), sw('sw', [{ count: 8, max_speed_mbps: 1000 }, poeOut(8)]), cam(4)])!;
    const swNode = t.roots[0]!.children[0]!;
    expect(swNode.poe).toEqual({ usedW: 20, budgetW: 200, sparePorts: 4 });
    const cams = swNode.children[0]!;
    expect(cams.checks).toEqual(expect.arrayContaining(['poe-power', 'poe-ports']));
    expect(swNode.checks).toEqual(expect.arrayContaining(['net-ports', 'poe-layout']));
  });

  it('marks what the checks say about a switch uplinked over copper for want of a cage', () => {
    const fast: P = { count: 2, max_speed_mbps: 10000, media: 'sfp+' };
    const t = buildTopology([gw(2), sw('sw', [{ count: 8, max_speed_mbps: 1000 }, fast])])!;
    expect(t.roots[0]!.children[0]!.checks).not.toContain('net-sfp'); // the gateway has no cage to give, which a switch can't fix
  });

  it('is null with nothing to hang from, or with a single box', () => {
    expect(buildTopology([cam(2), nvr()])).toBeNull();
    expect(buildTopology([gw()])).toBeNull();
  });
});

describe('buildTopology with a switch that only runs on PoE', () => {
  const small = (qty = 1) =>
    item('small', qty, 'Switches', {
      ports: [port({ count: 1, poe_class: 'PoE', poe_direction: 'in' }), port({ count: 4 })],
      metrics: [metric('power_draw_max_w', 5)],
    });
  const boxes = (n: TopoNode): TopoNode[] => [n, ...n.children.flatMap(boxes)];

  it('draws it once, as a switch, under the one that powers it', () => {
    const t = buildTopology([gw(), sw('sw', [{ count: 1 }, poeOut(4)]), small(2)])!;
    expect(t.roots.map(show)).toEqual(['GW[SW[SMALL #1, SMALL #2]]']);
    const node = t.roots[0]!.children[0]!.children[0]!;
    expect(node).toMatchObject({ kind: 'switch', uplink: { label: '1GbE RJ45' }, spare: 4 });
    expect(node.problem).toBeUndefined();
    expect(node.checks).toEqual(expect.arrayContaining(['net-ports', 'poe-power', 'poe-ports', 'poe-layout']));
  });

  it('says on its own box when nothing can power it', () => {
    const problems = (lines: DerivedLine[]) =>
      buildTopology(lines)!
        .roots.flatMap(boxes)
        .filter((n) => n.title.startsWith('SMALL'))
        .map((n) => [n.title, n.kind, n.problem]);
    const missing = 'No PoE port or power left';
    // One PoE port for two of them, and then none at all.
    expect(problems([gw(), sw('sw', [{ count: 8 }, poeOut(1)]), small(2)])).toEqual([
      ['SMALL #1', 'switch', undefined],
      ['SMALL #2', 'switch', missing],
    ]);
    expect(problems([gw(), sw('sw', [{ count: 8 }]), small()])).toEqual([['SMALL', 'switch', missing]]);
  });

  it('is drawn under the injector that powers it', () => {
    const injector = item('inj', 2, 'Accessories', {
      ports: [
        port({ count: 1, source: 'injector' }),
        port({ count: 1, poe_class: 'PoE', poe_direction: 'out', source: 'injector' }),
      ],
      metrics: [metric('poe_budget_w', 15.4)],
    });
    const t = buildTopology([gw(), sw('sw', [{ count: 8 }]), injector, small(), cam(1)])!;
    // The other injector, with the camera, is plugged into a switch like any device.
    const all = t.roots.flatMap(boxes);
    expect(
      all
        .filter((n) => n.title === 'INJ')
        .map(show)
        .sort(),
    ).toEqual(['INJ[CAM]', 'INJ[SMALL]']);
    expect(all.find((n) => n.title === 'SMALL')).toMatchObject({ kind: 'switch', uplink: { label: '1GbE RJ45' } });
    expect(all.find((n) => show(n) === 'INJ[SMALL]')!.uplink).toMatchObject({ label: '1GbE RJ45', slow: false });
    // Even when it is the only switch, with or without a gateway above.
    expect(buildTopology([gw(), injector, small(2)])!.roots.map(show)).toEqual(['GW[INJ[SMALL #1[INJ[SMALL #2]]]]']);
    expect(buildTopology([injector, small()])!.roots[0]!.children.map((n) => n.title)).toContain('SMALL');
  });
});

describe('buildTopology with a switch that has several PoE inputs', () => {
  it('says on its box when nothing can power it', () => {
    const flex = item('flex', 1, 'Switches', {
      ports: [port({ count: 1, poe_class: 'PoE++', poe_direction: 'in' }), port(poeOut(4))],
      poe_budget: [
        { name: 'PoE++ input', watts: 46, selected: false },
        { name: 'PoE+ input', watts: 20, selected: false },
      ],
    });
    const box = (lines: DerivedLine[]) => buildTopology(lines)!.roots[0]!.children[0]!;
    expect(box([gw(), flex])).toMatchObject({ title: 'FLEX', problem: 'No PoE port or power left' });
    const host = box([gw(), sw('sw', [{ count: 8 }, { ...poeOut(1), poe_class: 'PoE++' }]), flex]);
    expect(show(host)).toBe('SW[FLEX]');
    expect(host.children[0]!.problem).toBeUndefined();
  });
});

describe('buildTopology with a PoE injector', () => {
  it('hangs the device an injector powers from the injector, which is plugged into the switch', () => {
    const injector = item('inj', 1, 'Accessories', {
      ports: [
        port({ count: 1, max_speed_mbps: 1000, source: 'injector' }),
        port({ count: 1, max_speed_mbps: 1000, poe_class: 'PoE', poe_direction: 'out', source: 'injector' }),
      ],
      metrics: [metric('poe_budget_w', 15.4)],
    });
    // The switch has no PoE of its own, so the camera is on the injector.
    const t = buildTopology([gw(), sw('sw', [{ count: 8, max_speed_mbps: 1000 }]), injector, cam(1)])!;
    expect(t.roots.map(show)).toEqual(['GW[SW[INJ[CAM]]]']);
  });
});

describe('buildTopology placing PoE devices', () => {
  const out = (count: number, poe_class: string, max_speed_mbps: number): P => ({
    count,
    poe_class,
    poe_direction: 'out',
    max_speed_mbps,
  });
  const sfp = (count: number): P => ({ count, max_speed_mbps: 10000, media: 'sfp+' });
  const powered = (slug: string, qty: number, poe_class: string, max_speed_mbps: number) =>
    item(slug, qty, 'Access Points', {
      ports: [port({ poe_class, poe_direction: 'in', max_speed_mbps })],
      metrics: [metric('power_draw_max_w', 20)],
    });
  const switchWith = (slug: string, ports: P[], budget: number) =>
    item(slug, 1, 'Switches', { ports: ports.map((p) => port(p)), metrics: [metric('poe_budget_w', budget)] });
  const gateway = (ports: P[]) =>
    item('gw', 1, 'Gateways', { ports: ports.map((p) => port(p)), metrics: [metric('poe_budget_w', 30)] });

  it("puts a device on a switch's port before the gateway's, when the gateway's is just as good a fit", () => {
    const t = buildTopology([
      gateway([sfp(1), out(1, 'PoE+', 2500)]),
      switchWith('sw', [sfp(1), out(4, 'PoE+', 2500)], 200),
      powered('modem', 1, 'PoE+', 2500),
    ])!;
    expect(t.roots.map(show)).toEqual(['GW[SW[MODEM]]']);
  });

  it("still uses the gateway's PoE port when no switch has one left", () => {
    const t = buildTopology([
      gateway([sfp(1), out(1, 'PoE+', 2500)]),
      switchWith('sw', [sfp(1), out(1, 'PoE+', 2500)], 200),
      powered('modem', 2, 'PoE+', 2500),
    ])!;
    expect(t.roots.map(show)).toEqual(['GW[SW[MODEM], MODEM]']);
  });

  it('fills the shallower switch first, and puts the rest on the deeper one only where its ports are faster than what is left', () => {
    // HD is the root (more cages); XG hangs from it. Both have 10GbE PoE++ ports; HD has two, the rest of its PoE ports being 2.5GbE.
    const hd = switchWith('hd', [sfp(2), out(2, 'PoE++', 10000), out(8, 'PoE+', 2500)], 600);
    const xg = switchWith('xg', [sfp(1), out(8, 'PoE++', 10000)], 155);
    const t = buildTopology([gateway([{ count: 1 }, sfp(1)]), xg, hd, powered('xgs', 4, 'PoE++', 10000)])!;
    expect(t.roots.map(show)).toEqual(['GW[HD[XG[XGS × 2], XGS × 2]]']);
    const [hdNode] = t.roots[0]!.children;
    const xgNode = hdNode!.children.find((c) => c.kind === 'switch')!;
    // Nothing is held to 2.5GbE: the third and fourth went to the 10GbE ports of the deeper switch.
    expect(xgNode.children[0]!.uplink!.slow).toBe(false);
    expect(hdNode!.children.find((c) => c.kind === 'device')!.uplink!.slow).toBe(false);
  });

  it('does not hold a class-or-speed-matched port back for a shallower switch', () => {
    // The 2.5GbE PoE+ camera takes the PoE+ port on the deeper switch rather than a PoE++ 10GbE one on the root, which an XGS will need.
    const hd = switchWith('hd', [sfp(2), out(1, 'PoE++', 10000)], 600);
    const xg = switchWith('xg', [sfp(1), out(2, 'PoE+', 2500)], 155);
    const t = buildTopology([
      gateway([{ count: 1 }, sfp(1)]),
      xg,
      hd,
      powered('cam2', 1, 'PoE+', 2500),
      powered('xgs', 1, 'PoE++', 10000),
    ])!;
    expect(t.roots.map(show)).toEqual(['GW[HD[XG[CAM2], XGS]]']);
  });
});
