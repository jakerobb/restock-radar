import { derived, port, product, variant } from '../test/fixtures';
import type { CatalogRow } from './catalog';
import { NO_FILTERS, type FinderFilters } from './finderFilters';
import { findNvrs } from './nvrFinder';
import { viewLine, type PlanLine } from './plan';
import { planChecks, sectionOf, type DerivedLine, type Trace } from './planChecks';
import { replaceFinders } from './replace';
import { findRoles } from './roleFinder';
import { shadowPair, withoutShadow } from './roles';
import { withoutSlowestCopper } from './shadow';
import { buildTopology, type TopoNode } from './topology';
import type { IspPort } from './ispPort';
import { findWanSwitches } from './wanSwitchFinder';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
type P = Parameters<typeof port>[0];
type D = Parameters<typeof derived>[0];
const metric = (name: string, value: number) => ({ name, value, unit: '', at_least: false, raw: '' });
const item = (slug: string, qty: number, over: Parameters<typeof product>[0], d: D, sku = 'SKU-1'): DerivedLine => {
  const l: PlanLine = { ref: `us/${slug}`, sku, qty, addedCents: null };
  const p = product({ slug, title: slug.toUpperCase(), variants: [variant({ sku })], ...over });
  return { view: viewLine(l, new Map([[l.ref, p]])), derived: derived({ slug, known, ...d }) };
};
const sfp = (count: number): P => ({ count, media: 'sfp+', max_speed_mbps: 10000 });
const copper = (count: number, max_speed_mbps = 1000): P => ({ count, max_speed_mbps });
const poeOut = (count: number): P => ({ count, poe_class: 'PoE', poe_direction: 'out' });
const ports = (...ps: P[]) => ps.map((p) => port(p));
const consoleMetrics = [
  metric('shadow_mode', 1),
  metric('ids_ips_throughput_mbps', 3500),
  metric('app_network', 1),
  metric('managed_devices', 100),
  metric('nvr_cameras_4k', 8),
  metric('nvr_drive_bays', 1),
];
/** A Dream Machine SE: eight PoE ports, one of which joins it to its shadow, a 2.5 GbE port and two SFP+. */
const udm = (qty: number, slug = 'udm-se', sku?: string) =>
  item(
    slug,
    qty,
    { type: 'Gateways' },
    {
      ports: ports(poeOut(8), copper(1, 2500), sfp(2)),
      metrics: [...consoleMetrics, metric('poe_budget_w', 180)],
      power: [{ kind: 'ac', poe_class: '', detail: 'AC' }],
      rack: { mountable: true, units: 1, full_depth: false },
    },
    sku,
  );
const plainGateway = (qty: number) =>
  item(
    'ucg',
    qty,
    { type: 'Gateways' },
    { ports: ports(copper(4)), metrics: [metric('ids_ips_throughput_mbps', 1000)] },
  );
const sw = (slug = 'sw', ...ps: P[]) =>
  item(slug, 1, { type: 'Switches' }, { ports: ports(...(ps.length > 0 ? ps : [copper(24), sfp(4)])) });
const wanSwitch = (slug = 'usw-wan', fast: P = sfp(3), over: Parameters<typeof product>[0] = {}) =>
  item(slug, 1, { type: 'Switches', category: 'switching-wan', ...over }, { ports: ports(copper(1), fast) });
const nas = (qty = 1) => item('nas', qty, { type: 'Storage' }, { ports: ports(copper(1)) });
const cam = (qty: number) =>
  item(
    'cam',
    qty,
    { type: 'Cameras', category: 'physical-security-bullet' },
    {
      ports: [port({ count: 1, poe_class: 'PoE', poe_direction: 'in', max_speed_mbps: 1000 })],
      metrics: [metric('power_draw_max_w', 5), metric('camera_megapixels', 8)],
    },
  );
const check = (lines: DerivedLine[], id: string, isp?: number, ispPort?: IspPort) =>
  planChecks(lines, {}, {}, undefined, undefined, isp, ispPort).find((c) => c.id === id);

describe('shadowPair', () => {
  it('pairs the first two of a model that supports it, on one line or two', () => {
    const two = udm(2);
    expect(shadowPair([sw(), two])).toEqual({ primary: { line: two, n: 0 }, shadow: { line: two, n: 1 } });
    const [a, b] = [udm(1), udm(1, 'udm-se', 'SKU-2')];
    expect(shadowPair([a, b])).toEqual({ primary: { line: a, n: 0 }, shadow: { line: b, n: 0 } });
  });

  it('is null for one, for two models, and for gateways that do not support it', () => {
    expect(shadowPair([udm(1)])).toBeNull();
    expect(shadowPair([udm(1), udm(1, 'udm-pro')])).toBeNull();
    expect(shadowPair([plainGateway(2)])).toBeNull();
    expect(shadowPair([{ ...plainGateway(2), label: 'Other', stands: 'gateway' }])).toBeNull();
  });

  it('leaves out only the shadow', () => {
    expect(withoutShadow([udm(3), sw()]).map((l) => l.view.line.qty)).toEqual([2, 1]);
    expect(withoutShadow([udm(1), udm(1, 'udm-se', 'SKU-2')]).map((l) => l.view.line.sku)).toEqual(['SKU-1']);
  });
});

describe('withoutSlowestCopper', () => {
  it('takes one of the slowest copper ports, one without PoE first, and never a cage', () => {
    const left = (...ps: P[]) =>
      withoutSlowestCopper(ports(...ps)).map((p) => `${p.count}x${p.max_speed_mbps}${p.poe_class}`);
    expect(left(copper(8, 10000), copper(2), sfp(2))).toEqual(['8x10000', '1x1000', '2x10000']);
    expect(left(poeOut(4), copper(1))).toEqual(['4x1000PoE']);
    expect(left(sfp(2))).toEqual(['2x10000']);
  });
});

describe('the checks with a shadow mode pair', () => {
  it('says what it is, and calls it the gateway', () => {
    const lines = [udm(2), wanSwitch(), sw(), nas()];
    expect(check(lines, 'net-shadow')).toMatchObject({ verdict: 'ok' });
    expect(sectionOf(check(lines, 'net-shadow')!)).toBe('Network');
    expect(check(lines, 'role-gateway')!.text).toBe('A shadow mode pair of UDM-SE (3.5 Gbps IDS/IPS) is the gateway.');
  });

  it("doesn't warn of a second Network controller, but does for a third gateway or a pair that can't be", () => {
    expect(check([udm(2), sw()], 'role-network-many')).toBeUndefined();
    expect(check([udm(3), sw()], 'role-network-many')!.text).toMatch(/^2 things/);
    expect(check([udm(1), udm(1, 'udm-pro'), sw()], 'role-network-many')!.text).toMatch(/^2 things/);
  });

  it('gives a switch on the gateway a second uplink, to the shadow, and counts none of its ports as spare', () => {
    const lines = [udm(2), sw(), nas()];
    const trace: Trace = {};
    const net = planChecks(lines, {}, {}, trace).find((c) => c.id === 'net-ports')!;
    expect(net.detail!.find((d) => d.title === 'Uplinks')!.rows).toEqual([
      'SW → UDM-SE (primary) (root): 10 GbE SFP+',
      'SW → UDM-SE (shadow): 10 GbE SFP+',
    ]);
    expect(net.text).toContain('1 device (NAS) and 2 switch uplinks need a port');
    // The switch: 28 ports less two uplinks and the NAS. The primary: 11 less the port that joins the pair, the uplink and the internet connection.
    expect(net.net!.spare).toBe(25 + 8);
    expect(trace.spare!.map((s) => s.unit.n)).toEqual([0, 0]);
  });

  it('puts only the root switch on both gateways when the others are on the root', () => {
    const trace: Trace = {};
    planChecks([udm(2), sw('agg', sfp(8)), sw('b')], {}, {}, trace);
    expect(trace.uplinks!.map((u) => [u.unit.line.view.line.ref, u.parent!.n, !!u.mirror])).toEqual([
      ['us/agg', 0, false],
      ['us/agg', 1, true],
      ['us/b', 0, false],
    ]);
  });

  it("counts only the primary's PoE, less the port that joins the pair", () => {
    // A lone Dream Machine SE powers eight cameras, but one of a pair has seven ports for them.
    expect(check([udm(1), cam(8)], 'poe-ports')!.verdict).toBe('ok');
    expect(check([udm(2), cam(7)], 'poe-ports')).toMatchObject({
      verdict: 'ok',
      text: '7 PoE devices for 7 PoE ports.',
    });
    expect(check([udm(2), cam(8)], 'poe-ports')!.verdict).toBe('bad');
    expect(check([udm(2), cam(7)], 'poe-power')!.text).toContain('of the 180 W supplied');
  });

  it('warns of devices plugged into the primary itself, but not of a WAN switch it manages', () => {
    expect(check([udm(2), nas(2)], 'net-shadow')).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining('2 devices are plugged into the primary itself') as string,
    });
    expect(check([udm(2), cam(1)], 'net-shadow')!.text).toContain('1 device is plugged into the primary itself');
    expect(check([udm(2), wanSwitch()], 'net-shadow')!.verdict).toBe('ok');
  });

  it('counts the pair as one recorder', () => {
    expect(check([udm(1), sw(), cam(8)], 'nvr')!.verdict).toBe('ok');
    expect(check([udm(2), sw(), cam(9)], 'nvr')).toMatchObject({ verdict: 'bad', nvrShortfall: true });
  });

  it('still counts the rack space and outlets of both', () => {
    expect(check([udm(2)], 'rack')!.text).toContain('2U');
    expect(check([udm(2)], 'outlets')!.text).toContain('2 AC outlets');
  });

  it('says when two that support it are different models', () => {
    const lines = [udm(1), udm(1, 'udm-pro'), sw()];
    expect(check(lines, 'net-shadow')).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining('only two of the same model') as string,
    });
    expect(check(lines, 'net-wan')).toBeUndefined();
    expect(check([udm(1), sw()], 'net-shadow')).toBeUndefined();
  });
});

describe('the WAN switch', () => {
  it('is recommended for a pair without one, and only for a pair', () => {
    expect(check([udm(2), sw()], 'net-wan')).toMatchObject({ verdict: 'warn', wanShortfall: true });
    expect(check([udm(1), sw()], 'net-wan')).toBeUndefined();
    expect(check([plainGateway(2), sw()], 'net-wan')).toBeUndefined();
    const filled = check([udm(2), wanSwitch(), sw()], 'net-wan')!;
    expect(filled.verdict).toBe('ok');
    expect(filled.wanShortfall).toBeUndefined();
  });

  it('is compared with the internet speed', () => {
    const lines = [udm(2), wanSwitch(), sw()];
    expect(check(lines, 'net-wan', 10000)!.verdict).toBe('ok');
    expect(check(lines, 'net-wan', 25000)).toMatchObject({
      verdict: 'warn',
      text: 'USW-WAN passes on up to 10 Gbps, slower than your 25 Gbps connection.',
    });
  });

  it('is what takes the internet connection, so it needs the port for it, not the gateways', () => {
    const lines = [udm(2), wanSwitch(), sw()];
    expect(check(lines, 'net-wan', 10000, 'sfp')).toMatchObject({
      verdict: 'ok',
      text: expect.stringContaining('USW-WAN has a 10 GbE SFP+ port for your 10 Gbps SFP connection.') as string,
    });
    // Its copper port is the one it is managed by.
    expect(check(lines, 'net-wan', undefined, 'rj45')?.text).toContain('with an RJ45 module in it');
    const copperOnly = [udm(2), wanSwitch('usw-wan-rj45', copper(3, 10000)), sw()];
    expect(check(copperOnly, 'net-wan', undefined, 'sfp')).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining('has no SFP port for your SFP connection') as string,
    });
    expect(check(copperOnly, 'role-gateway-port', undefined, 'sfp')).toBeUndefined();
    // Without one, the connection goes into the gateways.
    expect(check([udm(2), sw()], 'role-gateway-port', undefined, 'sfp')?.verdict).toBe('ok');
  });

  it('goes into a port of the gateways of its own kind', () => {
    const first = (wan: DerivedLine) =>
      check([udm(2), wan, sw()], 'net-ports')!.detail!.find((d) => d.title === 'UDM-SE (primary)')!.rows[0];
    expect(first(wanSwitch())).toBe('10 GbE SFP+ port: the internet connection');
    expect(first(wanSwitch('usw-wan-rj45', copper(3, 10000)))).toBe('2.5 GbE RJ45 port: the internet connection');
  });

  it('is no switch to plug devices into: it only takes a port to be managed by', () => {
    const net = check([plainGateway(1), wanSwitch(), sw('sw', copper(4))], 'net-ports')!;
    expect(net.text).toContain('1 device (USW-WAN (management)) and 1 switch uplink need a port');
    expect(net.detail!.find((d) => d.title === 'Uplinks')!.rows).toHaveLength(1);
    // Two cage-only devices have nowhere to go but the WAN switch's cages, which they can't have.
    const server = item('server', 2, { type: 'Storage' }, { ports: ports(sfp(1)) });
    expect(check([plainGateway(1), wanSwitch(), server], 'net-ports')!.verdict).toBe('bad');
  });

  it('is warned about in a plan with no pair, with what would make one', () => {
    const of = (...lines: DerivedLine[]) => check([wanSwitch(), sw(), ...lines], 'net-wan')!;
    expect(of(udm(1))).toMatchObject({
      verdict: 'warn',
      text: 'USW-WAN is for splitting an internet connection between a shadow mode pair of gateways, and the plan has no such pair. A second UDM-SE would make one.',
    });
    expect(of(udm(1)).wanShortfall).toBeUndefined();
    expect(of(plainGateway(2)).text).toMatch(/UCG doesn't support shadow mode, so a pair would have to replace it\.$/);
    expect(of()).toMatchObject({ verdict: 'warn', text: expect.stringMatching(/no such pair\.$/) as string });
    expect(of(udm(1), udm(1, 'udm-pro')).text).toMatch(/no such pair\.$/); // the shadow mode check says why
  });

  it('is replaced by another WAN switch, not by a switch', () => {
    expect(replaceFinders(wanSwitch(), [])).toEqual(['wan']);
    expect(replaceFinders(sw(), [])).toEqual(['switch']);
  });
});

describe('findWanSwitches', () => {
  const rowOf = (l: DerivedLine): CatalogRow =>
    ({ product: l.view.product!, derived: l.derived }) as unknown as CatalogRow;
  const find = (plan: DerivedLine[], options: DerivedLine[], isp?: number, ispPort?: IspPort) => {
    const rows = [...options, sw()].map(rowOf);
    return findWanSwitches(plan, rows, new Map(rows.map((r) => [`us/${r.product.slug}`, r.product])), isp, ispPort);
  };

  it('lists only WAN switches, the faster to the gateways first, and what is sold out last', () => {
    const rj45 = wanSwitch('usw-wan-rj45', copper(3, 10000));
    const found = find([udm(2), sw()], [rj45, wanSwitch()]);
    expect(found.map((o) => [o.row.product.slug, o.link])).toEqual([
      ['usw-wan', { mbps: 10000, media: 'sfp+' }],
      ['usw-wan-rj45', { mbps: 2500, media: 'rj45' }],
    ]);
    const gone = wanSwitch('usw-wan', sfp(3), { variants: [variant({ sku: 'SKU-1', status: 'SoldOut' })] });
    expect(find([udm(2), sw()], [gone, rj45]).map((o) => o.inStock)).toEqual([true, false]);
  });

  it('puts those with a port for the internet connection first', () => {
    const rj45 = wanSwitch('usw-wan-rj45', copper(3, 10000));
    const order = (port: IspPort) =>
      find([udm(2), sw()], [rj45, wanSwitch()], undefined, port).map((o) => [o.row.product.slug, o.port?.fit]);
    expect(order('sfp')).toEqual([
      ['usw-wan', 'ok'],
      ['usw-wan-rj45', 'none'],
    ]);
    expect(order('rj45')).toEqual([
      ['usw-wan', 'module'],
      ['usw-wan-rj45', 'ok'],
    ]);
  });

  it('says when it is slower than the connection, or has no port to be managed by', () => {
    expect(find([udm(2), sw()], [wanSwitch()], 25000)[0]).toMatchObject({ slow: true, noPort: false });
    expect(find([plainGateway(1), nas(3)], [wanSwitch()])[0]).toMatchObject({ slow: false, noPort: true });
  });
});

describe('finding gateways as shadow mode pairs', () => {
  const rowOf = (l: DerivedLine): CatalogRow =>
    ({
      product: l.view.product!,
      derived: l.derived,
      price: { cents: l.view.unitCents, stock: l.view.state },
    }) as unknown as CatalogRow;
  const gone = { variants: [variant({ sku: 'SKU-1', status: 'SoldOut' })] };
  const soldOut = (qty: number): DerivedLine => {
    const l = udm(qty);
    const p = { ...l.view.product!, ...gone };
    return { ...l, view: viewLine(l.view.line, new Map([[l.view.line.ref, p]])) };
  };
  const gatewayOnly = item(
    'uxg',
    1,
    { type: 'Accessories' },
    { ports: ports(copper(2), sfp(2)), metrics: [metric('shadow_mode', 1), metric('ids_ips_throughput_mbps', 12500)] },
  );
  const key = item(
    'cloud-key',
    1,
    { type: 'Accessories' },
    { metrics: [metric('app_network', 1), metric('managed_devices', 50)] },
  );
  const recorder = item('unvr', 1, { category: 'physical-security-nvr' }, { metrics: [metric('nvr_cameras_4k', 18)] });
  const rows = [udm(1), udm(1, 'udm-pro'), plainGateway(1), gatewayOnly, key, recorder].map(rowOf);
  const map = new Map(rows.map((r) => [`us/${r.product.slug}`, r.product]));
  const roles = (plan: DerivedLine[], over: Partial<FinderFilters>, isp?: number) =>
    findRoles(plan, rows, map, {}, { ...NO_FILTERS, ...over }, isp).all.map((o) =>
      o.rows.map((r, i) => `${o.qtys[i]} ${r.product.slug}`).join(' + '),
    );
  const unit = rows[0]!.price.cents!;

  it('offers two of each gateway that supports it, one of a controller beside them, at the price of all', () => {
    expect(roles([sw()], { pairs: true }).sort()).toEqual(['2 udm-pro', '2 udm-se', '2 uxg + 1 cloud-key']);
    expect(roles([sw()], {})).toContain('1 udm-se');
    const found = findRoles([sw()], rows, map, {}, { ...NO_FILTERS, pairs: true });
    expect(found.all.map((o) => o.cents)).toEqual([2 * unit, 2 * unit, 3 * unit]);
  });

  it('replaces a pair that is sold out or too slow with another', () => {
    expect(roles([sw(), soldOut(2)], { pairs: true })).toEqual(['2 udm-pro', '2 uxg + 1 cloud-key']);
    expect(roles([sw(), udm(2)], { pairs: true }, 10000)).toEqual(['2 uxg + 1 cloud-key']);
  });

  it('changes nothing when only a controller is missing', () => {
    expect(roles([sw(), plainGateway(1)], { pairs: true })).toEqual(roles([sw(), plainGateway(1)], {}));
  });

  it('has the NVR finder put a pair in the place of a pair, and no gateway beside one', () => {
    const nvrs = (plan: DerivedLine[], hadPair?: boolean) =>
      findNvrs(plan, rows, map, NO_FILTERS, hadPair).all.map((o) => `${o.qty} ${o.row.product.slug}`);
    expect(nvrs([sw(), cam(4), soldOut(2)]).sort()).toEqual(['1 unvr', '2 udm-pro']);
    expect(nvrs([sw(), cam(4)], true).sort()).toEqual(['1 unvr', '2 udm-pro', '2 udm-se']); // the pair is what is being replaced
    expect(nvrs([sw(), cam(10), udm(2)])).toEqual(['1 unvr']);
    expect(nvrs([sw(), cam(4)]).sort()).toEqual(['1 udm-pro', '1 udm-se', '1 unvr']);
  });
});

describe('the topology of a shadow mode pair', () => {
  const show = (n: TopoNode): string =>
    `${n.title}${n.shadow ? `+${n.shadow.title}` : ''}${n.problem ? '!' : ''}${n.children.length > 0 ? `[${n.children.map(show).join(', ')}]` : ''}`;
  const draw = (...lines: DerivedLine[]) => buildTopology(lines)?.roots.map(show);

  it('draws the two side by side, under the WAN switch, with the switches under both', () => {
    expect(draw(udm(2), sw(), nas())).toEqual(['UDM-SE+UDM-SE[SW[NAS]]']);
    expect(draw(udm(2), wanSwitch(), sw(), nas())).toEqual(['USW-WAN[UDM-SE+UDM-SE[SW[NAS]]]']);
    expect(draw(udm(2))).toEqual(['UDM-SE+UDM-SE']);
  });

  it('puts one gateway under a WAN switch too, and a WAN switch beside a plan with none', () => {
    expect(draw(plainGateway(1), wanSwitch(), sw())).toEqual(['USW-WAN[UCG[SW]]']);
    expect(draw(wanSwitch(), sw(), nas())).toEqual(['USW-WAN', 'SW[NAS]']);
  });

  it('gives each its own rack space and outlet, and the switch both its uplinks', () => {
    const [pair] = buildTopology([udm(2), sw()])!.roots;
    expect(pair).toMatchObject({ rack: 1, outlets: 1, shadow: { rack: 1, outlets: 1 } });
    expect(pair!.checks).toContain('net-shadow');
    expect(pair!.children[0]!.uplink).toMatchObject({ label: '10GbE SFP+', mirror: '10GbE SFP+' });
  });

  it('still draws a third gateway, and two of different models, apart', () => {
    expect(draw(udm(3))).toEqual(['UDM-SE+UDM-SE', 'UDM-SE #3']);
    expect(draw(udm(1), udm(1, 'udm-pro'))).toEqual(['UDM-SE', 'UDM-PRO']);
  });
});
