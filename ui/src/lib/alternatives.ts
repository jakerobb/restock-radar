import type { Derived, Port, Product } from '../api/types';
import { columnById, summarizePrice, type CatalogRow } from './catalog';
import { AP_CATEGORIES, isCamera } from './deviceFinder';
import { isNvr } from './nvrChecks';
import { judge, POE_CLASSES, type Requirement } from './requirements';
import { isGatewayProduct } from './roles';

/** The kinds of product whose specs say enough to tell what could stand in for one. */
export type AlternativeKind = 'switch' | 'gateway' | 'ap' | 'camera' | 'nvr';

/** How much of a number an alternative must have: a 90 W switch is near enough to a 120 W one, a 60 W one isn't. */
const ENOUGH = 0.75;

/** What kind of product it is, as far as finding alternatives goes; null for one whose specs give nothing to go by (a cable, a mount). */
export function alternativeKind(row: CatalogRow): AlternativeKind | null {
  const { product, derived } = row;
  if (!derived) {
    return null;
  }
  // Before the NVRs, since many gateways record too.
  if (isGatewayProduct(product, derived)) {
    return 'gateway';
  }
  if (product.type === 'Switches') {
    return 'switch';
  }
  if (AP_CATEGORIES.has(product.category)) {
    return 'ap';
  }
  if (isNvr(derived)) {
    return 'nvr';
  }
  return isCamera(row) ? 'camera' : null;
}

const metricOf = (d: Derived, name: string): number | null => {
  const v = d.metrics.find((m) => m.name === name)?.value;
  return typeof v === 'number' && v > 0 ? v : null;
};

/** At least three quarters of a number the product states; nothing when it states none. */
const near = (d: Derived, name: string): Requirement[] => {
  const v = metricOf(d, name);
  return v === null ? [] : [{ kind: 'metric', name, min: v * ENOUGH }];
};

const countOf = (ports: Port[]) => ports.reduce((n, p) => n + p.count, 0);
const enoughOf = (n: number) => Math.max(1, Math.ceil(n * ENOUGH));

/** The value the most ports share; undefined with no ports. */
function commonest<T>(ports: Port[], of: (p: Port) => T): T | undefined {
  const counts = new Map<T, number>();
  for (const p of ports) {
    counts.set(of(p), (counts.get(of(p)) ?? 0) + p.count);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** The ports: nearly as many at the speed most of them run, one as fast as its fastest and, where it gives PoE, nearly as many of that class. */
function portRequirements(d: Derived): Requirement[] {
  const data = d.known.ports ? d.ports.filter((p) => p.role === 'data' && p.max_speed_mbps > 0) : [];
  const speed = commonest(data, (p) => p.max_speed_mbps);
  if (speed === undefined) {
    return [];
  }
  const out: Requirement[] = [
    { kind: 'port', minSpeedMbps: speed, minCount: enoughOf(countOf(data.filter((p) => p.max_speed_mbps >= speed))) },
  ];
  const fastest = Math.max(...data.map((p) => p.max_speed_mbps));
  if (fastest > speed) {
    out.push({ kind: 'port', minSpeedMbps: fastest });
  }
  out.push(...poeRequirements(d));
  return out;
}

/** The Wi-Fi: every band it has, its generation, and nearly its coverage. */
function wifiRequirements(d: Derived): Requirement[] {
  const bands = new Set(d.radios.filter((r) => r.tech === 'wifi').map((r) => r.band));
  const generation = metricOf(d, 'wifi_generation');
  return [
    ...[...bands].map((band): Requirement => ({ kind: 'radio', band })),
    ...(generation === null ? [] : [{ kind: 'metric', name: 'wifi_generation', min: generation } as const]),
    ...near(d, 'coverage_m2'),
  ];
}

/** The PoE it gives: nearly as many ports of the class most of them have. */
function poeRequirements(d: Derived): Requirement[] {
  const poe = d.known.ports ? d.ports.filter((p) => p.role === 'data' && p.poe_class && p.poe_direction === 'out') : [];
  const poeClass = commonest(poe, (p) => p.poe_class);
  if (poeClass === undefined) {
    return [];
  }
  const rank = (c: string) => (POE_CLASSES as readonly string[]).indexOf(c);
  const asGood = poe.filter((p) => rank(p.poe_class) >= rank(poeClass));
  return [{ kind: 'port', poeClass, poeDirection: 'out', minCount: enoughOf(countOf(asGood)) }];
}

/** The cameras it records. One class of camera says how big an NVR is; the others follow from it. */
const cameraRequirements = (d: Derived): Requirement[] =>
  ['nvr_cameras_4k', 'nvr_cameras_2k', 'nvr_cameras_hd'].flatMap((n) => near(d, n)).slice(0, 1);

/**
 * What a product offers, as requirements another must meet to stand in for it: its main numbers, loosened a little (see
 * ENOUGH), and what can't be traded (a radio's band, the applications it runs, going in a rack). They come in sets, and
 * meeting all of any one set is enough. Most products have a single set. A gateway does several jobs, and which of them
 * somebody is after can't be told, so each is a set of its own: inspecting traffic, Wi-Fi, PoE, recording cameras. What
 * an alternative does without is said, not held against it. Empty for a product there is nothing to go by.
 */
export function requirementsFor(row: CatalogRow): Requirement[][] {
  const kind = alternativeKind(row);
  const d = row.derived;
  if (!kind || !d) {
    return [];
  }
  const rack: Requirement[] = d.known.rack && d.rack.mountable ? [{ kind: 'rack' }] : [];
  const apps = d.metrics
    .filter((m) => m.name.startsWith('app_') && m.value > 0)
    .map((m): Requirement => ({ kind: 'metric', name: m.name, min: 1 }));
  const sets = (): Requirement[][] => {
    switch (kind) {
      case 'switch':
        return [[...portRequirements(d), ...near(d, 'poe_budget_w'), ...rack]];
      case 'gateway':
        return [near(d, 'ids_ips_throughput_mbps'), wifiRequirements(d), poeRequirements(d), cameraRequirements(d)];
      case 'ap':
        return [wifiRequirements(d)];
      case 'nvr':
        return [[...cameraRequirements(d), ...near(d, 'nvr_drive_bays'), ...apps, ...rack]];
      case 'camera':
        return [[...near(d, 'camera_megapixels'), ...near(d, 'camera_sensors')]];
    }
  };
  return sets().filter((reqs) => reqs.length > 0);
}

/** Whether a product's specs say enough to look for alternatives, before the rest of the catalog's are read. */
export const isComparable = (product: Product, derived: Derived | null | undefined): boolean =>
  !!derived && requirementsFor({ product, derived, price: summarizePrice(product) }).length > 0;

/**
 * The most an alternative to something sold out may cost, as a multiple of its price. There is no least: whether something
 * far cheaper would do depends on why somebody is looking at the product, which can't be told.
 */
const MAX_PRICE = 2;

/** Where an access point goes, or what a camera is shaped like: what no number says, but no alternative may change. */
function placeOf(row: CatalogRow, kind: AlternativeKind): string {
  const { category } = row.product;
  if (kind === 'camera') {
    return category;
  }
  return kind === 'ap' && (category === 'wifi-outdoor' || category === 'wifi-wall') ? category : '';
}

/** Something shown of an alternative where it differs from the product. Null is not known; "none" is an answer. */
interface Fact {
  label: string;
  value: (r: CatalogRow) => string | null;
}

const NONE = 'none';

const column = (id: string, label?: string): Fact => {
  const c = columnById(id)!;
  return {
    label: label ?? c.label,
    value: (r) => {
      const v = c.value(r);
      return v === null ? null : c.format(v, r);
    },
  };
};

const count = (label: string, name: string, format: (v: number) => string = String): Fact => ({
  label,
  value: (r) => {
    const v = r.derived ? metricOf(r.derived, name) : null;
    return v === null ? null : format(v);
  },
});

/** The same, for what a specification leaves out when the product has none of it: no Wi-Fi, say, on a gateway whose ports are known. */
const orNone = (f: Fact): Fact => ({
  label: f.label,
  value: (r) => f.value(r) ?? (r.derived?.known.ports ? NONE : null),
});

/** Ports faster than a gigabit, which a switch can have some of without being faster at its fastest. */
const MULTIGIG_PORTS: Fact = {
  label: '2.5 GbE+ ports',
  value: (r) =>
    r.derived?.known.ports
      ? String(countOf(r.derived.ports.filter((p) => p.role === 'data' && p.max_speed_mbps >= 2500)))
      : null,
};

/** "3 × PoE+++ and 1 × PoE+": the ports that give power, the most able first. */
const POE_OUT: Fact = {
  label: 'PoE out',
  value: (r) => {
    if (!r.derived?.known.ports) {
      return null;
    }
    const out = r.derived.ports.filter((p) => p.role === 'data' && p.poe_direction === 'out');
    const classes = [...POE_CLASSES].reverse().flatMap((c) => {
      const n = countOf(out.filter((p) => p.poe_class === c));
      return n > 0 ? [`${n} × ${c}`] : [];
    });
    return classes.join(' and ') || NONE;
  },
};

const CAMERAS_4K = count('4K cameras', 'nvr_cameras_4k');
const WIFI = count('Wi-Fi', 'wifi_generation', (v) => `Wi-Fi ${v}`);

const APPS: Fact = {
  label: 'Runs',
  value: (r) =>
    ['Network', 'Protect', 'Access', 'Talk']
      .filter((a) => r.derived && metricOf(r.derived, `app_${a.toLowerCase()}`) !== null)
      .join('/') || null,
};

const RACK: Fact = {
  label: 'Rack-mount',
  value: (r) => (r.derived?.known.rack ? (r.derived.rack.mountable ? 'yes' : 'no') : null),
};

/** The store hardly ever says, so mostly this is known from an override. */
const COOLING: Fact = {
  label: 'Cooling',
  value: (r) => {
    const fan = r.derived?.metrics.find((m) => m.name === 'fan');
    return fan ? (fan.value > 0 ? 'fan' : 'fanless') : null;
  },
};

const wifiRadios = (r: CatalogRow) => r.derived?.radios.filter((x) => x.tech === 'wifi') ?? [];

/** "2.4/5/6 GHz". */
const BANDS: Fact = {
  label: 'Bands',
  value: (r) => {
    const bands = ['2.4', '5', '6'].filter((b) => wifiRadios(r).some((x) => x.band === `${b} GHz`));
    return bands.length > 0 ? `${bands.join('/')} GHz` : null;
  },
};

const STREAMS: Fact = {
  label: 'Spatial streams',
  value: (r) => {
    const streams = wifiRadios(r).map((x) => x.streams);
    return streams.length > 0 && streams.every((n) => n !== null)
      ? String(streams.reduce<number>((n, x) => n + x!, 0))
      : null;
  },
};

function factsOf(kind: AlternativeKind, region: string): Fact[] {
  const coverage = column(region === 'us' ? 'coverage_sqft' : 'coverage_m2', 'Coverage area');
  switch (kind) {
    case 'switch':
      return [
        column('ports'),
        MULTIGIG_PORTS,
        ...['fastest_port', 'poe_out_ports', 'poe_budget_w', 'rack_u'].map((id) => column(id)),
        COOLING,
      ];
    case 'gateway':
      return [
        column('ids_ips_throughput_mbps'),
        orNone(WIFI),
        column('ports'),
        column('fastest_port'),
        POE_OUT,
        orNone(CAMERAS_4K),
        orNone(APPS),
        RACK,
        COOLING,
      ];
    case 'ap':
      return [column('wifi_generation'), BANDS, STREAMS, coverage, column('fastest_port', 'Uplink'), COOLING];
    case 'camera':
      return [count('Resolution', 'camera_megapixels', (v) => `${v} MP`), count('Sensors', 'camera_sensors')];
    case 'nvr':
      return [CAMERAS_4K, count('Drive bays', 'nvr_drive_bays'), COOLING];
  }
}

/** One thing in which an alternative differs from the product: "PoE budget", "120 W", and the product's "150 W". */
export interface Difference {
  label: string;
  value: string;
  /** The product's own; null when it doesn't state one. */
  than: string | null;
}

export interface Alternative {
  row: CatalogRow;
  /** Its price less the product's, in cents; null when either shows none. */
  centsMore: number | null;
  /** Where its main specs aren't the product's; empty when they are all the same. */
  differences: Difference[];
  /** The labels of the main specs that both state and share, so that "no difference" can say in what. */
  same: string[];
}

/**
 * What could be bought now in place of a product: those of its kind and region that meet a set of its requirements (see
 * requirementsFor). For a product in stock that is only what costs less, and otherwise what costs up to twice as much. The
 * ones meeting the most sets come first, then the cheapest. One whose specs leave a requirement unsettled doesn't meet it.
 */
export function findAlternatives(row: CatalogRow, rows: CatalogRow[]): Alternative[] {
  const kind = alternativeKind(row);
  const sets = requirementsFor(row);
  if (!kind || sets.length === 0) {
    return [];
  }
  const own = row.price.cents;
  const inStock = row.price.stock === 'in';
  const affordable = (cents: number | null) =>
    own === null ? !inStock : cents !== null && (inStock ? cents < own : cents <= own * MAX_PRICE);
  const facts = factsOf(kind, row.product.region);
  return rows
    .filter(
      (r) =>
        r.product.region === row.product.region &&
        r.product.slug !== row.product.slug &&
        r.price.stock === 'in' &&
        affordable(r.price.cents) &&
        alternativeKind(r) === kind &&
        placeOf(r, kind) === placeOf(row, kind),
    )
    .map((r) => ({ r, met: sets.filter((reqs) => judge(reqs, r.derived).verdict === 'match').length }))
    .filter(({ met }) => met > 0)
    .sort(
      (a, b) =>
        b.met - a.met ||
        (a.r.price.cents ?? Infinity) - (b.r.price.cents ?? Infinity) ||
        a.r.product.title.localeCompare(b.r.product.title),
    )
    .map(({ r }) => {
      const pairs = facts.map((f) => ({ label: f.label, value: f.value(r), than: f.value(row) }));
      return {
        row: r,
        centsMore: own === null || r.price.cents === null ? null : r.price.cents - own,
        differences: pairs.flatMap(({ label, value, than }) =>
          value === null || value === than ? [] : [{ label, value, than }],
        ),
        same: pairs.flatMap(({ label, value, than }) =>
          value !== null && value !== NONE && value === than ? [label] : [],
        ),
      };
    });
}
