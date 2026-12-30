import type { Derived, Product } from '../api/types';
import type { CatalogRow } from './catalog';
import { CAMERA_CATEGORIES, cameraClass, type CameraClass } from './nvrChecks';
import { lineFor, MAX_QTY, viewLine } from './plan';
import type { Internet } from './ispPort';
import { planChecks, type DerivedLine, type PlanCheck } from './planChecks';
import type { Powering } from './powering';
import type { Hosting } from './roles';

/** Store categories that hold access points: not the bridges, travel routers and other special devices filed under WiFi. */
export const AP_CATEGORIES = new Set([
  'wifi-flagship',
  'wifi-enterprise',
  'wifi-mega-capacity',
  'wifi-wall',
  'wifi-outdoor',
]);

/** Where an access point goes, by the store's category for it. */
export type ApPlace = 'any' | 'indoor' | 'wall' | 'outdoor';
/** What a camera is shaped like, by the store's category for it. */
export type CameraForm = 'any' | 'bullet' | 'dome' | 'compact' | 'ptz' | 'doorbell';

export const CAMERA_FORM_CATEGORY: Record<Exclude<CameraForm, 'any'>, string> = {
  bullet: 'physical-security-bullet',
  dome: 'physical-security-dome-turret',
  compact: 'physical-security-compact',
  ptz: 'physical-security-ptz',
  doorbell: 'physical-security-doorbells',
};

export const CAMERA_FORM_LABEL: Record<Exclude<CameraForm, 'any'>, string> = {
  bullet: 'Bullet',
  dome: 'Dome or turret',
  compact: 'Compact',
  ptz: 'PTZ',
  doorbell: 'Doorbell',
};

export interface ApFilters {
  place: ApPlace;
  /** The oldest Wi-Fi generation wanted; 0 for any. */
  minWifi: number;
  /** A 6 GHz radio. */
  sixGhz: boolean;
}

export interface CameraFilters {
  form: CameraForm;
  /** The lowest resolution class wanted, as the NVRs count them. */
  minClass: 'any' | Exclude<CameraClass, 'hd'>;
}

export const NO_AP_FILTERS: ApFilters = { place: 'any', minWifi: 0, sixGhz: false };
export const NO_CAMERA_FILTERS: CameraFilters = { form: 'any', minClass: 'any' };

const metric = (d: Derived | null, n: string): number | null => {
  const v = d?.metrics.find((m) => m.name === n)?.value;
  return typeof v === 'number' && v > 0 ? v : null;
};

export const isAccessPoint = (row: CatalogRow): boolean => AP_CATEGORIES.has(row.product.category);

/**
 * A camera whose resolution is known. A lens that only works on a hub (the AI Theta's), which states no power of its own
 * beyond "other", isn't a camera on its own; nor is a chime or an audio module filed with the cameras, which have no resolution.
 */
export function isCamera(row: CatalogRow): boolean {
  if (!CAMERA_CATEGORIES.has(row.product.category) || metric(row.derived, 'camera_megapixels') === null) {
    return false;
  }
  const power = row.derived?.power ?? [];
  return power.length === 0 || power.some((p) => p.kind !== 'other');
}

/** Whether an access point passes the filters. A property nothing states isn't taken to be there. */
export function acceptsAp(row: CatalogRow, f: ApFilters): boolean {
  if (!isAccessPoint(row)) {
    return false;
  }
  const cat = row.product.category;
  if (f.place === 'outdoor' && cat !== 'wifi-outdoor') {
    return false;
  }
  if (f.place === 'wall' && cat !== 'wifi-wall') {
    return false;
  }
  if (f.place === 'indoor' && cat === 'wifi-outdoor') {
    return false;
  }
  if (f.minWifi > 0 && (metric(row.derived, 'wifi_generation') ?? 0) < f.minWifi) {
    return false;
  }
  if (f.sixGhz && !row.derived?.radios.some((r) => r.band === '6 GHz')) {
    return false;
  }
  return true;
}

/** A floor area, in the unit of the metric that says how much of it one access point covers. */
export interface Area {
  size: number;
  metric: 'coverage_sqft' | 'coverage_m2';
}

/** The metric a region's areas are given in: square feet in the US, square metres elsewhere. */
export const coverageMetric = (region: string): Area['metric'] => (region === 'us' ? 'coverage_sqft' : 'coverage_m2');
export const AREA_UNIT: Record<Area['metric'], string> = { coverage_sqft: 'ft²', coverage_m2: 'm²' };

/**
 * How much of its stated coverage each access point is counted for when it takes more than one: the rest overlaps its neighbours'.
 * Circles laid out as well as they can be, with no gaps, come to 83%; the rest of the allowance is for roaming between them.
 */
export const OVERLAP_FACTOR = 0.75;

/**
 * How many of an access point cover an area, going by the coverage the store gives for one; null when it gives none. One that covers
 * it all is enough; any more overlap (OVERLAP_FACTOR). A rough guide, which knows nothing of walls, floors or where they are put.
 */
export function unitsToCover(d: Derived | null, area: Area): number | null {
  const each = metric(d, area.metric);
  if (each === null) {
    return null;
  }
  return area.size <= each ? 1 : Math.ceil(area.size / (each * OVERLAP_FACTOR));
}

const CLASS_RANK: Record<CameraClass, number> = { hd: 0, '2k': 1, '4k': 2 };

/** Whether a camera passes the filters. */
export function acceptsCamera(row: CatalogRow, f: CameraFilters): boolean {
  if (!isCamera(row)) {
    return false;
  }
  if (f.form !== 'any' && row.product.category !== CAMERA_FORM_CATEGORY[f.form]) {
    return false;
  }
  if (
    f.minClass !== 'any' &&
    CLASS_RANK[cameraClass(metric(row.derived, 'camera_megapixels')!)] < CLASS_RANK[f.minClass]
  ) {
    return false;
  }
  return true;
}

/** A check that says the plan falls short of something. */
const isProblem = (c: PlanCheck): boolean =>
  c.verdict === 'bad' ||
  c.verdict === 'warn' ||
  !!c.shortfall ||
  !!c.nvrShortfall ||
  !!c.roleShortfall ||
  !!c.injectorShortfall;
const problemKey = (c: PlanCheck) => `${c.id}\u0000${c.label}`;

/**
 * Checks that aren't about the device chosen: stock (whether it can be bought now is shown beside it), and a missing gateway, controller
 * or NVR, which any such device would need and which has a finder of its own. A controller or NVR too small for the devices still counts.
 */
const notAboutTheDevice = (c: PlanCheck): boolean =>
  c.id === 'stock' || (c.id.startsWith('role-') && !c.id.endsWith('-capacity')) || (c.id === 'nvr' && !c.nvr);

/** The checks that fall short with the devices added and didn't before. */
export function newProblems(before: PlanCheck[], after: PlanCheck[]): PlanCheck[] {
  const had = new Set(before.filter(isProblem).map(problemKey));
  const seen = new Set<string>();
  return after.filter((c) => {
    const k = problemKey(c);
    if (notAboutTheDevice(c) || !isProblem(c) || had.has(k) || seen.has(k)) {
      return false;
    }
    seen.add(k);
    return true;
  });
}

/** A device, so many of it, and what adding them would do to the plan. */
export interface ListedDevice {
  row: CatalogRow;
  qty: number;
  /** What the qty cost together, out the door; null when no price is shown. */
  cents: number | null;
  currency: string;
  inStock: boolean;
  /** The checks that would fall short with them added and don't now; none when the plan takes them as it is. */
  problems: PlanCheck[];
  /** An area was asked for, and the store doesn't say what one covers, so the qty is only the number asked for. */
  coverageUnknown: boolean;
}

export interface DeviceOption extends ListedDevice {
  /** Why this one is on the list. */
  label: string;
}

export interface DeviceSuggestions {
  options: DeviceOption[];
  /** Every device that passes the filters, those the plan takes as it is first, then cheapest first; those that may not cover the area asked for come last. */
  all: ListedDevice[];
}

export interface DeviceSearch {
  /** How many of the device are wanted; with an area, the fewest. */
  qty: number;
  /** The area access points are to cover: each is tried in the number that takes, when that is more than `qty`. */
  area?: Area;
  /** Only what can be bought now. */
  inStock: boolean;
  accept: (row: CatalogRow) => boolean;
  hosting?: Hosting;
  powering?: Powering;
  /** How many days of footage the plan's NVRs are to keep, if it says. */
  keepDays?: number;
  /** The plan's internet connection, which takes a port of its gateway. */
  internet?: Internet;
}

/**
 * Tries `qty` of each device that passes the filters added to the plan, and says which checks would then fall short that don't now (more
 * PoE power or ports, room on an NVR, a bigger Network controller). Suggests the cheapest in stock that the plan takes as it is and, when
 * cheaper, the cheapest in stock that would need more; when nothing in stock fits, the cheapest that would once it's back. With an area
 * to cover, one that would take more than a plan line holds is left out, and one that doesn't say what it covers is listed but not suggested.
 */
export function findDevices(
  plan: DerivedLine[],
  rows: CatalogRow[],
  products: Map<string, Product>,
  s: DeviceSearch,
): DeviceSuggestions {
  const check = (lines: DerivedLine[]) =>
    planChecks(lines, s.hosting, s.powering, undefined, s.keepDays, s.internet?.mbps, s.internet?.port);
  const before = check(plan);
  const found: ListedDevice[] = [];
  for (const row of rows) {
    if (!s.accept(row)) {
      continue;
    }
    if (s.inStock && row.price.stock !== 'in') {
      continue;
    }
    const toCover = s.area ? unitsToCover(row.derived, s.area) : null;
    const qty = Math.max(s.qty, toCover ?? 1);
    if (qty > MAX_QTY) {
      continue;
    }
    const line = lineFor(row.product, qty);
    if (!line) {
      continue;
    }
    const view = viewLine(line, products);
    const problems = newProblems(before, check([...plan, { view, derived: row.derived }]));
    found.push({
      row,
      qty,
      cents: view.totalCents,
      currency: view.currency,
      inStock: view.state === 'in',
      problems,
      coverageUnknown: s.area !== undefined && toCover === null,
    });
  }

  const price = (d: ListedDevice) => d.cents ?? Infinity;
  const best = (xs: ListedDevice[]) =>
    xs.reduce<ListedDevice | undefined>((a, b) => (a === undefined || price(b) < price(a) ? b : a), undefined);
  const fits = (d: ListedDevice) => d.problems.length === 0;
  const suitable = found.filter((d) => !d.coverageUnknown);
  const stocked = suitable.filter((d) => d.inStock);
  const fitting = best(stocked.filter(fits));
  const cheapest = best(stocked);
  const picks: [string, ListedDevice | undefined][] = [
    ['Cheapest that fits the plan', fitting],
    [
      fitting ? 'Cheaper, but the plan would need more' : 'Cheapest, but the plan would need more',
      cheapest && (!fitting || price(cheapest) < price(fitting)) ? cheapest : undefined,
    ],
    ['Fits the plan, but not in stock', fitting ? undefined : best(suitable.filter((d) => !d.inStock && fits(d)))],
  ];
  const options: DeviceOption[] = [];
  for (const [label, d] of picks) {
    if (d && !options.some((o) => o.row === d.row)) {
      options.push({ ...d, label });
    }
  }
  const all = [...found].sort(
    (a, b) =>
      Number(a.coverageUnknown) - Number(b.coverageUnknown) ||
      Number(fits(b)) - Number(fits(a)) ||
      price(a) - price(b) ||
      a.row.product.title.localeCompare(b.row.product.title),
  );
  return { options, all };
}
