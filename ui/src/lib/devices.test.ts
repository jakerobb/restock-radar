import { derived, port, product, variant } from '../test/fixtures';
import {
  cleanDevice,
  deviceKey,
  deviceLine,
  deviceLines,
  deviceSummary,
  deviceTitle,
  parseDevices,
  portSummary,
  MAX_DEVICES,
  type ApGear,
  type EndDevice,
  type NetGear,
  type PlanDevice,
  type PortGroup,
  type RackGear,
} from './devices';
import { decodePlan, encodePlan, MAX_SLUG, viewLine, type PlanLine } from './plan';
import { planChecks, type DerivedLine } from './planChecks';
import { prunePlugs } from './plugs';
import { findSwitches } from './switchFinder';
import { buildTopology } from './topology';
import type { CatalogRow } from './catalog';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
const metric = (name: string, value: number) => ({ name, value, unit: 'W', at_least: false, raw: '' });
const dev = (over: Partial<EndDevice> = {}): EndDevice => ({
  kind: 'device',
  id: 'a1',
  name: 'Office drops',
  media: 'rj45',
  speedMbps: 1000,
  poe: '',
  count: 1,
  ...over,
});
const item = (slug: string, qty: number, type: string, d: Parameters<typeof derived>[0]): DerivedLine => {
  const l: PlanLine = { ref: `us/${slug}`, sku: 'SKU-1', qty, addedCents: null };
  return {
    view: viewLine(l, new Map([[l.ref, product({ slug, title: slug.toUpperCase(), type })]])),
    derived: derived({ slug, known, ...d }),
  };
};
const sw = (ports: Parameters<typeof port>[0][]) =>
  item('sw', 1, 'Switches', { ports: ports.map((p) => port(p)), metrics: [metric('poe_budget_w', 30)] });

describe('cleanDevice', () => {
  it('keeps a device as described, tidying the name', () => {
    expect(cleanDevice(dev({ name: '  NAS \n box ' }))).toEqual(dev({ name: 'NAS box' }));
  });

  it('refuses what is not a device, and corrects what it can', () => {
    expect(cleanDevice(null)).toBeNull();
    expect(cleanDevice({ ...dev(), media: 'coax' })).toBeNull();
    // A speed the port can't have, a count out of range, PoE on a cage, watts over the class.
    expect(cleanDevice(dev({ media: 'sfp+', speedMbps: 1000, poe: 'PoE' }))).toMatchObject({
      speedMbps: 10000,
      poe: '',
    });
    expect(cleanDevice(dev({ count: 500 }))!.count).toBe(99);
    expect(cleanDevice(dev({ count: 0 }))!.count).toBe(1);
    expect((cleanDevice(dev({ poe: 'PoE', watts: 40 })) as EndDevice).watts).toBe(12.95);
    expect((cleanDevice(dev({ watts: 5 })) as EndDevice).watts).toBeUndefined();
  });

  it('reads a list, skipping junk and giving a repeated id a new one', () => {
    const list = parseDevices([dev(), 'junk', dev({ name: 'TV' })]);
    expect(list.map((d) => d.name)).toEqual(['Office drops', 'TV']);
    expect(list[0]!.id).not.toBe(list[1]!.id);
    expect(parseDevices(Array.from({ length: 30 }, () => dev()))).toHaveLength(MAX_DEVICES);
  });

  it('says what the port is', () => {
    expect(portSummary(dev())).toBe('RJ45 1 GbE');
    expect(portSummary(dev({ poe: 'PoE+' }))).toBe('RJ45 1 GbE, PoE+ (up to 25.5 W)');
    expect(portSummary(dev({ poe: 'PoE+', watts: 9 }))).toBe('RJ45 1 GbE, PoE+ (9 W)');
    expect(portSummary(dev({ media: 'sfp28', speedMbps: 25000 }))).toBe('SFP28 25 GbE');
  });
});

describe('described devices in the checks', () => {
  it('take switch ports, so a plan can come up short', () => {
    const plan = [sw([{ count: 4, max_speed_mbps: 1000 }])];
    expect(planChecks([...plan, ...deviceLines([dev({ count: 2 })])]).find((c) => c.id === 'net-ports')?.verdict).toBe(
      'ok',
    );
    const short = planChecks([...plan, ...deviceLines([dev({ count: 6 })])]).find((c) => c.id === 'net-ports')!;
    expect(short.verdict).toBe('bad');
    expect(short.text).toContain('Office drops');
  });

  it('take PoE ports and budget when powered over PoE, the class maximum when no draw is given', () => {
    const plan = [sw([{ count: 4, max_speed_mbps: 1000, poe_class: 'PoE+', poe_direction: 'out' }])];
    expect(planChecks([...plan, deviceLine(dev({ poe: 'PoE+' }))]).find((c) => c.id === 'poe-power')).toMatchObject({
      verdict: 'ok',
      text: expect.stringContaining('25.5 W'),
    });
    expect(
      planChecks([...plan, deviceLine(dev({ poe: 'PoE+', count: 2 }))]).find((c) => c.id === 'poe-power')?.verdict,
    ).toBe('bad');
    expect(
      planChecks([...plan, deviceLine(dev({ poe: 'PoE+', watts: 10, count: 2 }))]).find((c) => c.id === 'poe-power')
        ?.verdict,
    ).toBe('ok');
  });

  it('need an SFP cage when that is their only port', () => {
    const copper = [sw([{ count: 8, max_speed_mbps: 1000 }])];
    const checks = planChecks([...copper, deviceLine(dev({ media: 'sfp+', speedMbps: 10000 }))]);
    expect(checks.find((c) => c.id === 'net-ports')).toMatchObject({
      verdict: 'bad',
      text: expect.stringContaining('Office drops needs an SFP-style port'),
    });
    const caged = [
      sw([
        { count: 8, max_speed_mbps: 1000 },
        { count: 2, media: 'sfp+', max_speed_mbps: 10000 },
      ]),
    ];
    expect(
      planChecks([...caged, deviceLine(dev({ media: 'sfp+', speedMbps: 10000 }))]).find((c) => c.id === 'net-ports')
        ?.verdict,
    ).toBe('ok');
  });

  it('are always to hand, and never named as missing specs, a stock problem, a rack or outlet need, or a Network controller to find', () => {
    const checks = planChecks(deviceLines([dev()]));
    expect(checks.find((c) => c.id === 'stock')?.verdict).toBe('info');
    expect(
      checks.some((c) => c.id === 'specs' || c.id === 'role-network' || c.id === 'outlets' || c.id === 'rack'),
    ).toBe(false);
    // Anything on a network still needs something to route it.
    expect(checks.find((c) => c.id === 'role-gateway')?.verdict).toBe('warn');
  });

  it('hang in the topology under their switch, marked as described', () => {
    const t = buildTopology([sw([{ count: 8, max_speed_mbps: 1000 }]), deviceLine(dev({ name: 'NAS', count: 2 }))])!;
    const nas = t.roots[0]!.children[0]!;
    expect(nas).toMatchObject({ title: 'NAS', qty: 2, described: true, kind: 'device' });
  });

  it('make the switch finder offer a switch with enough ports', () => {
    const row = (slug: string, count: number, cents: number): CatalogRow => {
      const p = product({
        slug,
        title: slug,
        type: 'Switches',
        variants: [variant({ sku: slug, price_cents: cents })],
      });
      return {
        product: p,
        derived: derived({
          slug,
          known,
          ports: [port({ count, max_speed_mbps: 1000 })],
          power: [{ kind: 'ac', poe_class: '', detail: '' }],
        }),
        price: null,
      } as unknown as CatalogRow;
    };
    const rows = [row('small', 5, 5000), row('big', 16, 9000)];
    const products = new Map(rows.map((r) => [`us/${r.product.slug}`, r.product]));
    const s = findSwitches(deviceLines([dev({ count: 10 })]), rows, products);
    // The small one needs three of itself (one port each for two uplinks); the big one does it alone.
    expect(s.options[0]).toMatchObject({ qty: 1, row: { product: { slug: 'big' } } });
  });
});

describe('described devices in a share link', () => {
  const p = product({ variants: [variant({ sku: 'SKU-1', num: 9 })] });
  const l: PlanLine = { ref: 'us/' + p.slug, sku: 'SKU-1', qty: 2, addedCents: null };
  const strip = (ds: PlanDevice[]) => ds.map((d) => ({ ...d, id: undefined }));

  it('travel, name, port, PoE and all, with or without products', () => {
    const devices = [
      dev({ name: 'Café 🙂' }),
      dev({ name: '', media: 'sfp28', speedMbps: 25000, count: 3 }),
      dev({ name: 'Cams', poe: 'PoE++', watts: 33.3, speedMbps: 2500 }),
    ];
    const slug = encodePlan([l], [p], {}, {}, 'Garage', devices);
    expect(decodePlan(slug, [p])).toMatchObject({ name: 'Garage', lines: [{ sku: 'SKU-1', qty: 2 }] });
    expect(strip(decodePlan(slug, [p])!.devices)).toEqual(strip(devices));
    expect(strip(decodePlan(encodePlan([], [p], {}, {}, '', devices), [p])!.devices)).toEqual(strip(devices));
    expect(decodePlan(encodePlan([l], [p]), [p])!.devices).toEqual([]);
  });

  it('fit the longest plan in a slug we will read', () => {
    const many = Array.from({ length: MAX_DEVICES }, (_, i) =>
      dev({ id: `d${i}`, name: '🙂'.repeat(40), poe: 'PoE+++', watts: 71.3, count: 99 }),
    );
    const ps = Array.from({ length: 100 }, (_, i) =>
      product({ slug: `p${i}`, variants: [variant({ sku: 'S', num: 2 ** 28 + i })] }),
    );
    const lines = ps.map((x) => ({ ref: `us/${x.slug}`, sku: 'S', qty: 99, addedCents: null, owned: 50 }));
    const slug = encodePlan(lines, ps, { network: 'self' }, {}, '🙂'.repeat(50), many);
    expect(slug.length).toBeLessThanOrEqual(MAX_SLUG);
    expect(decodePlan(slug, ps)!.devices).toHaveLength(MAX_DEVICES);
  });

  it('refuses a device record that is cut short or out of range', () => {
    const slug = encodePlan([], [p], {}, {}, '', [dev({ name: 'Garage drops' })]);
    expect(decodePlan(slug.slice(0, slug.length - 4), [p])).toBeNull();
    // A speed an SFP28 port can't have.
    const bytes = [0x80 | 1, 0x80, 0x80, 0x80, 6, 3, 0xe8, 0x07, 0, 0, 0]; // DEVICE_BASE + 1, sfp28, 1000 Mbps, no PoE, no draw, no name
    expect(
      decodePlan(
        btoa(String.fromCharCode(...bytes))
          .replace(/=+$/, '')
          .replace(/\+/g, '-')
          .replace(/\//g, '_'),
        [p],
      ),
    ).toBeNull();
  });
});

describe('third-party equipment', () => {
  const sw = (over: Partial<NetGear> = {}): NetGear => ({
    kind: 'switch',
    id: 's1',
    name: 'MikroTik',
    count: 1,
    ports: [{ count: 8, media: 'rj45', speedMbps: 1000, poe: '' }],
    rackUnits: 1,
    ...over,
  });
  const gw = (over: Partial<NetGear> = {}): NetGear => ({
    kind: 'gateway',
    id: 'g1',
    name: 'OPNsense',
    count: 1,
    ports: [{ count: 4, media: 'rj45', speedMbps: 2500, poe: '' }],
    rackUnits: 0,
    ...over,
  });
  const rack = (over: Partial<RackGear> = {}): RackGear => ({
    kind: 'rack',
    id: 'r1',
    name: 'Wall rack',
    count: 1,
    units: 6,
    posts: 2,
    ...over,
  });
  const eap = (over: Partial<ApGear> = {}): ApGear => ({
    kind: 'ap',
    id: 'e1',
    name: 'Omada',
    count: 1,
    speedMbps: 2500,
    poe: 'PoE+',
    watts: 15,
    coverage: { size: 1500, metric: 'coverage_sqft' },
    ...over,
  });
  const ap = (qty = 1) =>
    item('ap', qty, 'WiFi', {
      ports: [port({ count: 1, poe_class: 'PoE+', poe_direction: 'in' })],
      metrics: [metric('power_draw_max_w', 20)],
    });
  const check = (lines: DerivedLine[], id: string) => planChecks(lines).find((c) => c.id === id);

  it('cleans what it is given, and needs ports for a switch or gateway', () => {
    expect(cleanDevice({ ...sw(), ports: [] })).toBeNull();
    expect(
      cleanDevice({ ...sw(), ports: [{ count: 500, media: 'sfp+', speedMbps: 1000, poe: 'PoE' }], budgetW: 60 }),
    ).toMatchObject({ ports: [{ count: 64, media: 'sfp+', speedMbps: 10000, poe: '' }] });
    // A budget means nothing without PoE ports.
    expect(cleanDevice(sw({ budgetW: 60 }))).not.toHaveProperty('budgetW');
    expect(cleanDevice({ ...rack(), posts: 3, units: 0 })).toMatchObject({ posts: 4, units: 1 });
    expect(
      deviceSummary(sw({ ports: [{ count: 8, media: 'rj45', speedMbps: 1000, poe: 'PoE+' }], budgetW: 120 })),
    ).toBe('8 × RJ45 1 GbE PoE+; 120 W PoE budget; 1U rack-mount');
    expect(deviceSummary(gw())).toBe('LAN 4 × RJ45 2.5 GbE; desktop');
    expect(deviceSummary(rack({ depthMm: 450 }))).toBe('6U, 2-post, up to 450 mm deep');
    expect(deviceTitle(sw({ name: '' }))).toBe('8-port switch');
  });

  it('a gateway fills the gateway role, but runs no UniFi Network and isn’t a UniFi device to manage', () => {
    const checks = planChecks([deviceLine(gw()), ap()]);
    expect(checks.find((c) => c.id === 'role-gateway')).toMatchObject({
      verdict: 'ok',
      text: 'OPNsense is the gateway.',
    });
    expect(checks.find((c) => c.id === 'role-network')?.verdict).toBe('warn');
  });

  it('a gateway is described by its LAN ports, so whether it can take the internet connection can’t be told', () => {
    const checks = planChecks([deviceLine(gw()), ap()], {}, {}, undefined, undefined, 1000, 'rj45');
    expect(checks.find((c) => c.id === 'role-gateway-port')).toMatchObject({
      verdict: 'unknown',
      text: expect.stringContaining('only the LAN ports of a third-party gateway are given'),
    });
  });

  it('a gateway loses none of its LAN ports to the internet connection, as a store one with the same ports would', () => {
    const spare = (l: DerivedLine) => check([l, ...deviceLines([dev({ count: 1 })])], 'net-ports')!.net!.spare;
    const theirs = deviceLine(gw());
    const ours: DerivedLine = {
      view: { ...theirs.view, product: product({ type: 'Gateways' }) },
      derived: theirs.derived,
    };
    expect(spare(theirs)).toBe(3);
    expect(spare(ours)).toBe(2);
  });

  it('a switch gives ports and, with a budget, PoE; without one the PoE check can’t tell', () => {
    const poe = { count: 8, media: 'rj45' as const, speedMbps: 1000, poe: 'PoE+' as const };
    expect(check([deviceLine(sw({ ports: [poe], budgetW: 60 })), ap(2)], 'poe-power')).toMatchObject({
      verdict: 'ok',
      text: 'Devices draw up to 40 W of the 60 W supplied.',
    });
    expect(check([deviceLine(sw({ ports: [poe], budgetW: 30 })), ap(2)], 'poe-power')?.verdict).toBe('bad');
    expect(check([deviceLine(sw({ ports: [poe] })), ap(2)], 'poe-power')?.verdict).toBe('unknown');
    expect(check([deviceLine(sw()), ...deviceLines([dev({ count: 8 })])], 'net-ports')?.verdict).toBe('bad'); // one port goes to its uplink
    expect(check([deviceLine(sw()), ...deviceLines([dev({ count: 7 })])], 'net-ports')?.verdict).toBe('ok');
  });

  describe('a switch powered by PoE', () => {
    const copper = (count: number, poe: PortGroup['poe'] = '') => ({
      count,
      media: 'rj45' as const,
      speedMbps: 1000,
      poe,
    });
    const host = (budgetW: number, over: Partial<NetGear> = {}) =>
      deviceLine(sw({ id: 'h1', name: 'Host', ports: [copper(8, 'PoE+')], budgetW, ...over }));
    const small = (over: Partial<NetGear> = {}) =>
      deviceLine(sw({ name: 'Small', ports: [copper(5)], poeIn: 'PoE', rackUnits: 0, ...over }));

    it('is only a switch with a copper port, and draws and passes on no more than its class allows', () => {
      expect(cleanDevice(sw({ poeIn: 'PoE', drawW: 4.04 }))).toMatchObject({ poeIn: 'PoE', drawW: 4 });
      expect(cleanDevice(sw({ poeIn: 'PoE', drawW: 40 }))).toMatchObject({ drawW: 12.95 });
      expect(cleanDevice(sw({ drawW: 4 }))).not.toHaveProperty('drawW');
      expect(cleanDevice(gw({ poeIn: 'PoE' }))).not.toHaveProperty('poeIn');
      expect(
        cleanDevice(sw({ poeIn: 'PoE', ports: [{ count: 4, media: 'sfp', speedMbps: 1000, poe: '' }] })),
      ).not.toHaveProperty('poeIn');
      expect(cleanDevice(sw({ poeIn: 'PoE++', drawW: 6.5, ports: [copper(5, 'PoE')], budgetW: 100 }))).toMatchObject({
        budgetW: 44,
      });
      expect(cleanDevice(sw({ poeIn: 'PoE', drawW: 12.95, ports: [copper(5, 'PoE')], budgetW: 5 }))).not.toHaveProperty(
        'budgetW',
      );
      expect(deviceSummary(sw({ poeIn: 'PoE+', drawW: 8 }))).toContain('powered by PoE+ (8 W)');
      expect(deviceSummary(sw({ poeIn: 'PoE+' }))).toContain('powered by PoE+ (up to 25.5 W)');
    });

    it('needs a PoE port and power upstream, and takes no outlet', () => {
      expect(check([small(), deviceLine(gw())], 'poe-power')).toMatchObject({
        verdict: 'bad',
        text: expect.stringContaining('nothing in the plan supplies PoE'),
      });
      expect(check([small({ drawW: 5 }), host(60)], 'poe-power')).toMatchObject({
        verdict: 'ok',
        text: 'Devices draw up to 5 W of the 60 W supplied.',
      });
      // With no draw given it counts as its class's most.
      expect(check([small(), host(10)], 'poe-power')?.verdict).toBe('bad');
      expect(check([small({ poeIn: 'PoE++' }), host(60)], 'poe-ports')?.verdict).toBe('bad');
      expect(check([small(), host(60)], 'outlets')?.text).toBe('1 AC outlet (Host).');
      expect(check([small({ poeIn: undefined }), host(60)], 'outlets')?.text).toContain('2 AC outlets');
    });

    it('takes its power on a port that no device can use, one that gives no PoE if it has one', () => {
      expect(small().derived!.ports.map((p) => [p.count, p.poe_direction])).toEqual([
        [1, 'in'],
        [4, ''],
      ]);
      const mixed = small({ ports: [copper(4, 'PoE'), copper(1)] }).derived!.ports;
      expect(mixed.map((p) => [p.count, p.poe_direction])).toEqual([
        [1, 'in'],
        [4, 'out'],
      ]);
    });

    it('draws what it passes on as well as its own, unless its class’s most is counted already', () => {
      const cam = deviceLine(dev({ name: 'Camera', poe: 'PoE', watts: 10 }));
      // The host has one port, so the camera goes on the small switch, whose draw is then 5 + 10 W.
      const used = (over: Partial<NetGear>, budgetW: number) => {
        const lines = [
          host(budgetW, { ports: [copper(1, 'PoE+'), copper(4)] }),
          small({ poeIn: 'PoE+', ports: [copper(1), copper(4, 'PoE')], budgetW: 12, ...over }),
          cam,
        ];
        return {
          title: check(lines, 'poe-layout')?.detail?.map((d) => d.title),
          verdict: check(lines, 'poe-power')?.verdict,
        };
      };
      expect(used({ drawW: 5 }, 40)).toEqual({ title: ['Host: 15 of 40 W', 'Small: 10 of 12 W'], verdict: 'ok' });
      expect(used({}, 40).title).toEqual(['Host: 25.5 of 40 W', 'Small: 10 of 12 W']);
      // 14 W is enough for the switch, but not for the camera on it too.
      expect(used({ drawW: 5 }, 14).verdict).toBe('bad');
    });

    it('is drawn once in the topology, as a switch', () => {
      const t = buildTopology([host(60), small(), deviceLine(dev({ name: 'NAS' }))])!;
      expect(t.roots).toHaveLength(1);
      expect(t.roots[0]!.children.filter((c) => c.title === 'Small')).toEqual([
        expect.objectContaining({ kind: 'switch', described: true }),
      ]);
    });
  });

  it('uplinks a switch to a gateway, and draws both in the topology, marked as described', () => {
    const t = buildTopology([deviceLine(gw()), deviceLine(sw()), deviceLine(dev({ name: 'NAS' }))])!;
    expect(t.roots).toHaveLength(1);
    expect(t.roots[0]).toMatchObject({ title: 'OPNsense', kind: 'gateway', described: true });
    expect(t.roots[0]!.children[0]).toMatchObject({
      title: 'MikroTik',
      kind: 'switch',
      described: true,
      children: [{ title: 'NAS' }],
    });
  });

  it('takes rack space, and a rack holds what goes in it by height, posts and depth', () => {
    expect(check([deviceLine(sw({ rackUnits: 2 })), deviceLine(gw())], 'rack')).toMatchObject({
      text: expect.stringContaining('2U of rack space'),
    });
    expect(check([deviceLine(gw())], 'rack')?.text).toContain(
      'Not rack-mount, so it needs a shelf or desk space: OPNsense',
    );
    expect(check([deviceLine(sw({ rackUnits: 2, count: 4 })), deviceLine(rack())], 'rack-fit')).toMatchObject({
      verdict: 'bad',
      text: expect.stringContaining('the equipment needs 8U and the rack has 6U'),
    });
    expect(check([deviceLine(sw({ rackUnits: 2, count: 2 })), deviceLine(rack())], 'rack-fit')?.verdict).toBe(
      'unknown',
    ); // neither depth is given
    expect(
      check([deviceLine(sw({ rackUnits: 2, count: 2, depthMm: 300 })), deviceLine(rack({ depthMm: 450 }))], 'rack-fit')
        ?.verdict,
    ).toBe('ok');
    expect(check([deviceLine(sw({ depthMm: 500 })), deviceLine(rack({ depthMm: 450 }))], 'rack-fit')?.verdict).toBe(
      'bad',
    );
  });

  it('tells a 10-inch rack from a 19-inch one', () => {
    const narrow = rack({ widthIn: 10, depthMm: 300 });
    const small = sw({ widthIn: 10, depthMm: 200 });
    const wide = sw({ id: 's2', name: 'Wide', depthMm: 200 });
    const fit = (...ds: PlanDevice[]) => check(deviceLines(ds), 'rack-fit');
    expect(fit(narrow, small)).toMatchObject({ verdict: 'ok', text: 'Everything fits: 1U of 6U.' });
    expect(fit(narrow, small)?.groups?.at(-1)?.text).toBe(
      'Wall rack: 1 of 6U used, 10-inch, 2-post, up to 300 mm deep',
    );
    expect(fit(narrow, small, wide)).toMatchObject({
      verdict: 'bad',
      text: 'Too wide for the rack, which is 10-inch: Wide.',
    });
    // Each goes in the rack made for it, even when both would fit in the 19-inch one.
    const both = fit(rack({ id: 'r2', name: 'Big', units: 2, depthMm: 300 }), narrow, small, wide);
    expect(both?.verdict).toBe('ok');
    expect(both?.rackFit?.racks.map((r) => [r.name, [...r.holds.keys()]])).toEqual([
      ['Big', ['Wide']],
      ['Wall rack', ['MikroTik']],
    ]);
    // 10-inch equipment can go in a 19-inch rack, but not by its ears.
    expect(fit(rack({ depthMm: 300 }), small)).toMatchObject({
      verdict: 'ok',
      text: expect.stringContaining('Fits, but needs an adapter or a shelf in a 19-inch rack: MikroTik.'),
    });
    // What only the 19-inch rack takes has first call on its room.
    expect(
      fit(rack({ id: 'r2', units: 1, depthMm: 300 }), rack({ widthIn: 10, units: 1, depthMm: 100 }), small, wide)?.text,
    ).toContain('No room left for: MikroTik (1U).');
    expect(deviceSummary(narrow)).toBe('6U, 10-inch, 2-post, up to 300 mm deep');
    expect(deviceSummary(small)).toContain('1U 10-inch rack-mount');
    expect(cleanDevice({ ...rack(), widthIn: 12 })).not.toHaveProperty('widthIn');
    expect(cleanDevice(sw({ rackUnits: 0, widthIn: 10 }))).not.toHaveProperty('widthIn');
  });

  it('is never named as a stock or specs problem', () => {
    const checks = planChecks(deviceLines([sw(), gw(), rack()]));
    expect(checks.find((c) => c.id === 'stock')?.verdict).toBe('info');
    expect(checks.some((c) => c.id === 'specs')).toBe(false);
  });

  it('travels in a share link with devices, and refuses a record out of range', () => {
    const p = product({ variants: [variant({ sku: 'SKU-1', num: 9 })] });
    const all: PlanDevice[] = [
      dev(),
      sw({
        ports: [
          { count: 24, media: 'rj45', speedMbps: 1000, poe: 'PoE+' },
          { count: 4, media: 'sfp28', speedMbps: 25000, poe: '' },
        ],
        budgetW: 400,
        depthMm: 250,
      }),
      gw({ name: 'Café 🙂' }),
      rack({ depthMm: 600, posts: 4, count: 2 }),
      rack({ widthIn: 10, count: 99 }),
      sw({ widthIn: 10 }),
      sw({ widthIn: 10, poeIn: 'PoE+', drawW: 7.5, count: 99 }),
      eap(),
      eap({ poe: '', watts: undefined, outdoor: true, coverage: undefined, count: 99 }),
      eap({ outdoor: true, watts: undefined, coverage: { size: 140, metric: 'coverage_m2' } }),
      sw({ poeIn: 'PoE+++', ports: [{ count: 5, media: 'rj45', speedMbps: 2500, poe: 'PoE' }], budgetW: 50 }),
    ];
    const strip = (ds: PlanDevice[]) => ds.map((d) => ({ ...d, id: undefined }));
    const slug = encodePlan([], [p], {}, {}, '', all);
    expect(strip(decodePlan(slug, [p])!.devices)).toEqual(strip(all));
    expect(decodePlan(slug.slice(0, -3), [p])).toBeNull();
  });

  it('an access point is cleaned as a device is, with its place and coverage', () => {
    expect(cleanDevice(eap())).toEqual(eap());
    const cleaned = (over: object) => cleanDevice({ ...eap(), ...over });
    expect(cleaned({ watts: 40 })).toMatchObject({ watts: 25.5 });
    expect(cleaned({ poe: '' })).not.toHaveProperty('watts');
    expect(cleaned({ speedMbps: 1234 })).toMatchObject({ speedMbps: 1000 });
    expect(cleaned({ outdoor: 'yes' })).not.toHaveProperty('outdoor');
    expect(cleaned({ coverage: { size: 0, metric: 'coverage_sqft' } })).not.toHaveProperty('coverage');
    expect(cleaned({ coverage: { size: 100, metric: 'acres' } })).not.toHaveProperty('coverage');
    expect(deviceSummary(eap())).toBe('RJ45 2.5 GbE, PoE+ (15 W); indoor; covers 1,500 ft²');
    expect(deviceSummary(eap({ poe: '', watts: undefined, outdoor: true, coverage: undefined }))).toBe(
      'RJ45 2.5 GbE; outdoor; coverage not given',
    );
    expect(deviceTitle(eap({ name: '' }))).toBe('Access point');
  });

  it('an access point takes PoE from a switch, and needs a gateway but no Network controller', () => {
    const poeSwitch = deviceLine(
      sw({ ports: [{ count: 8, media: 'rj45', speedMbps: 2500, poe: 'PoE+' }], budgetW: 40 }),
    );
    const lines = (count: number) => [deviceLine(gw()), poeSwitch, deviceLine(eap({ count }))];
    expect(check(lines(2), 'poe-power')).toMatchObject({ verdict: 'ok', text: expect.stringContaining('30 W') });
    expect(check(lines(3), 'poe-power')?.verdict).toBe('bad');
    expect(check(lines(1), 'role-gateway')?.verdict).toBe('ok');
    expect(check([deviceLine(eap())], 'role-gateway')?.verdict).toBe('warn');
    expect(planChecks(lines(1)).some((c) => c.id.startsWith('role-network'))).toBe(false);
  });

  it('an access point keeps what it is said to plug into', () => {
    const plugs = { [deviceKey(eap())]: deviceKey(sw()) };
    expect(prunePlugs(plugs, [], [eap(), sw()])).toEqual(plugs);
    expect(prunePlugs(plugs, [], [eap()])).toEqual({});
  });
});
