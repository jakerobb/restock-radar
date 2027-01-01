import { derived, port, product, variant } from '../test/fixtures';
import { findModules } from './moduleFinder';
import { withoutModule, type ModuleLink } from './modules';
import type { IspPort } from './ispPort';
import { viewLine, type PlanLine } from './plan';
import { overall, planChecks, sectionOf, type DerivedLine } from './planChecks';
import { buildTopology, type TopoNode } from './topology';

const SLOW = 'rj45-to-sfp-module';
const FAST = 'uacc-cm-rj45-mg';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
type P = Parameters<typeof port>[0];
const item = (slug: string, qty: number, type: string, ports: P[], metrics: string[] = []): DerivedLine => {
  const l: PlanLine = { ref: `us/${slug}`, sku: 'SKU-1', qty, addedCents: null };
  return {
    view: viewLine(
      l,
      new Map([[l.ref, product({ slug, title: slug, type, category: slug === 'wan' ? 'switching-wan' : '' })]]),
    ),
    derived: derived({
      slug,
      known,
      ports: ports.map((p) => port(p)),
      metrics: metrics.map((name) => ({ name, value: 1, unit: '', at_least: false, raw: '' })),
    }),
  };
};
const copper = (count: number, max_speed_mbps = 1000): P => ({ count, max_speed_mbps });
const cages = (count: number, media = 'sfp+', max_speed_mbps = 10000): P => ({ count, media, max_speed_mbps });
const nas = (qty: number, mbps = 1000) => item(`nas-${mbps}`, qty, 'Storage', [copper(1, mbps)]);
const agg = (...ports: P[]) => item('agg', 1, 'Switches', ports);
const gateway = (qty: number, ports: P[], metrics?: string[]) => item('gw', qty, 'Gateways', ports, metrics);
/** A module in the plan. Nothing in its specs can be read, as on the store. */
const module = (slug: string, qty: number): DerivedLine => ({
  ...item(slug, qty, 'Accessories', []),
  derived: derived({ slug, known: { ports: false, poe: false, radios: false, rack: false, dims: false }, ports: [] }),
  gap: 'unusable',
});
const all = (lines: DerivedLine[], mbps?: number, isp?: IspPort) =>
  planChecks(lines, {}, {}, undefined, undefined, mbps, isp);
const check = (...args: Parameters<typeof all>) => all(...args).find((c) => c.id === 'net-modules');
const links = (...args: Parameters<typeof all>) => check(...args)?.detail?.[0]?.rows;

describe('the RJ45 module check', () => {
  it('says nothing when every cable fits its ports', () => {
    expect(check([nas(2), agg(copper(8), cages(2))])).toBeUndefined();
    expect(check([module(SLOW, 2), nas(2), agg(copper(8))])).toBeUndefined();
  });

  it('warns about copper devices in cages, and is satisfied by a module for each', () => {
    const lines = [nas(2), agg(cages(8))];
    expect(check(lines)).toMatchObject({
      verdict: 'warn',
      text: '2 copper links go into an SFP-style port, which takes an RJ45 module; the plan has none.',
      modulesShort: [
        { speed: 1000, cage: 'SFP+' },
        { speed: 1000, cage: 'SFP+' },
      ],
    });
    expect(sectionOf(check(lines)!)).toBe('Network');
    expect(links(lines)).toEqual(['2 × nas-1000 → agg: 1 GbE, in an SFP+ port']);
    expect(check([...lines, module(SLOW, 1)])).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining('the plan has one for only 1 of them'),
    });
    const done = check([...lines, module(SLOW, 2)]);
    expect(done).toMatchObject({ verdict: 'ok', text: expect.stringContaining('the plan has one for each') });
    expect(done).not.toHaveProperty('modulesShort');
  });

  it('counts a switch’s uplink, whichever end the cage is on', () => {
    const small = item('small', 1, 'Switches', [copper(5)]);
    expect(links([small, gateway(1, [copper(1), cages(1)])])).toEqual(['small → gw: 1 GbE, in an SFP+ port']);
    expect(links([agg(cages(4)), gateway(1, [copper(4)])])).toEqual(['agg → gw: 1 GbE, in an SFP+ port']);
  });

  it('does not take a module that is too slow, too fast or made for another port', () => {
    const tenGig = [nas(1, 10000), agg(cages(8))];
    expect(check([...tenGig, module(SLOW, 1)])).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining('the plan has none that suits'),
    });
    expect(check([...tenGig, module(FAST, 1)])?.verdict).toBe('ok');
    expect(check([nas(1, 100), agg(cages(8)), module(FAST, 1)])?.verdict).toBe('warn');
    const oldCage = [nas(1), agg(cages(8, 'sfp', 1000))];
    expect(check([...oldCage, module(FAST, 1)])?.verdict).toBe('warn');
    expect(check([...oldCage, module(SLOW, 1)])?.verdict).toBe('ok');
  });

  it('does not make the plan unsure for want of the module’s own specs', () => {
    const checks = all([nas(1), agg(cages(8)), module(SLOW, 1)]);
    expect(checks.find((c) => c.id === 'specs')).toBeUndefined();
    expect(overall(checks)?.word).not.toBe('Unsure');
  });

  it('is marked on the boxes in the topology that it is about', () => {
    const marked: string[] = [];
    const walk = (n: TopoNode) => {
      if (n.checks.includes('net-modules')) {
        marked.push(n.title);
      }
      n.children.forEach(walk);
    };
    buildTopology([nas(1), agg(cages(8)), gateway(1, [copper(2)])], {}, {}, {})!.roots.forEach(walk);
    expect(marked.sort()).toEqual(['agg', 'nas-1000']);
  });
});

describe('the module for the internet connection', () => {
  const caged = [copper(1), cages(2)];

  it('is counted when a copper connection goes in a cage, and only when the plan says it is copper', () => {
    const lines = [gateway(1, caged)];
    expect(links(lines, 2000, 'rj45')).toEqual(['the internet connection → gw: 2 GbE, in an SFP+ port']);
    expect(check([...lines, module(SLOW, 1)], 2000, 'rj45')?.verdict).toBe('warn');
    expect(check([...lines, module(FAST, 1)], 2000, 'rj45')?.verdict).toBe('ok');
    expect(check(lines, 500, 'rj45')).toBeUndefined();
    expect(check(lines, 2000, 'sfp')).toBeUndefined();
    expect(check(lines, 2000)).toBeUndefined();
  });

  it('is one for each gateway of a shadow mode pair, or one at the WAN switch', () => {
    const pair = gateway(2, [copper(2), cages(2)], ['shadow_mode']);
    expect(links([pair], 2000, 'rj45')).toEqual([
      'the internet connection → gw (primary): 2 GbE, in an SFP+ port',
      'the internet connection → gw (shadow): 2 GbE, in an SFP+ port',
    ]);
    const wan = item('wan', 1, 'Switches', [copper(1), cages(3)]);
    expect(links([pair, wan], 2000, 'rj45')).toContain('the internet connection → wan: 2 GbE, in an SFP+ port');
    expect(links([pair, wan], 2000, 'rj45')?.filter((r) => String(r).startsWith('the internet'))).toHaveLength(1);
  });

  it('is not needed when another gateway takes the connection as it is', () => {
    const other = item('other', 1, 'Gateways', [copper(2, 2500)]);
    expect(check([gateway(1, caged), other], 2000, 'rj45')).toBeUndefined();
  });
});

describe('withoutModule', () => {
  const link = (speed: number, cage = 'SFP+'): ModuleLink => ({ what: `${speed} ${cage}`, speed, cage });

  it('gives a module first to the link that can use no other', () => {
    const have = new Map([
      [SLOW, 1],
      [FAST, 1],
    ]);
    // Either would do for the gigabit link in an SFP+ port, so it must not take the one that the other needs.
    expect(withoutModule([link(1000), link(10000)], have)).toEqual([]);
    expect(withoutModule([link(1000), link(1000, 'SFP')], have)).toEqual([]);
    expect(withoutModule([link(1000), link(1000, 'SFP'), link(10000)], have)).toEqual([link(1000)]);
  });

  it('takes any module for a link of unknown speed', () => {
    expect(withoutModule([link(Infinity)], new Map([[FAST, 1]]))).toEqual([]);
  });
});

describe('findModules', () => {
  const sold = (slug: string, price_cents: number, status = 'Available') =>
    product({ slug, title: slug, variants: [variant({ price_cents, status })] });
  const gig = { what: 'a', speed: 1000, cage: 'SFP+' };
  const ten = { what: 'b', speed: 10000, cage: 'SFP+' };
  const found = (...args: Parameters<typeof findModules>) =>
    findModules(...args).map((o) => [o.adds.map((a) => `${a.qty} ${a.product.slug}`).join(' + '), o.cents, o.inStock]);

  it('suggests the cheapest for each link, and the faster for all as another way', () => {
    expect(found([gig, gig, ten], [sold(SLOW, 1950), sold(FAST, 6500), product()])).toEqual([
      [`2 ${SLOW} + 1 ${FAST}`, 10400, true],
      [`3 ${FAST}`, 19500, true],
    ]);
    expect(found([ten], [sold(SLOW, 1950), sold(FAST, 6500)])).toEqual([[`1 ${FAST}`, 6500, true]]);
  });

  it('puts one in stock before a cheaper one that is not', () => {
    expect(found([gig], [sold(SLOW, 1950, 'SoldOut'), sold(FAST, 6500)])).toEqual([
      [`1 ${FAST}`, 6500, true],
      [`1 ${SLOW}`, 1950, false],
    ]);
  });

  it('finds none when a link has no module in the region', () => {
    expect(found([gig, ten], [sold(SLOW, 1950)])).toEqual([]);
  });
});
