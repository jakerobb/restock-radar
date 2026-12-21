import type { Derived, Port, Product } from '../api/types';
import { columnById, summarizePrice, type CatalogRow, type Column } from './catalog';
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
  const poe = data.filter((p) => p.poe_class !== '' && p.poe_direction === 'out');
  const poeClass = commonest(poe, (p) => p.poe_class);
  if (poeClass !== undefined) {
    const rank = (c: string) => (POE_CLASSES as readonly string[]).indexOf(c);
    const asGood = poe.filter((p) => rank(p.poe_class) >= rank(poeClass));
    out.push({ kind: 'port', poeClass, poeDirection: 'out', minCount: enoughOf(countOf(asGood)) });
  }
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

/**
 * What a product offers, as requirements another must meet to stand in for it: its main numbers, loosened a little (see
 * ENOUGH), and what can't be traded (a radio's band, the applications it runs, going in a rack). Empty for a product there is nothing to go by.
 */
export function requirementsFor(row: CatalogRow): Requirement[] {
  const kind = alternativeKind(row);
  const d = row.derived;
  if (!kind || !d) {
    return [];
  }
  const rack: Requirement[] = d.known.rack && d.rack.mountable ? [{ kind: 'rack' }] : [];
  const apps = d.metrics
    .filter((m) => m.name.startsWith('app_') && m.value > 0)
    .map((m): Requirement => ({ kind: 'metric', name: m.name, min: 1 }));
  // One class of camera says how big an NVR is; the others follow from it.
  const cameras = ['nvr_cameras_4k', 'nvr_cameras_2k', 'nvr_cameras_hd'].flatMap((n) => near(d, n)).slice(0, 1);
  switch (kind) {
    case 'switch':
      return [...portRequirements(d), ...near(d, 'poe_budget_w'), ...rack];
    case 'gateway':
      return [
        ...near(d, 'ids_ips_throughput_mbps'),
        ...portRequirements(d),
        ...wifiRequirements(d),
        ...cameras,
        ...apps,
        ...rack,
      ];
    case 'ap':
      return wifiRequirements(d);
    case 'nvr':
      return [...cameras, ...near(d, 'nvr_drive_bays'), ...apps, ...rack];
    case 'camera':
      return [...near(d, 'camera_megapixels'), ...near(d, 'camera_sensors')];
  }
}

/** Whether a product's specs say enough to look for alternatives, before the rest of the catalog's are read. */
export const isComparable = (product: Product, derived: Derived | null | undefined): boolean =>
  !!derived && requirementsFor({ product, derived, price: summarizePrice(product) }).length > 0;

/**
 * What an alternative may cost, as a multiple of the product's price. Specs don't say everything (a camera's lens, a
 * switch's build), and something at a fifth of the price or five times it is another class of product whatever they say.
 */
const MIN_PRICE = 0.5;
const MAX_PRICE = 2;

/** Where an access point goes, or what a camera is shaped like: what no number says, but no alternative may change. */
function placeOf(row: CatalogRow, kind: AlternativeKind): string {
  const { category } = row.product;
  if (kind === 'camera') {
    return category;
  }
  return kind === 'ap' && (category === 'wifi-outdoor' || category === 'wifi-wall') ? category : '';
}

/** A number shown for a product and its alternatives, where they differ. */
type Fact = Pick<Column, 'label' | 'value' | 'format'>;

const column = (id: string): Fact => columnById(id)!;
const count = (label: string, name: string): Fact => ({
  label,
  value: (r) => (r.derived ? metricOf(r.derived, name) : null),
  format: String,
});

/** Ports faster than a gigabit, which a switch can have some of without being faster at its fastest. */
const MULTIGIG_PORTS: Fact = {
  label: '2.5 GbE+ ports',
  value: (r) =>
    r.derived?.known.ports
      ? countOf(r.derived.ports.filter((p) => p.role === 'data' && p.max_speed_mbps >= 2500))
      : null,
  format: String,
};

const CAMERAS_4K = count('4K cameras', 'nvr_cameras_4k');

function factsOf(kind: AlternativeKind, region: string): Fact[] {
  switch (kind) {
    case 'switch':
      return [
        column('ports'),
        MULTIGIG_PORTS,
        ...['fastest_port', 'poe_out_ports', 'poe_budget_w', 'rack_u'].map(column),
      ];
    case 'gateway':
      return [...['ids_ips_throughput_mbps', 'ports', 'fastest_port', 'wifi_generation'].map(column), CAMERAS_4K];
    case 'ap': {
      const area = region === 'us' ? column('coverage_sqft') : column('coverage_m2');
      return [column('wifi_generation'), { ...area, label: 'Coverage area' }];
    }
    case 'camera':
      return [{ ...count('Resolution', 'camera_megapixels'), format: (v) => `${v} MP` }];
    case 'nvr':
      return [CAMERAS_4K, count('Drive bays', 'nvr_drive_bays')];
  }
}

/** One number in which an alternative differs from the product: "PoE budget", "120 W", and the product's "150 W". */
export interface Difference {
  label: string;
  value: string;
  /** The product's own; null when it doesn't state one (or has none). */
  than: string | null;
}

export interface Alternative {
  row: CatalogRow;
  /** Its price less the product's, in cents; null when either shows none. */
  centsMore: number | null;
  /** Where its main numbers aren't the product's; empty when they are all the same. */
  differences: Difference[];
}

/**
 * What could be bought now in place of a product: those of its kind and region that meet its requirements (see
 * requirementsFor) at a price in its range, cheapest first. For a product in stock that is only what costs less. One
 * whose specs leave a requirement unsettled isn't offered.
 */
export function findAlternatives(row: CatalogRow, rows: CatalogRow[]): Alternative[] {
  const kind = alternativeKind(row);
  const reqs = requirementsFor(row);
  if (!kind || reqs.length === 0) {
    return [];
  }
  const own = row.price.cents;
  const inStock = row.price.stock === 'in';
  const affordable = (cents: number | null) =>
    own === null
      ? !inStock
      : cents !== null && cents >= own * MIN_PRICE && (inStock ? cents < own : cents <= own * MAX_PRICE);
  const facts = factsOf(kind, row.product.region);
  return rows
    .filter(
      (r) =>
        r.product.region === row.product.region &&
        r.product.slug !== row.product.slug &&
        r.price.stock === 'in' &&
        affordable(r.price.cents) &&
        alternativeKind(r) === kind &&
        placeOf(r, kind) === placeOf(row, kind) &&
        judge(reqs, r.derived).verdict === 'match',
    )
    .sort(
      (a, b) =>
        (a.price.cents ?? Infinity) - (b.price.cents ?? Infinity) || a.product.title.localeCompare(b.product.title),
    )
    .map((r) => ({
      row: r,
      centsMore: own === null || r.price.cents === null ? null : r.price.cents - own,
      differences: facts.flatMap((f) => {
        const [theirs, ours] = [f.value(r), f.value(row)];
        return theirs === null || theirs === ours
          ? []
          : [{ label: f.label, value: f.format(theirs), than: ours === null ? null : f.format(ours) }];
      }),
    }));
}
