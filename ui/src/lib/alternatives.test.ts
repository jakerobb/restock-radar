import type { Derived, Metric, Product, Radio } from '../api/types';
import { derived, port, product, variant } from '../test/fixtures';
import { alternativeKind, findAlternatives, isComparable, requirementsFor } from './alternatives';
import { summarizePrice, type CatalogRow } from './catalog';

const metric = (name: string, value: number): Metric => ({ name, value, unit: '', at_least: false, raw: '' });
const radio = (band: string): Radio => ({
  band,
  tech: 'wifi',
  antenna_gain_dbi: null,
  tx_power_dbm: null,
  streams: null,
  max_rate_mbps: null,
});

/** A product as the catalog has it, at a price in dollars, in stock unless said. */
function row(
  slug: string,
  dollars: number | null,
  p: Partial<Product>,
  d: Partial<Derived> | null,
  status = 'Available',
) {
  const made = product({
    slug,
    title: slug,
    ...p,
    variants: [variant({ status, price_cents: dollars === null ? null : dollars * 100 })],
  });
  const r: CatalogRow = { product: made, derived: d && derived({ slug, ...d }), price: summarizePrice(made) };
  return r;
}

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };

/** A PoE+ gigabit switch with so many ports, a budget in watts, and SFP+ uplinks unless told otherwise. */
const poeSwitch = (slug: string, dollars: number, ports: number, watts: number, status?: string, uplink = 10000) =>
  row(
    slug,
    dollars,
    { type: 'Switches', category: 'switching-professional' },
    {
      known,
      ports: [
        port({ count: ports, poe_class: 'PoE+', poe_direction: 'out' }),
        port({ count: 2, media: 'sfp+', max_speed_mbps: uplink }),
      ],
      metrics: [metric('poe_budget_w', watts)],
      rack: { mountable: true, units: 1, full_depth: false },
    },
    status,
  );

const ap = (slug: string, dollars: number, category: string, bands: string[], coverage: number) =>
  row(
    slug,
    dollars,
    { type: 'WiFi', category },
    { known, radios: bands.map(radio), metrics: [metric('wifi_generation', 7), metric('coverage_m2', coverage)] },
  );

const camera = (slug: string, dollars: number, metrics: Metric[]) =>
  row(slug, dollars, { type: 'Cameras & Security', category: 'physical-security-bullet' }, { known, metrics });

const slugs = (of: CatalogRow, among: CatalogRow[]) =>
  findAlternatives(of, [of, ...among]).map((a) => a.row.product.slug);

describe('alternativeKind', () => {
  it('tells apart the kinds it can compare, and none for the rest', () => {
    expect(alternativeKind(poeSwitch('a', 1, 8, 60))).toBe('switch');
    expect(alternativeKind(ap('a', 1, 'wifi-flagship', ['5 GHz'], 100))).toBe('ap');
    expect(alternativeKind(camera('a', 1, [metric('camera_megapixels', 8)]))).toBe('camera');
    expect(alternativeKind(row('a', 1, {}, { metrics: [metric('nvr_cameras_4k', 18)] }))).toBe('nvr');
    // A gateway that records is a gateway, and one filed as an accessory is one too.
    const gateway = { metrics: [metric('nvr_cameras_4k', 5), metric('ids_ips_throughput_mbps', 1000)] };
    expect(alternativeKind(row('a', 1, { type: 'Accessories' }, gateway))).toBe('gateway');
    expect(alternativeKind(row('cable', 1, { type: 'Accessories' }, {}))).toBeNull();
    expect(alternativeKind(row('new', 1, { type: 'Switches' }, null))).toBeNull();
  });
});

describe('requirementsFor', () => {
  it('asks three quarters of the numbers, and the rest as it is', () => {
    expect(requirementsFor(poeSwitch('a', 1, 24, 400))).toEqual([
      [
        { kind: 'port', minSpeedMbps: 1000, minCount: 20 },
        { kind: 'port', minSpeedMbps: 10000 },
        { kind: 'port', poeClass: 'PoE+', poeDirection: 'out', minCount: 18 },
        { kind: 'metric', name: 'poe_budget_w', min: 300 },
        { kind: 'rack' },
      ],
    ]);
  });

  it('asks nothing when the product states nothing to go by', () => {
    const unread = row('a', 1, { type: 'Switches' }, {});
    expect(requirementsFor(unread)).toEqual([]);
    expect(isComparable(unread.product, unread.derived)).toBe(false);
    expect(isComparable(unread.product, undefined)).toBe(false);
  });
});

describe('findAlternatives', () => {
  it('offers only what costs less for a product in stock, cheapest first', () => {
    const own = poeSwitch('own', 700, 24, 400);
    expect(
      slugs(own, [
        poeSwitch('cheaper', 600, 24, 400),
        poeSwitch('cheapest', 500, 24, 350),
        poeSwitch('dearer', 800, 24, 400),
        poeSwitch('sold-out', 400, 24, 400, 'SoldOut'),
      ]),
    ).toEqual(['cheapest', 'cheaper']);
  });

  it('offers what is in stock, up to twice the price, for a product that is sold out', () => {
    const own = poeSwitch('own', 700, 24, 400, 'SoldOut');
    expect(
      slugs(own, [
        poeSwitch('dearer', 900, 24, 400),
        poeSwitch('twice', 1400, 48, 700),
        poeSwitch('too-dear', 1500, 48, 700),
        poeSwitch('cheaper', 600, 24, 400),
      ]),
    ).toEqual(['cheaper', 'dearer', 'twice']);
  });

  it('leaves out what falls short', () => {
    const own = poeSwitch('own', 700, 24, 400);
    expect(
      slugs(own, [
        poeSwitch('few-ports', 600, 16, 400),
        poeSwitch('low-budget', 600, 24, 200),
        poeSwitch('slow-uplink', 600, 24, 400, undefined, 1000),
      ]),
    ).toEqual([]);
  });

  it('offers what meets the requirements however little it costs', () => {
    expect(slugs(poeSwitch('own', 700, 24, 400), [poeSwitch('bargain', 90, 24, 400)])).toEqual(['bargain']);
  });

  it("doesn't offer one whose specs don't settle a requirement", () => {
    const own = poeSwitch('own', 700, 24, 400);
    const vague = poeSwitch('vague', 600, 24, 400);
    vague.derived!.known = { ...known, ports: false };
    expect(slugs(own, [vague])).toEqual([]);
  });

  it('keeps to the region, and offers what it can price against nothing when the product shows no price', () => {
    const own = poeSwitch('own', 700, 24, 400, 'SoldOut');
    const elsewhere = poeSwitch('elsewhere', 700, 24, 400);
    elsewhere.product.region = 'uk';
    expect(slugs(own, [elsewhere])).toEqual([]);

    const unpriced = { ...own, price: { ...own.price, cents: null } };
    const [found] = findAlternatives(unpriced, [poeSwitch('any', 5000, 24, 400)]);
    expect(found).toMatchObject({ centsMore: null });
  });

  it('keeps an access point where it goes, with every band', () => {
    const own = ap('own', 300, 'wifi-flagship', ['5 GHz', '6 GHz'], 160);
    expect(
      slugs(own, [
        ap('ceiling', 200, 'wifi-enterprise', ['5 GHz', '6 GHz'], 140),
        ap('wall', 200, 'wifi-wall', ['5 GHz', '6 GHz'], 160),
        ap('outdoor', 200, 'wifi-outdoor', ['5 GHz', '6 GHz'], 160),
        ap('no-6ghz', 200, 'wifi-flagship', ['5 GHz'], 160),
        ap('small', 200, 'wifi-flagship', ['5 GHz', '6 GHz'], 100),
      ]),
    ).toEqual(['ceiling']);
  });

  it('keeps a camera of several sensors to others of as many', () => {
    const own = camera('own', 700, [metric('camera_megapixels', 8), metric('camera_sensors', 4)]);
    expect(
      slugs(own, [
        camera('one-sensor', 500, [metric('camera_megapixels', 8)]),
        camera('four-sensors', 600, [metric('camera_megapixels', 8), metric('camera_sensors', 4)]),
      ]),
    ).toEqual(['four-sensors']);
  });

  it("shows an access point's uplink and streams, and its cooling where that is known", () => {
    const made = (slug: string, dollars: number, uplink: number, fan: number | null) => {
      const r = ap(slug, dollars, 'wifi-flagship', ['5 GHz', '6 GHz'], 140);
      r.derived!.radios.forEach((x) => (x.streams = 2));
      r.derived!.ports = [port({ count: 1, max_speed_mbps: uplink })];
      r.derived!.metrics.push(...(fan === null ? [] : [metric('fan', fan)]));
      return r;
    };
    const own = made('xg', 219, 10000, 0);
    expect(findAlternatives(own, [made('pro', 208, 2500, 1)])[0]).toMatchObject({
      centsMore: -1100,
      differences: [
        { label: 'Uplink', value: '2.5 GbE', than: '10 GbE' },
        { label: 'Cooling', value: 'fan', than: 'fanless' },
      ],
      same: ['Wi-Fi generation', 'Bands', 'Spatial streams'],
    });
    // Nothing is said of a fan nobody has said anything about.
    expect(findAlternatives(own, [made('pro', 208, 10000, null)])[0]!.differences).toEqual([]);
  });

  describe('for a gateway', () => {
    const gateway = (
      slug: string,
      dollars: number,
      ids: number,
      more: { wifi?: boolean; cameras?: number; apps?: string[] } = {},
    ) =>
      row(
        slug,
        dollars,
        { type: 'Gateways' },
        {
          known,
          ports: [port({ count: 4, max_speed_mbps: 2500 })],
          radios: more.wifi ? [radio('5 GHz')] : [],
          metrics: [
            metric('ids_ips_throughput_mbps', ids),
            ...(more.wifi ? [metric('wifi_generation', 7)] : []),
            ...(more.cameras ? [metric('nvr_cameras_4k', more.cameras)] : []),
            ...(more.apps ?? []).map((a) => metric(`app_${a}`, 1)),
          ],
        },
      );
    const own = gateway('own', 579, 5000, { wifi: true, cameras: 5, apps: ['network', 'protect'] });

    it('takes any one of its jobs for a reason to be looking at it, those that do most of them first', () => {
      expect(
        slugs(own, [
          gateway('none-of-them', 100, 1000, { apps: ['network'] }),
          gateway('wifi-only', 199, 2300, { wifi: true, apps: ['network'] }),
          gateway('fast-only', 279, 5000),
          gateway('fast-and-records', 300, 8000, { cameras: 5 }),
        ]),
      ).toEqual(['fast-and-records', 'wifi-only', 'fast-only']);
    });

    it('says what it does without', () => {
      const [found] = findAlternatives(own, [gateway('fast-only', 279, 5000)]);
      expect(found!.differences).toEqual([
        { label: 'Wi-Fi', value: 'none', than: 'Wi-Fi 7' },
        { label: '4K cameras', value: 'none', than: '5' },
        { label: 'Runs', value: 'none', than: 'Network/Protect' },
      ]);
    });

    it("doesn't say it does without what its specs don't settle", () => {
      const vague = gateway('vague', 279, 5000);
      vague.derived!.known = { ...known, ports: false };
      expect(findAlternatives(own, [vague])[0]!.differences).toEqual([]);
    });
  });

  it('counts ports faster than a gigabit, which leave the fastest port the same', () => {
    const own = poeSwitch('own', 700, 24, 400);
    const some = poeSwitch('some-2.5g', 600, 16, 400);
    some.derived!.ports.push(port({ count: 8, max_speed_mbps: 2500, poe_class: 'PoE++', poe_direction: 'out' }));
    expect(findAlternatives(own, [some])[0]!.differences).toEqual([
      { label: '2.5 GbE+ ports', value: '10', than: '2' },
    ]);
  });

  it('says where the main numbers differ, and by how much the price does', () => {
    const [found] = findAlternatives(poeSwitch('own', 700, 24, 400), [poeSwitch('other', 600, 22, 350)]);
    expect(found).toMatchObject({
      centsMore: -10000,
      differences: [
        { label: 'Data ports', value: '24', than: '26' },
        { label: 'PoE out ports', value: '22', than: '24' },
        { label: 'PoE budget', value: '350 W', than: '400 W' },
      ],
    });
    const [same] = findAlternatives(poeSwitch('own', 700, 24, 400), [poeSwitch('twin', 600, 24, 400)]);
    expect(same!.differences).toEqual([]);
  });
});
