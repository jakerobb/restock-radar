import type { Derived, Port, Product } from '../api/types';
import { buildCatalog } from './catalog';
import { convertPlan } from './convertPlan';
import { deviceLine, type PlanDevice } from './devices';
import { lineKey, viewLine, type PlanLine } from './plan';
import { planChecks, type DerivedLine, type Trace } from './planChecks';
import { rankHosts } from './netPorts';
import { hostsOf, movePlugs, planWith } from './plugs';
import { findSwitches } from './switchFinder';
import { derived, port, product, variant } from '../test/fixtures';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
const metric = (name: string, value: number) => ({ name, value, unit: 'W', at_least: false, raw: '' });
const out = (count: number, poe_class = 'PoE+'): Port => port({ count, poe_class, poe_direction: 'out' });

const item = (slug: string, qty: number, type: string, d: Parameters<typeof derived>[0]): DerivedLine => {
  const l: PlanLine = { ref: `us/${slug}`, sku: slug, qty, addedCents: null };
  return {
    view: viewLine(l, new Map([[l.ref, product({ slug, title: slug, type, variants: [variant({ sku: slug })] })]])),
    derived: derived({ slug, known, ...d }),
  };
};
const key = (l: DerivedLine) => lineKey(l.view.line);
const on = (l: DerivedLine, host: DerivedLine): DerivedLine => ({ ...l, plugsInto: key(host) });

const sw = (slug: string, ports: Port[], budget = 0, qty = 1) =>
  item(slug, qty, 'Switches', { ports, metrics: budget > 0 ? [metric('poe_budget_w', budget)] : [] });
const cam = (qty: number, slug = 'cam') =>
  item(slug, qty, 'Cameras', {
    ports: [port({ poe_class: 'PoE+', poe_direction: 'in' })],
    metrics: [metric('power_draw_max_w', 10)],
  });
const tv = (qty: number, slug = 'tv') => item(slug, qty, 'Storage', { ports: [port()] });
const injector = (qty: number) =>
  item('injector', qty, 'Accessories', {
    ports: [port({ source: 'injector' }), port({ poe_class: 'PoE+', poe_direction: 'out', source: 'injector' })],
    metrics: [metric('poe_budget_w', 30)],
  });

/** The checks by id, and what each line's devices are on. */
function run(lines: DerivedLine[]) {
  const trace: Trace = {};
  const checks = Object.fromEntries(planChecks(lines, {}, {}, trace).map((c) => [c.id, c]));
  const at = (l: DerivedLine) =>
    [...(trace.poeHosts ?? []), ...(trace.portHosts ?? [])]
      .filter((h) => key(h.line) === key(l))
      .map((h) => h.host.line.view.line.sku);
  return { checks, at };
}

describe('devices with a chosen switch', () => {
  // Left to themselves, devices go on the root: the switch with the cages.
  const main = sw('main', [out(8), port({ count: 2, media: 'sfp+', max_speed_mbps: 10000 })], 100);
  const garage = sw('garage', [out(4)], 25);

  it('go on it rather than where the checks would put them, PoE or not', () => {
    expect(run([main, garage, cam(2), tv(1)]).at(cam(2))).toEqual(['main', 'main']);
    const r = run([main, garage, on(cam(2), garage), on(tv(1), garage)]);
    expect(r.at(cam(2))).toEqual(['garage', 'garage']);
    expect(r.at(tv(1))).toEqual(['garage']);
    expect(r.checks['poe-power']!.verdict).toBe('ok');
    expect(r.checks['net-ports']!.verdict).toBe('ok');
  });

  it('stay without power when it has none left, naming it, however much another has', () => {
    const r = run([main, garage, on(cam(3), garage)]); // 30 W of the garage's 25
    expect(r.at(cam(3))).toEqual(['garage', 'garage']);
    expect(r.checks['poe-power']).toMatchObject({
      verdict: 'bad',
      shortfall: true,
      text: 'garage has no PoE port of a high enough class, or not enough power, left for 1 × cam, set to plug into it.',
    });
  });

  it('stay without a port when it has none left, naming it, however many another has', () => {
    const r = run([main, garage, on(tv(4), garage)]); // one of its four ports is its uplink
    expect(r.at(tv(4))).toEqual(['garage', 'garage', 'garage']);
    expect(r.checks['net-ports']).toMatchObject({
      verdict: 'bad',
      shortfall: true,
      text: expect.stringContaining('garage has no port left for 1 × tv, set to plug into it.'),
    });
  });

  it('get their ports and power before automatic ones, whatever the order of the plan', () => {
    const only = sw('only', [out(4)], 20);
    const other = sw('other', [out(8)], 100);
    const auto = cam(8, 'auto');
    const r = run([auto, only, other, on(cam(2), only)]);
    expect(r.at(cam(2))).toEqual(['only', 'only']);
    expect(r.at(auto)).not.toContain('only');
  });

  it('that need no PoE get a port before automatic PoE devices take the last one', () => {
    const small = sw('small', [out(4)], 100);
    const auto = cam(3, 'auto');
    expect(run([small, auto]).at(auto)).toHaveLength(3);
    const r = run([main, small, auto, on(tv(3), small)]); // its fourth port is its uplink
    expect(r.at(tv(3))).toEqual(['small', 'small', 'small']);
    expect(r.at(auto)).not.toContain('small');
  });

  it('leave an automatic PoE device without rather than go without themselves', () => {
    const only = sw('only', [out(4)], 100); // one port is its uplink
    expect(run([only, cam(2, 'auto')]).at(cam(2, 'auto'))).toHaveLength(2);
    const r = run([only, cam(2, 'auto'), on(tv(3), only)]);
    expect(r.at(tv(3))).toHaveLength(3);
    expect(r.at(cam(2, 'auto'))).toEqual([]);
    // Two of them leave room for one.
    expect(run([only, cam(2, 'auto'), on(tv(2), only)]).at(cam(2, 'auto'))).toHaveLength(1);
  });

  it('get a port before automatic devices that need no PoE, faster ones too', () => {
    const only = sw('only', [port({ count: 3, max_speed_mbps: 10000 })]);
    const nas = item('nas', 2, 'Storage', { ports: [port({ max_speed_mbps: 10000 })] });
    const r = run([nas, only, on(tv(2), only)]);
    expect(r.at(tv(2))).toHaveLength(2);
    expect(r.at(nas)).toEqual([]);
  });

  it('go on any of them when the row chosen is several of a switch', () => {
    const pair = sw('pair', [out(4)], 25, 2);
    const r = run([main, pair, on(cam(4), pair)]); // two on each, by their budgets
    expect(r.at(cam(4))).toEqual(['pair', 'pair', 'pair', 'pair']);
    expect(r.checks['poe-power']!.verdict).toBe('ok');
  });

  it('can go on a gateway, which is otherwise the last resort', () => {
    const gw = item('gw', 1, 'Gateways', { ports: [port({ count: 4 })] });
    expect(run([gw, main, tv(1)]).at(tv(1))).toEqual(['main']);
    expect(run([gw, main, on(tv(1), gw)]).at(tv(1))).toEqual(['gw']);
  });

  it('can be powered by an injector, which is then plugged into the chosen switch', () => {
    const plain = sw('plain', [port({ count: 3 })]);
    expect(run([main, plain, on(cam(1), plain)]).checks['poe-power']!.verdict).toBe('bad');
    const r = run([main, plain, on(cam(1), plain), injector(1)]);
    expect(r.at(cam(1))).toEqual(['injector']);
    expect(r.at(injector(1))).toEqual(['plain']);
    expect(r.checks['poe-power']!.verdict).toBe('ok');
    // With the switch's ports all taken, the injector has nowhere to go.
    const full = run([main, plain, on(tv(2), plain), on(cam(1), plain), injector(1)]);
    expect(full.checks['net-ports']!.verdict).toBe('bad');
    expect(full.checks['net-ports']!.text).toContain('plain has no port left for');
  });

  it("can't be told when the chosen switch's ports aren't known", () => {
    const blank = item('blank', 1, 'Switches', { known: { ...known, ports: false } });
    const r = run([main, blank, on(cam(1), blank), on(tv(1), blank)]);
    expect(r.at(cam(1))).toEqual([]);
    expect(r.checks['poe-power']).toMatchObject({ verdict: 'unknown' });
    expect(r.checks['net-ports']).toMatchObject({ verdict: 'unknown' });
    expect(r.checks['net-ports']!.text).toContain("The ports of blank aren't known");
  });

  it('are automatic when what was chosen is no switch or gateway of the plan', () => {
    const lines = [main, garage, cam(2), tv(1)];
    const loose = lines.map((l) => (l === main || l === garage ? l : { ...l, plugsInto: 'us/gone:gone' }));
    expect(planChecks(loose)).toEqual(planChecks(lines));
    // A switch's own uplink isn't chosen, which could make a loop; nor is what powers it.
    const desk = deviceLine({
      kind: 'switch',
      id: 'desk',
      name: 'Desk',
      ports: [{ count: 5, media: 'rj45', speedMbps: 1000, poe: '' }],
      poeIn: 'PoE',
      drawW: 4,
      rackUnits: 0,
      count: 1,
    });
    expect(run([main, garage, on(desk, garage)]).checks).toEqual(run([main, garage, desk]).checks);
    expect(planChecks([on(main, garage), garage, tv(1)])).toEqual(planChecks([main, garage, tv(1)]));
  });
});

describe('hostsOf', () => {
  it('is the switches and gateways, third-party ones too', () => {
    const gear: PlanDevice = {
      kind: 'switch',
      id: 'g',
      name: 'Garage',
      ports: [{ count: 8, media: 'rj45', speedMbps: 1000, poe: '' }],
      rackUnits: 0,
      count: 1,
    };
    const lines = [sw('main', [out(8)]), cam(1), injector(1), deviceLine(gear)];
    expect(hostsOf(lines).map(key)).toEqual(['us/main:main', '/device-g:device']);
  });
});

describe('rankHosts', () => {
  it('lists switches as the checks wire them, by cages and then ports, third-party ones among them, and gateways last', () => {
    const cages = (count: number) => port({ count, media: 'sfp+', max_speed_mbps: 10000 });
    const gw = item('gw', 1, 'Gateways', { ports: [port({ count: 4 }), cages(8)] });
    const blank = item('blank', 1, 'Switches', { known: { ...known, ports: false } });
    const theirs = deviceLine({
      kind: 'switch',
      id: 'crs',
      name: 'CRS',
      ports: [{ count: 4, media: 'sfp+', speedMbps: 10000, poe: '' }],
      rackUnits: 0,
      count: 1,
    });
    const plan = [gw, blank, sw('small', [out(8)]), sw('big', [out(24)]), sw('two', [out(8), cages(2)], 0, 2), theirs];
    const names = (lines: DerivedLine[]) => rankHosts(hostsOf(lines)).map((l) => l.view.line.sku);
    expect(names(plan)).toEqual(['device', 'two', 'big', 'small', 'blank', 'gw']);
    // The first is the one the checks make the root.
    const trace: Trace = {};
    planChecks(plan, {}, {}, trace);
    expect(trace.uplinks!.find((l) => l.parent?.line === gw)!.unit.line).toBe(theirs);
  });
});

describe('replacing the chosen switch', () => {
  it('hands its devices to the replacement, in a finder as in the plan', () => {
    const old = sw('old', [out(4)], 30);
    const added = [tv(1, 'mount'), sw('new', [out(4)], 60)];
    expect(planWith([on(cam(1), old)], added).map((l) => l.plugsInto)).toEqual(['us/new:new', undefined, undefined]);
    // A choice of a switch that stays is left alone.
    expect(planWith([old, on(cam(1), old)], added)[1]!.plugsInto).toBe('us/old:old');

    const plugs = { cam: 'old', tv: 'main', old: 'x' };
    expect(movePlugs(plugs, ['old'], { host: 'new' })).toEqual({ cam: 'new', tv: 'main' });
    expect(movePlugs(plugs, ['old'], {})).toEqual({ tv: 'main' });
    expect(movePlugs(plugs, ['cam'], { row: 'cam2' })).toEqual({ cam2: 'old', tv: 'main', old: 'x' });
    expect(movePlugs(plugs, ['cam'], { row: 'tv' })).toEqual({ tv: 'main', old: 'x' }); // the row it joins keeps its own
  });

  it('leaves only switches that take the devices chosen for the old one', () => {
    const specs: { slug: string; type: string; cents: number; d: Partial<Derived> }[] = [
      { slug: 'small', type: 'Switches', cents: 5000, d: { ports: [out(4)], metrics: [metric('poe_budget_w', 15)] } },
      { slug: 'big', type: 'Switches', cents: 9000, d: { ports: [out(8)], metrics: [metric('poe_budget_w', 90)] } },
    ];
    const products: Product[] = specs.map((s, i) =>
      product({
        id: s.slug,
        slug: s.slug,
        title: s.slug,
        type: s.type,
        variants: [variant({ id: s.slug, num: i + 1, sku: s.slug, price_cents: s.cents })],
      }),
    );
    const rows = buildCatalog(
      products,
      specs.map((s) => derived({ slug: s.slug, known, power: [{ kind: 'ac', poe_class: '', detail: 'AC' }], ...s.d })),
    );
    const map = new Map(products.map((p) => [`us/${p.slug}`, p]));
    const main = sw('main', [out(8), port({ count: 2, media: 'sfp+', max_speed_mbps: 10000 })], 100);
    const old = sw('old', [out(4)], 30);
    const first = (plan: DerivedLine[]) => findSwitches(plan, rows, map).all[0];
    // The old switch is out of the plan, as when it is being replaced. Main could power both cameras, but they aren't on it.
    expect(first([main, cam(2)])).toMatchObject({ qty: 1, row: { product: { slug: 'small' } } });
    expect(first([main, on(cam(2), old)])).toMatchObject({ qty: 1, row: { product: { slug: 'big' } } });
  });
});

describe('converting a plan', () => {
  it('keeps the choices where both the row and the switch are sold there', () => {
    const both = ['ap', 'sw'].flatMap((slug) =>
      ['us', 'eu'].map((region) =>
        product({ region, id: slug, slug, title: slug, variants: [variant({ sku: slug })] }),
      ),
    );
    const usOnly = product({ region: 'us', id: 'x', slug: 'x', title: 'x', variants: [variant({ sku: 'x' })] });
    const lines = ['ap', 'sw', 'x'].map((s) => ({ ref: `us/${s}`, sku: s, qty: 1, addedCents: null }));
    const plugs = { 'us/ap:ap': 'us/sw:sw', '/device-n:device': 'us/sw:sw', '/device-m:device': 'us/x:x' };
    expect(convertPlan(lines, {}, [...both, usOnly], 'eu', plugs).plugs).toEqual({
      'eu/ap:ap': 'eu/sw:sw',
      '/device-n:device': 'eu/sw:sw',
    });
  });
});
