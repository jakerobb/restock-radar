import type { Derived, Product, Radio } from '../api/types';
import { buildCatalog } from './catalog';
import {
  acceptsAp,
  acceptsCamera,
  areaLeft,
  findDevices,
  isCamera,
  newProblems,
  NO_AP_FILTERS,
  NO_CAMERA_FILTERS,
  sizeLeft,
  unitsToCover,
  type Area,
  type ApPlace,
} from './deviceFinder';
import { deviceLine, type ApGear } from './devices';
import { viewLine, type PlanLine } from './plan';
import type { DerivedLine, PlanCheck } from './planChecks';
import { derived, port, product, variant } from '../test/fixtures';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
const metric = (name: string, value: number) => ({ name, value, unit: '', at_least: false, raw: '' });
const ac = [{ kind: 'ac' as const, poe_class: '', detail: 'AC' }];
const poe = (cls: string) => [{ kind: 'poe' as const, poe_class: cls, detail: cls }];
const radio = (band: string): Radio => ({
  band,
  tech: 'wifi',
  antenna_gain_dbi: null,
  tx_power_dbm: null,
  streams: null,
  max_rate_mbps: null,
});

interface Spec {
  slug: string;
  category: string;
  type?: string;
  cents: number;
  status?: 'Available' | 'SoldOut';
  d: Partial<Derived>;
}

function catalog(specs: Spec[]) {
  const products: Product[] = specs.map((s, i) =>
    product({
      id: s.slug,
      slug: s.slug,
      title: s.slug,
      type: s.type ?? '',
      category: s.category,
      variants: [
        variant({
          id: s.slug,
          num: i + 1,
          sku: s.slug.toUpperCase(),
          price_cents: s.cents,
          status: s.status ?? 'Available',
        }),
      ],
    }),
  );
  const ds = specs.map((s) => derived({ slug: s.slug, known, ...s.d }));
  const map = new Map(products.map((p) => [`${p.region}/${p.slug}`, p]));
  return { rows: buildCatalog(products, ds), map, ds };
}

function plan(c: ReturnType<typeof catalog>, ...items: [string, number][]): DerivedLine[] {
  return items.map(([slug, qty]) => {
    const l: PlanLine = { ref: `us/${slug}`, sku: slug.toUpperCase(), qty, addedCents: null };
    return { view: viewLine(l, c.map), derived: c.ds.find((d) => d.slug === slug) ?? null };
  });
}

/** An access point drawing `watts` over PoE of `cls`. */
const ap = (gen: number, watts: number, cls = 'PoE+', bands = ['2.4 GHz', '5 GHz']): Partial<Derived> => ({
  ports: [port({ count: 1, poe_class: cls, poe_direction: 'in' })],
  radios: bands.map(radio),
  metrics: [metric('wifi_generation', gen), metric('power_draw_max_w', watts)],
  power: poe(cls),
});
const cam = (mp: number, watts = 8): Partial<Derived> => ({
  ports: [port({ count: 1, poe_class: 'PoE', poe_direction: 'in' })],
  metrics: [metric('camera_megapixels', mp), metric('power_draw_max_w', watts)],
  power: poe('PoE'),
});
/** A gateway that runs Network, with a PoE+ switch of 4 ports and a 60 W budget built in. */
const gw: Partial<Derived> = {
  ports: [port({ count: 4, poe_class: 'PoE+', poe_direction: 'out' }), port({ count: 1 })],
  metrics: [metric('poe_budget_w', 60), metric('app_network', 1), metric('ids_ips_throughput_mbps', 1000)],
  power: ac,
};

const base: Spec[] = [
  { slug: 'gw', category: 'cloud-gateways', type: 'Gateways', cents: 30000, d: gw },
  { slug: 'u6', category: 'wifi-flagship', type: 'WiFi', cents: 10000, d: ap(6, 13, 'PoE') },
  {
    slug: 'u7',
    category: 'wifi-flagship',
    type: 'WiFi',
    cents: 19000,
    d: ap(7, 21, 'PoE+', ['2.4 GHz', '5 GHz', '6 GHz']),
  },
  { slug: 'outdoor', category: 'wifi-outdoor', type: 'WiFi', cents: 20000, d: ap(7, 18) },
  { slug: 'wall', category: 'wifi-wall', type: 'WiFi', cents: 15000, d: ap(6, 16) },
  { slug: 'bridge', category: 'wifi-bridging', type: 'WiFi', cents: 5000, d: ap(5, 5) },
  { slug: 'dome', category: 'physical-security-dome-turret', cents: 12900, d: cam(4) },
  { slug: 'bullet', category: 'physical-security-bullet', cents: 19900, d: cam(8) },
  {
    slug: 'lens',
    category: 'physical-security-compact',
    cents: 5900,
    d: { metrics: [metric('camera_megapixels', 8)], power: [{ kind: 'other', poe_class: '', detail: '' }] },
  },
  { slug: 'chime', category: 'physical-security-doorbells', cents: 7900, d: { metrics: [], power: poe('PoE') } },
];

describe('which products are access points and cameras', () => {
  const c = catalog(base);
  const row = (slug: string) => c.rows.find((r) => r.product.slug === slug)!;

  it('takes access points by category, not bridges', () => {
    expect(c.rows.filter((r) => acceptsAp(r, NO_AP_FILTERS)).map((r) => r.product.slug)).toEqual([
      'u6',
      'u7',
      'outdoor',
      'wall',
    ]);
  });

  it('narrows access points by where they go, Wi-Fi generation and a 6 GHz radio', () => {
    const slugs = (f: Partial<typeof NO_AP_FILTERS>) =>
      c.rows.filter((r) => acceptsAp(r, { ...NO_AP_FILTERS, ...f })).map((r) => r.product.slug);
    expect(slugs({ place: 'outdoor' })).toEqual(['outdoor']);
    expect(slugs({ place: 'wall' })).toEqual(['wall']);
    expect(slugs({ place: 'indoor' })).toEqual(['u6', 'u7', 'wall']);
    expect(slugs({ minWifi: 7 })).toEqual(['u7', 'outdoor']);
    expect(slugs({ sixGhz: true })).toEqual(['u7']);
  });

  it('takes cameras of known resolution, not a lens that needs a hub or a chime', () => {
    expect(isCamera(row('dome'))).toBe(true);
    expect(isCamera(row('lens'))).toBe(false);
    expect(isCamera(row('chime'))).toBe(false);
  });

  it('narrows cameras by kind and resolution', () => {
    const slugs = (f: Partial<typeof NO_CAMERA_FILTERS>) =>
      c.rows.filter((r) => acceptsCamera(r, { ...NO_CAMERA_FILTERS, ...f })).map((r) => r.product.slug);
    expect(slugs({})).toEqual(['dome', 'bullet']);
    expect(slugs({ form: 'bullet' })).toEqual(['bullet']);
    expect(slugs({ minClass: '2k' })).toEqual(['dome', 'bullet']);
    expect(slugs({ minClass: '4k' })).toEqual(['bullet']);
  });
});

describe('newProblems', () => {
  const chk = (id: string, verdict: PlanCheck['verdict'], over: Partial<PlanCheck> = {}): PlanCheck => ({
    id,
    label: id,
    verdict,
    text: '',
    ...over,
  });

  it('lists what falls short after and not before, leaving out stock and a missing gateway or controller, but not one too small', () => {
    const before = [chk('poe-power', 'ok'), chk('nvr', 'bad', { nvrShortfall: true })];
    const after = [
      chk('poe-power', 'bad'),
      chk('nvr', 'bad', { nvrShortfall: true }),
      chk('stock', 'warn'),
      chk('net-ports', 'info', { shortfall: true }),
      chk('role-gateway', 'warn', { roleShortfall: 'gateway' }),
      chk('role-network-capacity', 'bad', { roleShortfall: 'network' }),
    ];
    expect(newProblems(before, after).map((c) => c.id)).toEqual(['poe-power', 'net-ports', 'role-network-capacity']);
  });

  it('leaves out an NVR the plan has none of, but not one without room', () => {
    const stats = { unplaced: 1, spare: 0, benchmark: '4k' as const, room: 0 };
    expect(newProblems([], [chk('nvr', 'warn', { nvrShortfall: true })])).toEqual([]);
    expect(newProblems([], [chk('nvr', 'bad', { nvrShortfall: true, nvr: stats })]).map((c) => c.id)).toEqual(['nvr']);
  });
});

describe('findDevices', () => {
  const accept = (r: Parameters<typeof acceptsAp>[0]) => acceptsAp(r, NO_AP_FILTERS);

  it('says which access points the plan takes as it is and suggests the cheapest of them, and a cheaper one that would need more', () => {
    // The gateway's 60 W runs 4 × 13 W but not 4 × 21 W or 4 × 15 W.
    const c = catalog(base);
    const found = findDevices(plan(c, ['gw', 1]), c.rows, c.map, { qty: 4, inStock: false, accept });
    expect(found.options.map((o) => [o.label, o.row.product.slug])).toEqual([['Cheapest that fits the plan', 'u6']]);
    const u7 = found.all.find((o) => o.row.product.slug === 'u7')!;
    expect(u7.problems.map((p) => p.label)).toContain('PoE power');
    expect(u7.cents).toBe(4 * 19000);
    expect(found.all[0]!.row.product.slug).toBe('u6'); // what fits first
  });

  it('offers a cheaper one that would need more when the one that fits costs more', () => {
    const c = catalog(base.map((s) => (s.slug === 'u6' ? { ...s, cents: 50000 } : s)));
    const found = findDevices(plan(c, ['gw', 1]), c.rows, c.map, { qty: 4, inStock: false, accept });
    expect(found.options.map((o) => [o.label, o.row.product.slug])).toEqual([
      ['Cheapest that fits the plan', 'u6'],
      ['Cheaper, but the plan would need more', 'wall'],
    ]);
  });

  it('leaves out what is not in stock on request, and when nothing in stock fits, suggests one that would once back', () => {
    const c = catalog(base.map((s) => (s.slug === 'u6' ? { ...s, status: 'SoldOut' as const } : s)));
    const all = findDevices(plan(c, ['gw', 1]), c.rows, c.map, { qty: 4, inStock: false, accept });
    expect(all.options.map((o) => o.label)).toEqual([
      'Cheapest, but the plan would need more',
      'Fits the plan, but not in stock',
    ]);
    const stocked = findDevices(plan(c, ['gw', 1]), c.rows, c.map, { qty: 4, inStock: true, accept });
    expect(stocked.all.map((o) => o.row.product.slug)).not.toContain('u6');
  });

  describe('with an area to cover', () => {
    const covering = (sqft: Record<string, number>) =>
      catalog(
        base.map((s) =>
          sqft[s.slug] === undefined
            ? s
            : { ...s, d: { ...s.d, metrics: [...(s.d.metrics ?? []), metric('coverage_sqft', sqft[s.slug]!)] } },
        ),
      );
    const search = (c: ReturnType<typeof catalog>, size: number, qty = 1) =>
      findDevices(plan(c, ['gw', 1]), c.rows, c.map, {
        qty,
        area: areaLeft([], { size, metric: 'coverage_sqft' }, 1, 'any'),
        inStock: false,
        accept,
      });
    const qtys = (found: ReturnType<typeof search>) =>
      Object.fromEntries(found.all.map((o) => [o.row.product.slug, o.qty]));

    it('tries each in the number that covers it, and picks the cheapest for them all', () => {
      const c = covering({ u6: 1000, u7: 2000, outdoor: 5000, wall: 500 });
      const found = search(c, 2000);
      expect(qtys(found)).toEqual({ u6: 3, u7: 1, outdoor: 1, wall: 6 });
      // One u7 at $190 undercuts three u6 at $100 each.
      expect(found.options.map((o) => [o.label, o.row.product.slug])).toEqual([['Cheapest that fits the plan', 'u7']]);
      expect(qtys(search(c, 2001))).toEqual({ u6: 3, u7: 2, outdoor: 1, wall: 6 });
    });

    it('never tries fewer than asked for', () => {
      const c = covering({ u6: 1000, u7: 2000, outdoor: 5000, wall: 500 });
      expect(qtys(search(c, 2000, 3))).toEqual({ u6: 3, u7: 3, outdoor: 3, wall: 6 });
    });

    it('lists one that does not say what it covers last, and does not suggest it', () => {
      const found = search(covering({ u7: 2000, outdoor: 5000, wall: 500 }), 1000);
      expect(found.options.map((o) => o.row.product.slug)).not.toContain('u6');
      expect(found.all.map((o) => [o.row.product.slug, o.coverageUnknown]).at(-1)).toEqual(['u6', true]);
      expect(found.all.filter((o) => o.coverageUnknown)).toHaveLength(1);
    });

    it('leaves out one that would take more than a line of the plan holds', () => {
      const c = covering({ u6: 1000, u7: 2000, outdoor: 5000, wall: 500 });
      expect(qtys(search(c, 74_250))).toEqual({ u6: 99, u7: 50, outdoor: 20 });
    });

    it('counts overlap only when it takes more than one', () => {
      const d = derived({ metrics: [metric('coverage_sqft', 1500)] });
      const units = (size: number) => unitsToCover(d, areaLeft([], { size, metric: 'coverage_sqft' }, 1, 'any'));
      expect(units(1500)).toBe(1);
      expect(units(1501)).toBe(2);
      // Each counts for 1,125 ft².
      expect(units(2250)).toBe(2);
      expect(units(2251)).toBe(3);
      expect(units(4000)).toBe(4);
    });

    it('works in square metres too, and can not tell without a coverage', () => {
      const d = derived({ metrics: [metric('coverage_m2', 140)] });
      const m2 = (size: number) => areaLeft([], { size, metric: 'coverage_m2' }, 1, 'any');
      expect(unitsToCover(d, m2(280))).toBe(3);
      expect(unitsToCover(d, m2(1))).toBe(1);
      expect(unitsToCover(derived({}), m2(280))).toBeNull();
    });

    describe('and what the plan has', () => {
      const c = covering({ u6: 1000, u7: 2000, outdoor: 5000 });
      const sqft = (size: number): Area => ({ size, metric: 'coverage_sqft' });
      const u6 = c.ds.find((d) => d.slug === 'u6')!;
      const left = (items: [string, number][], size: number, floors = 1, place: ApPlace = 'indoor') =>
        areaLeft(plan(c, ...items), sqft(size), floors, place);

      it('counts the access points in the plan, and overlaps more with them', () => {
        const a = left([['u6', 2]], 4000);
        expect(sizeLeft(a)).toBe(2500);
        expect(unitsToCover(u6, a)).toBe(4);
        // The 900 ft² left is less than one covers, but has to overlap the one that is there.
        expect(unitsToCover(u6, left([['u6', 1]], 1650))).toBe(2);
      });

      it('needs no more when the plan covers it, and then goes by the number asked for', () => {
        const a = left([['u7', 1]], 2000);
        expect(sizeLeft(a)).toBe(0);
        expect(unitsToCover(derived({}), a)).toBe(0);
        const found = findDevices(plan(c, ['gw', 1], ['u7', 1]), c.rows, c.map, {
          qty: 1,
          area: a,
          inStock: false,
          accept,
        });
        expect(found.all.every((o) => o.qty === 1 && !o.coverageUnknown)).toBe(true);
      });

      it('leaves outdoor ones out indoors, and the rest out outdoors', () => {
        const both: [string, number][] = [
          ['u6', 1],
          ['outdoor', 1],
        ];
        const slugs = (place: ApPlace) => left(both, 9000, 1, place).counted.map((l) => l.view.product!.slug);
        expect(slugs('indoor')).toEqual(['u6']);
        expect(slugs('wall')).toEqual(['u6']);
        expect(slugs('outdoor')).toEqual(['outdoor']);
        expect(slugs('any')).toEqual(['u6', 'outdoor']);
      });

      it('says which access points have no coverage to count, and ignores what is not one', () => {
        const a = left(
          [
            ['gw', 1],
            ['wall', 1],
            ['bridge', 1],
          ],
          1000,
        );
        expect(a.counted).toEqual([]);
        expect(a.unknown.map((l) => l.view.product!.slug)).toEqual(['wall']);
        expect(sizeLeft(a)).toBe(1000);
      });

      it('counts a third-party access point described in the plan, by where it is', () => {
        const eap = (over: Partial<ApGear> = {}) =>
          deviceLine({ kind: 'ap', id: 'e1', name: 'Omada', count: 2, speedMbps: 1000, poe: 'PoE+', ...over });
        const coverage = { size: 1000, metric: 'coverage_sqft' as const };
        const of = (l: DerivedLine, place: ApPlace, area = sqft(4000)) => areaLeft([l], area, 1, place);
        expect(sizeLeft(of(eap({ coverage }), 'indoor'))).toBe(2500);
        expect(sizeLeft(of(eap({ coverage }), 'any'))).toBe(2500);
        expect(of(eap({ coverage }), 'outdoor').counted).toEqual([]);
        expect(of(eap({ coverage, outdoor: true }), 'indoor').counted).toEqual([]);
        expect(sizeLeft(of(eap({ coverage, outdoor: true }), 'outdoor'))).toBe(2500);
        expect(of(eap(), 'indoor').unknown).toHaveLength(1);
        // Given in square feet, and asked in square metres: 1,000 ft² is 92.9 m².
        expect(sizeLeft(of(eap({ coverage }), 'indoor', { size: 200, metric: 'coverage_m2' }))).toBeCloseTo(60.6, 1);
        const metres = eap({ coverage: { size: 100, metric: 'coverage_m2' } });
        expect(sizeLeft(of(metres, 'indoor', sqft(2000)))).toBeCloseTo(385.4, 1);
      });

      it('counts a gateway with Wi-Fi built in', () => {
        const router = catalog([
          {
            slug: 'router',
            category: 'cloud-gateways-wifi-integrated',
            type: 'Gateways',
            cents: 20000,
            d: { metrics: [metric('coverage_sqft', 1750)] },
          },
        ]);
        expect(sizeLeft(areaLeft(plan(router, ['router', 1]), sqft(1750), 1, 'indoor'))).toBe(0);
      });

      it('covers each floor by itself', () => {
        const u7 = c.ds.find((d) => d.slug === 'u7')!;
        expect(unitsToCover(u7, left([], 2400))).toBe(2);
        expect(unitsToCover(u7, left([], 2400, 3))).toBe(3);
        expect(unitsToCover(u6, left([], 4000, 2))).toBe(6);
      });

      it('puts what the plan has on the floors with the most left', () => {
        const u7 = c.ds.find((d) => d.slug === 'u7')!;
        expect(unitsToCover(u7, left([['u7', 2]], 2400, 3))).toBe(1);
        // 750 of each 2,000 ft² floor, not 1,500 of one.
        expect(left([['u6', 2]], 4000, 2).floors.map((f) => f.left)).toEqual([1250, 1250]);
      });
    });
  });

  it('says when cameras would leave less footage than the plan wants kept', () => {
    const c = catalog([
      ...base,
      {
        slug: 'nvr',
        category: 'physical-security-nvr',
        cents: 30000,
        d: { metrics: [metric('nvr_cameras_4k', 18), metric('nvr_storage_tb', 8)] },
      },
    ]);
    // One 4K camera fills 8 TB in 123 days; four in 30.
    const bullets = (keepDays?: number) =>
      findDevices(plan(c, ['gw', 1], ['nvr', 1]), c.rows, c.map, {
        qty: 4,
        inStock: false,
        accept: (r) => r.product.slug === 'bullet',
        keepDays,
      }).all[0]!.problems.map((p) => p.id);
    expect(bullets()).not.toContain('nvr-retention');
    expect(bullets(30)).not.toContain('nvr-retention');
    expect(bullets(31)).toContain('nvr-retention');
  });

  it('counts room on the plan’s NVR for cameras, but not that it has none', () => {
    const c = catalog([
      ...base,
      {
        slug: 'nvr',
        category: 'physical-security-nvr',
        cents: 30000,
        d: { metrics: [metric('nvr_cameras_4k', 2), metric('nvr_cameras_2k', 4), metric('nvr_cameras_hd', 8)] },
      },
    ]);
    const accept = (r: Parameters<typeof acceptsCamera>[0]) => acceptsCamera(r, NO_CAMERA_FILTERS);
    const none = findDevices(plan(c, ['gw', 1]), c.rows, c.map, { qty: 2, inStock: false, accept });
    expect(none.all.map((o) => [o.row.product.slug, o.problems.length])).toEqual([
      ['dome', 0],
      ['bullet', 0],
    ]);
    // The NVR takes two 4K cameras or four 2K: three of either fit only when 2K.
    const small = findDevices(plan(c, ['gw', 1], ['nvr', 1]), c.rows, c.map, { qty: 3, inStock: false, accept });
    expect(small.all.map((o) => [o.row.product.slug, o.problems.map((p) => p.label)])).toEqual([
      ['dome', []],
      ['bullet', ['Protect controller (NVR)']],
    ]);
  });
});
