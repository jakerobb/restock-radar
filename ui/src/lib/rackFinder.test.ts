import type { Derived, Product, Variant } from '../api/types';
import { buildCatalog } from './catalog';
import { viewLine, type PlanLine } from './plan';
import type { DerivedLine } from './planChecks';
import { findRacks, rackCandidates, rackFacts, rackHolds, rackNeeds } from './rackFinder';
import { replaceFinders } from './replace';
import { derived, product, variant } from '../test/fixtures';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
const metric = (name: string, value: number) => ({ name, value, unit: '', at_least: false, raw: '' });
const metrics = (m: Record<string, number>) => Object.entries(m).map(([n, v]) => metric(n, v));
const dims = (depth: number) => ({
  min_mm: 44,
  mid_mm: 100,
  max_mm: 442,
  width_mm: 442,
  depth_mm: depth,
  height_mm: 44,
});

interface Spec {
  slug: string;
  cents: number;
  status?: Variant['status'];
  variants?: Partial<Variant>[];
  d: Partial<Derived> | null;
}

function catalog(specs: Spec[]) {
  const products: Product[] = specs.map((s, i) =>
    product({
      id: s.slug,
      slug: s.slug,
      title: s.slug,
      variants: (s.variants ?? [{}]).map((v, j) =>
        variant({
          id: `${s.slug}-${j}`,
          num: i * 10 + j,
          sku: s.slug.toUpperCase(),
          price_cents: s.cents,
          status: s.status ?? 'Available',
          ...v,
        }),
      ),
    }),
  );
  const ds = specs.flatMap((s) => (s.d ? [derived({ slug: s.slug, known, ...s.d })] : []));
  const map = new Map(products.map((p) => [`${p.region}/${p.slug}`, p]));
  return { rows: buildCatalog(products, ds), map, ds };
}

function plan(c: ReturnType<typeof catalog>, ...items: [string, number][]): DerivedLine[] {
  return items.map(([slug, qty]) => {
    const l: PlanLine = { ref: `us/${slug}`, sku: slug.toUpperCase(), qty, addedCents: null };
    return { view: viewLine(l, c.map), derived: c.ds.find((d) => d.slug === slug) ?? null };
  });
}

const device = (u: number, depth: number, extra: Record<string, number> = {}): Partial<Derived> => ({
  rack: { mountable: true, units: u, full_depth: false },
  dims: dims(depth),
  metrics: metrics(extra),
});
const cabinet = (u: number, depth: number): Partial<Derived> => ({
  metrics: metrics({ rack_posts: 4, rack_capacity_u: u, rack_mount_depth_max_mm: depth }),
});

const c = catalog([
  { slug: 'small', cents: 20000, d: cabinet(6, 305) },
  { slug: 'shallow-12', cents: 30000, d: cabinet(12, 305) },
  { slug: 'deep-12', cents: 40000, d: cabinet(12, 508) },
  { slug: 'deep-12-out', cents: 35000, status: 'SoldOut', d: cabinet(12, 508) },
  { slug: 'big', cents: 90000, d: cabinet(42, 682) },
  {
    slug: 'uacc-rack-vmb',
    cents: 9000,
    d: { metrics: metrics({ rack_open_frame: 1 }) },
    variants: [
      { sku: 'UACC-RACK-VMB-3U', price_cents: 9000 },
      { sku: 'UACC-RACK-VMB-5U', price_cents: 12000 },
    ],
  },
  { slug: 'sw', cents: 50000, d: device(1, 400) },
  { slug: 'nas', cents: 50000, d: device(2, 250, { rack_requires_4_post: 1 }) },
  {
    slug: 'mystery',
    cents: 50000,
    d: { rack: { mountable: true, units: 1, full_depth: false }, known: { ...known, dims: false } },
  },
]);

describe('rackCandidates', () => {
  it('lists each rack once, and one sold in several heights once for each', () => {
    expect(rackCandidates(c.rows).map((x) => x.title)).toEqual([
      'small',
      'shallow-12',
      'deep-12',
      'deep-12-out',
      'big',
      'uacc-rack-vmb, 3U',
      'uacc-rack-vmb, 5U',
    ]);
  });
});

describe('findRacks', () => {
  it('keeps the racks deep and tall enough, and offers the cheapest in stock and a cheaper one that is not', () => {
    const found = findRacks(plan(c, ['sw', 3]), c.rows);
    expect(found.all.map((f) => f.candidate.title)).toEqual([
      'uacc-rack-vmb, 3U',
      'uacc-rack-vmb, 5U',
      'deep-12-out',
      'deep-12',
      'big',
    ]);
    // The bracket is an open frame, so the depth is no matter; 3U is just enough.
    expect(found.options.map((o) => [o.label, o.candidate.title])).toEqual([
      ['Cheapest that fits', 'uacc-rack-vmb, 3U'],
    ]);
  });

  it('leaves rack units free when asked', () => {
    const found = findRacks(plan(c, ['sw', 3]), c.rows, { free: 2 });
    expect(found.all.map((f) => f.candidate.title)).toEqual(['uacc-rack-vmb, 5U', 'deep-12-out', 'deep-12', 'big']);
    expect(found.all[0]?.free).toBe(2);
  });

  it('offers a cheaper rack that is out of stock, and drops it when only what is in stock is wanted', () => {
    const found = findRacks(plan(c, ['sw', 6]), c.rows);
    expect(found.options.map((o) => [o.label, o.candidate.title])).toEqual([
      ['Cheapest that fits', 'deep-12'],
      ['Cheaper, but not in stock', 'deep-12-out'],
    ]);
    expect(findRacks(plan(c, ['sw', 6]), c.rows, { inStock: true }).options.map((o) => o.candidate.title)).toEqual([
      'deep-12',
    ]);
  });

  it('takes equipment that is not sold here, by its size', () => {
    const found = findRacks([], c.rows, { other: { units: 8, depthMm: 600 } });
    expect(found.all.map((f) => f.candidate.title)).toEqual(['big']);
    expect(rackFacts(found.all[0]!)).toBe('8 of 42U used · 4-post, equipment up to 682 mm deep');
  });

  it('leaves out a 2-post rack for what needs four', () => {
    const found = findRacks(plan(c, ['nas', 1]), c.rows);
    expect(found.all.map((f) => f.candidate.title)).not.toContain('uacc-rack-vmb, 3U');
  });

  it("lists racks that may fit apart, when a device's depth isn't known", () => {
    const found = findRacks(plan(c, ['mystery', 1]), c.rows);
    expect(found.maybe.map((f) => f.candidate.title)).toEqual(['small', 'shallow-12', 'deep-12-out', 'deep-12', 'big']);
    expect(found.maybe[0]?.caveats).toEqual(["Can't tell whether these are shallow enough: mystery."]);
    expect(found.all.map((f) => f.candidate.title)).toEqual(['uacc-rack-vmb, 3U', 'uacc-rack-vmb, 5U']);
  });

  it('replaces a rack in the plan that cannot be bought now', () => {
    const found = findRacks(plan(c, ['deep-12-out', 1], ['sw', 6]), c.rows);
    expect(found.replaces.map((l) => l.view.line.ref)).toEqual(['us/deep-12-out']);
    expect(found.all.map((f) => f.candidate.title)).not.toContain('deep-12-out');
  });
});

describe('rackNeeds', () => {
  it('adds up the height, the deepest piece and the posts, with what is described by size', () => {
    expect(rackNeeds(plan(c, ['sw', 2], ['nas', 1], ['deep-12', 1]), { units: 4, depthMm: 300 })).toEqual({
      units: 8,
      unsized: [],
      deepest: { mm: 400, exact: true },
      undepthed: [],
      needs4: true,
    });
    expect(rackNeeds(plan(c, ['mystery', 1]))).toMatchObject({
      units: 1,
      deepest: null,
      undepthed: ['mystery'],
      needs4: false,
    });
  });
});

describe('rackHolds', () => {
  const row = (slug: string) => c.rows.find((r) => r.product.slug === slug)!;

  it('matches a rack that holds it all, says why one does not, and rules out what is not a rack', () => {
    expect(rackHolds(plan(c, ['sw', 6]), row('deep-12'))).toEqual({
      verdict: 'match',
      detail: '6 of 12U used · 4-post, equipment up to 508 mm deep',
    });
    expect(rackHolds(plan(c, ['sw', 6]), row('small'))).toMatchObject({
      verdict: 'no',
      detail: expect.stringContaining('Too deep'),
    });
    expect(rackHolds(plan(c, ['sw', 1]), row('sw'))).toEqual({ verdict: 'no', detail: 'not a rack' });
  });

  it('names the height that fits, of a rack sold in several', () => {
    expect(rackHolds([], row('uacc-rack-vmb'), { free: 4 })).toEqual({
      verdict: 'match',
      detail: 'uacc-rack-vmb, 5U: 0 of 5U used · 2-post, open frame, so any depth goes',
    });
  });
});

describe('replaceFinders', () => {
  it('opens the rack finder for a rack', () => {
    expect(replaceFinders(plan(c, ['deep-12', 1])[0]!, [])).toEqual(['rack']);
  });
});
