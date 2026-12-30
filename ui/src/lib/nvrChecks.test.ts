import type { Derived, Product } from '../api/types';
import { derived, port, product, variant } from '../test/fixtures';
import { buildCatalog } from './catalog';
import { NO_FILTERS, type FinderFilters } from './finderFilters';
import { findNvrs } from './nvrFinder';
import { cameraClass } from './nvrChecks';
import { viewLine, type PlanLine } from './plan';
import { planChecks, type DerivedLine } from './planChecks';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
const metric = (name: string, value: number, unit = '') => ({ name, value, unit, at_least: false, raw: '' });
const nvrCaps = (hd: number, k2: number, k4: number) => [
  metric('nvr_cameras_hd', hd),
  metric('nvr_cameras_2k', k2),
  metric('nvr_cameras_4k', k4),
];

interface Spec {
  slug: string;
  category: string;
  cents: number;
  status?: 'Available' | 'SoldOut';
  d: Partial<Derived>;
}
const cam = (slug: string, mp: number | null): Spec => ({
  slug,
  category: 'physical-security-dome-turret',
  cents: 15000,
  d: {
    metrics: [...(mp === null ? [] : [metric('camera_megapixels', mp, 'MP')]), metric('power_draw_max_w', 8)],
    power: [{ kind: 'poe', poe_class: 'PoE', detail: 'PoE' }],
    known: { ...known, poe: false },
  },
});
const nvr = (
  slug: string,
  cents: number,
  caps: [number, number, number],
  extra: Partial<Derived> = {},
  status: 'Available' | 'SoldOut' = 'Available',
): Spec => ({
  slug,
  category: 'physical-security-nvr',
  cents,
  status,
  d: { ...extra, metrics: [...nvrCaps(...caps), ...(extra.metrics ?? [])] },
});

function setup(specs: Spec[]) {
  const products: Product[] = specs.map((s, i) =>
    product({
      id: s.slug,
      slug: s.slug,
      title: s.slug,
      type: 'Cameras & Security',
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
  const plan = (...items: [string, number][]): DerivedLine[] =>
    items.map(([slug, qty]) => {
      const l: PlanLine = { ref: `us/${slug}`, sku: slug.toUpperCase(), qty, addedCents: null };
      return { view: viewLine(l, map), derived: ds.find((d) => d.slug === slug) ?? null };
    });
  return { rows: buildCatalog(products, ds), map, plan };
}

const UNVR = nvr('unvr', 30000, [60, 30, 18]);
const find = (s: ReturnType<typeof setup>, ...items: [string, number][]) =>
  planChecks(s.plan(...items)).find((c) => c.id === 'nvr');

describe('cameraClass', () => {
  it('counts a camera in the smallest class that holds its sensor, rounding up', () => {
    expect([2, 2.1, 4, 5, 8.3, 16].map(cameraClass)).toEqual(['hd', 'hd', '2k', '4k', '4k', '4k']);
  });
});

describe('the NVR check', () => {
  it('warns when an NVR in the plan cannot be bought now', () => {
    const s = setup([nvr('gone', 10000, [60, 30, 18], {}, 'SoldOut'), cam('c4k', 8.3)]);
    const checks = planChecks(s.plan(['gone', 1], ['c4k', 2]));
    expect(checks.find((c) => c.id === 'nvr-stock')).toBeUndefined();
    expect(checks.find((c) => c.id === 'stock')).toMatchObject({
      verdict: 'warn',
      nvrShortfall: true,
      stock: { note: expect.stringContaining('camera capacity') },
    });
  });

  it('says nothing without cameras', () => {
    expect(find(setup([UNVR, cam('c4k', 8.3)]), ['unvr', 1])).toBeUndefined();
  });

  it('notes the absence of an NVR and says it can be fixed', () => {
    const s = setup([UNVR, cam('c4k', 8.3)]);
    expect(find(s, ['c4k', 3])).toMatchObject({
      verdict: 'warn',
      nvrShortfall: true,
      text: '3 cameras in the plan, and no NVR (Protect controller) to record them.',
    });
  });

  it('adds up each camera as a share of the NVR by class: four 4K and ten 2K on a UNVR', () => {
    const s = setup([UNVR, cam('c4k', 8.3), cam('c2k', 4)]);
    const c = find(s, ['unvr', 1], ['c4k', 4], ['c2k', 10]);
    expect(c).toMatchObject({ verdict: 'ok', text: '14 cameras use 56% of the NVR’s capacity.' }); // 4/18 + 10/30
    expect(c?.nvr?.spare).toBeCloseTo(1 - 4 / 18 - 10 / 30);
    expect(c?.nvr).toMatchObject({ benchmark: '4k', room: 8 }); // 44% of 18 4K cameras
    expect(c?.detail?.[0]?.rows[0]).toBe('4 × 4K, 10 × 2K: 56% of its camera capacity used, 44% left');
  });

  it('counts the room left in the highest class among the cameras in the plan: 2K alone, a mix up to 4K, and 4K when no resolution is known', () => {
    const s = setup([UNVR, cam('c4k', 8.3), cam('c2k', 4), cam('cunk', null)]);
    expect(find(s, ['unvr', 1], ['c2k', 10])?.nvr).toMatchObject({ benchmark: '2k', room: 20 }); // 2/3 of 30
    expect(find(s, ['unvr', 1], ['c2k', 10], ['c4k', 1])?.nvr).toMatchObject({ benchmark: '4k', room: 11 }); // 1 - 10/30 - 1/18 = 0.611 of 18
    expect(find(s, ['unvr', 1], ['cunk', 3])?.nvr).toMatchObject({ benchmark: '4k', room: 18 });
  });

  it('flags cameras the NVR has no room for', () => {
    const s = setup([UNVR, cam('c4k', 8.3)]);
    expect(find(s, ['unvr', 1], ['c4k', 18])).toMatchObject({ verdict: 'ok' });
    expect(find(s, ['unvr', 1], ['c4k', 19])).toMatchObject({
      verdict: 'bad',
      nvrShortfall: true,
      text: "1 of 19 cameras have no room on the plan's NVR.",
      nvr: { unplaced: 1 },
    });
  });

  it('fills one NVR before using a second, and warns when it has to spill over', () => {
    const s = setup([UNVR, cam('c4k', 8.3)]);
    const few = find(s, ['unvr', 2], ['c4k', 10]);
    expect(few).toMatchObject({ verdict: 'ok', text: '10 cameras use 28% of the NVRs’ combined capacity.' });
    expect(few?.detail?.map((b) => b.rows[0])).toEqual([expect.stringContaining('10 × 4K'), 'No cameras on it']);
    const c = find(s, ['unvr', 2], ['c4k', 30]);
    expect(c).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining('83% of the NVRs’ combined capacity. Cameras are spread over several NVRs'),
    });
    expect(c?.detail?.map((b) => b.title)).toEqual(['unvr (1 of 2)', 'unvr (2 of 2)']);
    expect(c?.detail?.[0]?.rows[0]).toContain('18 × 4K');
  });

  it('starts with the NVR of the most capacity', () => {
    const big = nvr('big', 100000, [100, 70, 50]);
    const s = setup([UNVR, big, cam('c4k', 8.3)]);
    expect(find(s, ['unvr', 1], ['big', 1], ['c4k', 5])?.detail?.map((b) => b.rows[0])).toEqual([
      expect.stringContaining('5 × 4K'),
      'No cameras on it',
    ]);
  });

  it('says when a camera’s resolution is not known', () => {
    const s = setup([UNVR, cam('c4k', 8.3), cam('mystery', null)]);
    expect(find(s, ['unvr', 1], ['c4k', 9], ['mystery', 2])).toMatchObject({
      verdict: 'unknown',
      text: expect.stringContaining("Can't tell for 2 cameras"),
    });
  });

  it('does not take an accessory for a camera', () => {
    const s = setup([UNVR, { ...cam('thing', 8.3), category: 'physical-security-accessories' }]);
    expect(find(s, ['thing', 4])).toBeUndefined();
  });
});

const drive = (slug: string): Spec => ({ slug, category: 'accessories-storage', cents: 70000, d: {} });
const bayNvr = (slug: string, bays: number, extra: Partial<Derived> = {}) =>
  nvr(slug, 30000, [60, 30, 18], {
    ...extra,
    metrics: [metric('nvr_drive_bays', bays, 'bays'), ...(extra.metrics ?? [])],
  });
const rows = (c: ReturnType<typeof find>) =>
  c?.detail?.flatMap((b) => b.rows.flatMap((r) => (typeof r === 'string' ? [r] : [r.text, ...r.items]))) ?? [];

describe('the storage of an NVR', () => {
  // Ten 4K cameras at 65 GB a day each record 0.65 TB a day: 1 TB lasts 1.54 days.
  const four = () => setup([bayNvr('bays4', 4), drive('uacc-hdd-e-16tb'), cam('c4k', 8.3)]);

  it('gives each way to protect four drives, with the effective storage and days of footage', () => {
    const s = four();
    const r = rows(find(s, ['bays4', 1], ['uacc-hdd-e-16tb', 4], ['c4k', 10]));
    expect(r).toContain('4 × 16 TB drives, 64 TB raw storage:');
    expect(r).toContain('RAID 5: 48 TB effective; approximately 74 days of footage');
    expect(r).toContain('RAID 10: 32 TB effective; approximately 49 days of footage');
    expect(r).toContain('That is with Super Encoding on; without it, footage may last only half as long.');
  });

  it('has one way to protect two or three drives, and none for one', () => {
    const s = four();
    expect(
      rows(find(s, ['bays4', 1], ['uacc-hdd-e-16tb', 2], ['c4k', 10])).filter((x) => x.startsWith('RAID')),
    ).toEqual(['RAID 1: 16 TB effective; approximately 25 days of footage']);
    expect(
      rows(find(s, ['bays4', 1], ['uacc-hdd-e-16tb', 3], ['c4k', 10])).filter((x) => x.startsWith('RAID')),
    ).toEqual(['RAID 5: 32 TB effective; approximately 49 days of footage']);
    expect(
      rows(find(s, ['bays4', 1], ['uacc-hdd-e-16tb', 1], ['c4k', 10])).some((x) =>
        x.startsWith('16 TB effective; approximately 25'),
      ),
    ).toBe(true);
  });

  it('shares the plan’s drives among the NVRs, and never puts more in one than it has bays', () => {
    const s = setup([bayNvr('a', 4), bayNvr('b', 4), drive('uacc-hdd-e-16tb')]);
    const c = find(s, ['a', 2], ['uacc-hdd-e-16tb', 4], ['c4k', 1]); // no cameras defined: just the drives
    expect(c).toBeUndefined();
    const s2 = setup([bayNvr('a', 2), drive('uacc-hdd-e-16tb'), cam('c4k', 8.3)]);
    expect(rows(find(s2, ['a', 1], ['uacc-hdd-e-16tb', 6], ['c4k', 1]))).toContain(
      '2 × 16 TB drives, 32 TB raw storage:',
    );
  });

  it('says so when there are no drives, and not that the plan fails', () => {
    const c = find(four(), ['bays4', 1], ['c4k', 10]);
    expect(rows(c).some((x) => x.startsWith('No drives in the plan for its 4 bays'))).toBe(true);
    expect(c?.verdict).toBe('ok');
  });

  it('offers RAID 6 from nine drives, on an NVR with the bays for it', () => {
    const s = setup([bayNvr('big', 16), drive('uacc-hdd-e-16tb'), cam('c4k', 8.3)]);
    const r = rows(find(s, ['big', 1], ['uacc-hdd-e-16tb', 10], ['c4k', 10])).filter((x) => x.startsWith('RAID'));
    expect(r.map((x) => x.split(':')[0])).toEqual(['RAID 5', 'RAID 6', 'RAID 10']);
    const nine = rows(find(s, ['big', 1], ['uacc-hdd-e-16tb', 9], ['c4k', 10])).filter((x) => x.startsWith('RAID'));
    expect(nine.map((x) => x.split(':')[0])).toEqual(['RAID 5', 'RAID 6']);
  });

  it('counts the storage a gateway has in its M.2 slot or an NVR has built in', () => {
    const gw = nvr('gw', 20000, [30, 15, 9], { metrics: [] });
    const s = setup([
      gw,
      drive('uacc-ssd-2tb'),
      cam('c4k', 8.3),
      nvr('uck', 25000, [20, 10, 5], { metrics: [metric('nvr_storage_tb', 1, 'TB')] }),
    ]);
    s.map.get('us/gw')!.linked = [{ slug: 'uacc-ssd-2tb' }];
    expect(rows(find(s, ['gw', 1], ['uacc-ssd-2tb', 1], ['c4k', 2]))).toContain(
      '2 TB effective; approximately 15 days of footage',
    );
    expect(rows(find(s, ['uck', 1], ['c4k', 2]))).toContain(
      '1 TB of storage built in: approximately 7.7 days of footage',
    );
  });
});

describe('findNvrs', () => {
  const small = nvr('small', 20000, [15, 8, 6]);
  const big = nvr('big', 100000, [100, 70, 50]);
  const gone = nvr('gone', 10000, [60, 30, 18], {}, 'SoldOut');
  const names = (s: ReturnType<typeof setup>, ...items: [string, number][]) =>
    findNvrs(s.plan(...items), s.rows, s.map).options.map((o) => `${o.label}: ${o.row.product.slug}`);

  it('offers the cheapest that has room, and a cheaper one that is out of stock', () => {
    const s = setup([small, UNVR, big, gone, cam('c4k', 8.3)]);
    // 7 4K cameras: too many for the small (6). The UNVR is the cheapest in stock that holds them; the big one is dearer.
    expect(names(s, ['c4k', 7])).toEqual(['Cheapest that fits: unvr', 'Cheaper, but not in stock: gone']);
  });

  it('offers the cheapest that is out of stock when none in stock has room', () => {
    const s = setup([small, gone, cam('c4k', 8.3)]);
    // 7 4K cameras: the small holds 6, so only the sold-out one fits.
    expect(names(s, ['c4k', 7])).toEqual(['Cheapest, but not in stock: gone']);
  });

  it('never suggests several of one NVR', () => {
    const s = setup([small, cam('c4k', 8.3)]);
    expect(findNvrs(s.plan(['c4k', 11]), s.rows, s.map)).toEqual({ options: [], all: [] }); // two smalls would hold them, but one is all we try
  });

  it('counts an NVR already in the plan, so only the shortfall is made up', () => {
    const s = setup([small, UNVR, cam('c4k', 8.3)]);
    const { options } = findNvrs(s.plan(['small', 1], ['c4k', 8]), s.rows, s.map); // the small holds 6; another small covers the rest
    expect(options[0]?.row.product.slug).toBe('small');
  });

  it('lists them all and offers nothing when no NVR does', () => {
    const s = setup([small, UNVR, cam('c4k', 8.3)]);
    expect(findNvrs(s.plan(['c4k', 7]), s.rows, s.map).all.map((o) => o.row.product.slug)).toEqual(['unvr']);
    expect(findNvrs(s.plan(['c4k', 99]), s.rows, s.map)).toEqual({ options: [], all: [] });
  });

  it('checks the plan without an NVR that is sold out, and offers stand-ins for it', () => {
    const s = setup([gone, small, cam('c4k', 8.3)]);
    const { options } = findNvrs(s.plan(['gone', 1], ['c4k', 5]), s.rows, s.map);
    expect(options[0]?.row.product.slug).toBe('small');
    expect(options[0]?.replaces.map((l) => l.view.line.ref)).toEqual(['us/gone']);
    expect(options.every((o) => o.row.product.slug !== 'gone')).toBe(true); // the sold-out one isn't offered back
  });

  it('also suggests a gateway that records, one of it, and says so', () => {
    const udr = { ...nvr('udr', 20000, [5, 2, 1]), category: 'cloud-gateways-wifi-integrated' };
    const s = setup([udr, cam('c4k', 8.3)]);
    const { options } = findNvrs(s.plan(['c4k', 1]), s.rows, s.map);
    expect(options).toMatchObject([{ alsoGateway: true }]);
    expect(findNvrs(s.plan(['c4k', 2]), s.rows, s.map).options).toEqual([]); // two of a gateway aren't suggested
  });

  it('lists every NVR that fits cheapest first, with the room each leaves, and the same NVR only once among the options', () => {
    const s = setup([big, small, UNVR, cam('c4k', 8.3)]);
    const { options, all } = findNvrs(s.plan(['c4k', 3]), s.rows, s.map);
    expect(all.map((o) => `${o.row.product.slug}: ${o.cents}, room for ${o.room} ${o.benchmark}`)).toEqual([
      'small: 20000, room for 3 4k',
      'unvr: 30000, room for 15 4k',
      'big: 100000, room for 47 4k',
    ]);
    expect(options.map((o) => o.label)).toEqual(['Cheapest that fits']); // nothing cheaper is out of stock
  });

  it("leaves out what can't be bought now when in stock only is asked for", () => {
    const s = setup([small, UNVR, gone, cam('c4k', 8.3)]);
    const found = findNvrs(s.plan(['c4k', 3]), s.rows, s.map, { ...NO_FILTERS, inStock: true });
    expect(found.all.map((o) => o.row.product.slug)).toEqual(['small', 'unvr']);
    expect(found.options.map((o) => o.label)).toEqual(['Cheapest that fits']);
  });

  it("narrows to rack-mount NVRs, adding the mount one needs at the price of both, and leaves it out when the mount can't be bought", () => {
    const rack = (mountable: boolean) => ({ rack: { mountable, units: mountable ? 1 : 0, full_depth: false } });
    const s = setup([
      nvr('small', 20000, [15, 8, 6], rack(false)),
      nvr('unvr', 30000, [60, 30, 18], rack(true)),
      { ...nvr('uck-g2-ssd', 15000, [20, 10, 5], rack(false)), category: 'cloud-keys' },
      { slug: 'ckg2-rack-mount', category: 'accessories', cents: 4000, status: 'SoldOut', d: {} },
      cam('c4k', 8.3),
    ]);
    const found = (f: FinderFilters) =>
      findNvrs(s.plan(['c4k', 3]), s.rows, s.map, f).all.map(
        (o) => `${[o.row.product.slug, ...o.mounts.map((m) => m.product.slug)].join('+')}: ${o.cents}`,
      );
    expect(found({ ...NO_FILTERS, rack: 'rack' })).toEqual(['uck-g2-ssd+ckg2-rack-mount: 19000', 'unvr: 30000']);
    expect(found({ ...NO_FILTERS, rack: 'rack', inStock: true })).toEqual(['unvr: 30000']);
    expect(found({ ...NO_FILTERS, rack: 'desk' })).toEqual(['uck-g2-ssd: 15000', 'small: 20000']);
  });

  it('takes part in the PoE checks when the NVR has a switch built in', () => {
    const instant = nvr('instant', 25000, [15, 8, 6], {
      ports: [port({ count: 6, max_speed_mbps: 1000, poe_class: 'PoE', poe_direction: 'out' })],
      metrics: [metric('poe_budget_w', 40, 'W')],
      power: [{ kind: 'ac', poe_class: '', detail: 'AC' }],
    });
    const s = setup([instant, cam('c4k', 8.3)]);
    const before = planChecks(s.plan(['c4k', 4]));
    expect(before.find((c) => c.id === 'poe-power')).toMatchObject({ shortfall: true }); // nothing supplies PoE
    const after = planChecks(s.plan(['c4k', 4], ['instant', 1]));
    expect(after.find((c) => c.id === 'poe-power')).toMatchObject({
      verdict: 'ok',
      text: 'Devices draw up to 32 W of the 40 W supplied.',
    });
  });
});

describe('the recording storage check', () => {
  const bays = (n: number) => ({ metrics: [metric('nvr_drive_bays', n)] });
  const BAYS = nvr('unvr', 30000, [60, 30, 18], bays(4));
  const drive: Spec = { slug: 'uacc-hdd-s-4tb', category: 'accessories', cents: 16500, d: {} };
  const storage = (specs: Spec[], ...items: [string, number][]) =>
    planChecks(setup(specs).plan(...items)).find((c) => c.id === 'nvr-storage');

  it('warns, and no worse, of cameras on an NVR with no drives', () => {
    expect(storage([BAYS, cam('c4k', 8.3)], ['unvr', 1], ['c4k', 2])).toMatchObject({
      verdict: 'warn',
      text: 'No storage in the plan for unvr, so nothing is recorded there.',
    });
  });

  it('is satisfied by a drive in the plan, or storage built in', () => {
    expect(storage([BAYS, cam('c4k', 8.3), drive], ['unvr', 1], ['c4k', 2], ['uacc-hdd-s-4tb', 1])).toBeUndefined();
    const builtIn = nvr('key', 20000, [60, 30, 18], { metrics: [metric('nvr_storage_tb', 1)] });
    expect(storage([builtIn, cam('c4k', 8.3)], ['key', 1], ['c4k', 2])).toBeUndefined();
  });

  it('counts the drive a kit comes with', () => {
    const kit = nvr('unvr-instant-kit', 70000, [15, 8, 6], bays(1));
    expect(storage([kit, cam('c4k', 8.3)], ['unvr-instant-kit', 1], ['c4k', 2])).toBeUndefined();
  });

  it('says nothing without cameras, or of an NVR whose storage is unknown', () => {
    expect(storage([BAYS], ['unvr', 1])).toBeUndefined();
    expect(storage([UNVR, cam('c4k', 8.3)], ['unvr', 1], ['c4k', 2])).toBeUndefined();
  });

  it("still warns when the cameras' resolution is unknown", () => {
    expect(storage([BAYS, cam('mystery', null)], ['unvr', 1], ['mystery', 1])).toMatchObject({ verdict: 'warn' });
  });
});

describe('the drive workload check', () => {
  const BAYS = nvr('unvr', 30000, [60, 30, 18], { metrics: [metric('nvr_drive_bays', 4)] });
  const rated = (slug: string, tbYear?: number): Spec => ({
    slug,
    category: 'accessories',
    cents: 16500,
    d: { metrics: tbYear ? [metric('drive_workload_tb_year', tbYear, 'TB/year')] : [] },
  });
  const basic = rated('uacc-hdd-s-4tb', 180);
  const enterprise = rated('uacc-hdd-e-16tb', 550);
  const workload = (specs: Spec[], ...items: [string, number][]) =>
    planChecks(setup(specs).plan(...items)).find((c) => c.id === 'nvr-workload');

  // Eight 4K cameras at 65 GB a day write about 190 TB a year.
  it('warns when each drive would be written more than it is rated for: a mirror takes all of it', () => {
    expect(workload([BAYS, cam('c4k', 8.3), basic], ['unvr', 1], ['c4k', 8], ['uacc-hdd-s-4tb', 2])).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining(
        'unvr: its cameras would write about 190 TB a year to each drive (RAID 1), more than the 180 TB a year its drives are rated for.',
      ),
    });
  });

  it('spreads the writes over the drives of a RAID 5', () => {
    expect(workload([BAYS, cam('c4k', 8.3), basic], ['unvr', 1], ['c4k', 8], ['uacc-hdd-s-4tb', 4])).toBeUndefined(); // 190 / 3 = 63
  });

  it('says nothing of drives rated for the load, or that state no rating', () => {
    expect(
      workload([BAYS, cam('c4k', 8.3), enterprise], ['unvr', 1], ['c4k', 8], ['uacc-hdd-e-16tb', 2]),
    ).toBeUndefined();
    expect(
      workload([BAYS, cam('c4k', 8.3), rated('uacc-hdd-s-1tb')], ['unvr', 1], ['c4k', 8], ['uacc-hdd-s-1tb', 2]),
    ).toBeUndefined();
  });

  it('judges a mix of drives by the lowest rating', () => {
    expect(
      workload(
        [BAYS, cam('c4k', 8.3), basic, enterprise],
        ['unvr', 1],
        ['c4k', 8],
        ['uacc-hdd-e-16tb', 1],
        ['uacc-hdd-s-4tb', 1],
      ),
    ).toMatchObject({ verdict: 'warn' });
  });
});

describe('the days of footage check', () => {
  const BAYS = nvr('unvr', 30000, [60, 30, 18], { metrics: [metric('nvr_drive_bays', 4)] });
  const drive = (tb: number): Spec => ({ slug: `uacc-hdd-e-${tb}tb`, category: 'accessories', cents: 16500, d: {} });
  const C4K = cam('c4k', 8.3);
  const retention = (keepDays: number | undefined, specs: Spec[], ...items: [string, number][]) =>
    planChecks(setup(specs).plan(...items), {}, {}, undefined, keepDays).find((c) => c.id === 'nvr-retention');

  // Four 4K cameras at 65 GB a day write 0.26 TB a day. Four 4 TB drives in RAID 5 hold 12 TB of it: 46 days.
  const four = (tb: number): [string, number][] => [
    ['unvr', 1],
    ['c4k', 4],
    [`uacc-hdd-e-${tb}tb`, 4],
  ];

  it('is there only when the plan has a target, and cameras on an NVR', () => {
    expect(retention(undefined, [BAYS, C4K, drive(4)], ...four(4))).toBeUndefined();
    expect(retention(30, [BAYS, drive(4)], ['unvr', 1], ['uacc-hdd-e-4tb', 4])).toBeUndefined();
    expect(retention(30, [C4K], ['c4k', 4])).toBeUndefined();
  });

  it('passes when the storage holds that many days', () => {
    expect(retention(46, [BAYS, C4K, drive(4)], ...four(4))).toMatchObject({
      verdict: 'ok',
      text: 'The storage holds about 46 days, enough for the 46 days you want. That is with Super Encoding on; without it, footage may last only half as long.',
    });
  });

  it('warns when it is short, and says which drives would do', () => {
    expect(retention(60, [BAYS, C4K, drive(4)], ...four(4))).toMatchObject({
      verdict: 'warn',
      text: 'unvr holds about 46 days, short of the 60 days you want. 4 × 10 TB drives would hold about 115 days. That is with Super Encoding on; without it, footage may last only half as long.',
    });
    expect(retention(60, [BAYS, C4K], ['unvr', 1], ['c4k', 4])).toMatchObject({
      verdict: 'warn',
      text: 'unvr has no storage, short of the 60 days you want. 4 × 10 TB drives would hold about 115 days. That is with Super Encoding on; without it, footage may last only half as long.',
    });
  });

  it('never rounds a shortfall up to the target', () => {
    // 46.15 days, which a target of 47 is just out of reach of.
    expect(retention(47, [BAYS, C4K, drive(4)], ...four(4))?.text).toContain(
      'holds about 46 days, short of the 47 days',
    );
  });

  it('says when no drives would do', () => {
    expect(retention(365, [BAYS, C4K, drive(4)], ...four(4))?.text).toContain(
      'Even 4 × 24 TB drives would hold less than that.',
    );
  });

  it('suggests no drives for an NVR that has no bays', () => {
    const builtIn = nvr('key', 20000, [60, 30, 18], { metrics: [metric('nvr_storage_tb', 1)] });
    expect(retention(30, [builtIn, C4K], ['key', 1], ['c4k', 4])?.text).toBe(
      'key holds about 3.8 days, short of the 30 days you want. That is with Super Encoding on; without it, footage may last only half as long.',
    );
  });

  it("can't tell with cameras of unknown resolution, or an NVR whose storage is unknown", () => {
    expect(retention(46, [BAYS, C4K, cam('mystery', null), drive(4)], ...four(4), ['mystery', 1])).toMatchObject({
      verdict: 'unknown',
      text: expect.stringContaining('not counting cameras of unknown resolution'),
    });
    expect(retention(30, [UNVR, C4K], ['unvr', 1], ['c4k', 4])).toMatchObject({ verdict: 'unknown' });
    // A shortfall is one whatever the others add.
    expect(retention(60, [BAYS, C4K, cam('mystery', null), drive(4)], ...four(4), ['mystery', 1])).toMatchObject({
      verdict: 'warn',
    });
  });
});
