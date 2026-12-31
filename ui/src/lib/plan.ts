import { deflateSync, inflateSync } from 'fflate';
import type { Product, Variant } from '../api/types';
import { totalCents } from './format';
import { prunePlugs, type Plugs } from './plugs';
import type { Powering } from './powering';
import { HOSTED_ROLES, type HostedRole, type Hosting } from './roles';
import { cleanRefs, productRef } from './compare';
import {
  AREA_METRICS,
  cleanDevice,
  deviceKey,
  DEVICE_MEDIA,
  GEAR_KINDS,
  MAX_BUDGET_W,
  MAX_COVERAGE,
  MAX_DEPTH_MM,
  MAX_DEVICE_COUNT,
  MAX_DEVICE_NAME,
  MAX_DEVICES,
  MAX_GROUP_PORTS,
  MAX_PORT_GROUPS,
  MAX_RACK_UNITS,
  POE_CLASS_WATTS,
  type ApGear,
  type DeviceMedia,
  type DevicePoe,
  type NetGear,
  type PlanDevice,
  type PortGroup,
  type RackGear,
} from './devices';
import { ISP_PORTS, type IspPort } from './ispPort';
import { POE_CLASSES } from './requirements';

/** One line of the build plan: a variant of a product, and how many. */
export interface PlanLine {
  /** The product, as "region/slug". */
  ref: string;
  /** The variant, by SKU. */
  sku: string;
  qty: number;
  /** What one cost, out the door, when the line was added; null if no price was shown then. */
  addedCents: number | null;
  /**
   * How many of `qty` the owner already has (absent: none). They still count in every check of the plan, but aren't priced, checked
   * for stock or put in the store's cart: only `qty - owned` is bought.
   */
  owned?: number;
}

export const MAX_QTY = 99;
/** The longest a plan can ask its NVRs to keep footage, in days. */
export const MAX_KEEP_DAYS = 365;

/** Days of footage as they are kept in a plan: a whole number from 1 to MAX_KEEP_DAYS, else undefined (no target). */
export const cleanKeepDays = (raw: unknown): number | undefined =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= MAX_KEEP_DAYS ? raw : undefined;

/** The fastest internet connection a plan can have, in Mbps (100 Gbps). */
export const MAX_ISP_MBPS = 100_000;

/** An internet speed as it is kept in a plan: a whole number of Mbps from 1 to MAX_ISP_MBPS, else undefined (not said). */
export const cleanIspMbps = (raw: unknown): number | undefined =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= MAX_ISP_MBPS ? raw : undefined;

/** The kind of port the internet connection comes in on, as it is kept in a plan; undefined when it isn't said. */
export const cleanIspPort = (raw: unknown): IspPort | undefined => ISP_PORTS.find((p) => p === raw);

/** How many of a line are to be bought: what isn't already owned. */
export const buyQty = (l: Pick<PlanLine, 'qty' | 'owned'>): number => l.qty - Math.min(l.qty, l.owned ?? 0);
/** What a plan is called until it is named. */
export const DEFAULT_PLAN_NAME = 'My Plan';
/** The longest a plan's name can be, in characters; it travels in the share link. */
export const MAX_NAME = 50;

/** A name as it is kept: spaces trimmed and collapsed, cut to MAX_NAME characters; empty for anything that isn't a name. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  // Control characters (a newline pasted in) are spaces; the rest of Unicode is welcome.
  return Array.from(
    raw
      .replace(/\p{Cc}+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, MAX_NAME)
    .join('')
    .trim();
}
/** More lines than anyone plans; a bound so a crafted link can't build a huge page. */
export const MAX_LINES = 100;

export const lineKey = (l: Pick<PlanLine, 'ref' | 'sku'>): string => `${l.ref}:${encodeURIComponent(l.sku)}`;

/** A line as text, for the URL and for storage: "us/usw-pro:USW-PRO-24:2:19900", with ":1" after it when one of the two is owned. */
export const serializeLine = (l: PlanLine): string =>
  `${lineKey(l)}:${l.qty}:${l.addedCents ?? ''}${l.owned ? `:${Math.min(l.owned, l.qty)}` : ''}`;

/** The inverse; null for anything malformed. */
export function parseLine(text: unknown): PlanLine | null {
  if (typeof text !== 'string') {
    return null;
  }
  const parts = text.split(':');
  if (parts.length !== 4 && parts.length !== 5) {
    return null;
  }
  const [ref, rawSku, rawQty, rawAdded, rawOwned] = parts as [string, string, string, string, string | undefined];
  if (cleanRefs([ref]).length !== 1) {
    return null;
  }
  let sku: string;
  try {
    sku = decodeURIComponent(rawSku);
  } catch {
    return null;
  }
  if (sku === '' || !/^\d{1,2}$/.test(rawQty)) {
    return null;
  }
  const qty = Number(rawQty);
  if (qty < 1 || qty > MAX_QTY) {
    return null;
  }
  if (rawAdded !== '' && !/^\d{1,9}$/.test(rawAdded)) {
    return null;
  }
  if (rawOwned !== undefined && !/^\d{1,2}$/.test(rawOwned)) {
    return null;
  }
  const owned = Math.min(qty, Number(rawOwned ?? 0));
  return { ref, sku, qty, addedCents: rawAdded === '' ? null : Number(rawAdded), ...(owned > 0 ? { owned } : {}) };
}

/** The lines in a list of texts, skipping the malformed and repeated ones. */
export function parsePlan(list: unknown): PlanLine[] {
  if (!Array.isArray(list)) {
    return [];
  }
  const seen = new Set<string>();
  const out: PlanLine[] = [];
  for (const item of list) {
    const l = parseLine(item);
    if (!l || seen.has(lineKey(l))) {
      continue;
    }
    seen.add(lineKey(l));
    out.push(l);
    if (out.length >= MAX_LINES) {
      break;
    }
  }
  return out;
}

// ---- Share links ----
//
// A shared plan is a slug: its name (UTF-8, after a number that says how long it is), then, for each line, the variant's permanent number (which says which product, in
// which region, and which variant) and the quantity, each as a variable-length integer; then the devices described in it.
// Those bytes are deflated when that makes them shorter, and put in base64url. Prices don't travel; whoever opens the link
// sees today's.

/** Longest slug we'll read; MAX_LINES lines, MAX_DEVICES devices and a name of MAX_NAME characters need well under this. */
export const MAX_SLUG = 10000;
/** The most bytes a plan's integers can come to once inflated: what MAX_SLUG characters of base64url hold uncompressed. */
const MAX_PLAN_BYTES = (MAX_SLUG * 3) / 4;
/**
 * The first byte of a deflated slug. A plan's integers never start with it (the first is always at least 1), so a slug
 * that does is the deflated form, and one that doesn't is the bytes as they are.
 */
const DEFLATED = 0;

/** A plan's bytes as they go in the link: deflated behind DEFLATED when that is shorter, else as they are. */
function packPlan(bytes: number[]): number[] {
  const deflated = deflateSync(new Uint8Array(bytes), { level: 9, mem: 12 });
  return deflated.length + 1 < bytes.length ? [DEFLATED, ...deflated] : bytes;
}

/** The inverse; null when deflated bytes don't inflate, or inflate to more than a plan can hold. */
function unpackPlan(bytes: number[]): number[] | null {
  if (bytes[0] !== DEFLATED) {
    return bytes;
  }
  try {
    // A buffer of fixed size bounds what a crafted link can make us allocate; filling it means there was more.
    const out = inflateSync(new Uint8Array(bytes.slice(1)), { out: new Uint8Array(MAX_PLAN_BYTES + 1) });
    return out.length > 0 && out.length <= MAX_PLAN_BYTES && out[0] !== DEFLATED ? [...out] : null;
  } catch {
    return null;
  }
}

export const toBase64Url = (b: number[]): string =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export const fromBase64Url = (s: string): number[] =>
  [...atob(s.replace(/-/g, '+').replace(/_/g, '/'))].map((c) => c.charCodeAt(0));

export function writeVarint(out: number[], n: number): void {
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
}

/** Reads one integer starting at bytes[at]; null when the bytes run out or it is implausibly long. */
export function readVarint(bytes: number[], at: number): { value: number; next: number } | null {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    const b = bytes[at + i];
    if (b === undefined) {
      return null;
    }
    value += (b & 0x7f) * 128 ** i;
    if (b < 0x80) {
      return { value, next: at + i + 1 };
    }
  }
  return null;
}

/**
 * A slug is a sequence of integers, each in its own range so they can be told apart:
 *   - variant numbers, below POWER_BASE;
 *   - POWER_BASE + a variant's number, followed by the code of how that switch is powered;
 *   - OWNED_BASE + a variant's number, followed by how many of the line are already owned;
 *   - HOSTING_BASE + a role's position in HOSTED_ROLES, followed by 1, for each controller run on your own machine;
 *   - KEEP_DAYS, followed by how many days of footage the NVRs are to keep, when the plan says;
 *   - ISP_MBPS, followed by the speed of the internet connection in Mbps, when the plan says;
 *   - ISP_PORT, followed by the kind of port it comes in on (its position in ISP_PORTS plus one), when the plan says;
 *   - PLUGS_INTO, followed by a row and the switch or gateway it is to plug into, for each that has one chosen: each is twice a variant's
 *     number, or twice the position of something described among those in the link, plus one;
 *   - DEVICE_BASE + how many, for each device described in the plan, followed by its port's kind (its position in DEVICE_MEDIA),
 *     its speed in Mbps, its PoE class (0 for none, else its position in POE_CLASSES plus one), its draw in tenths of a watt
 *     (0 for the class's maximum), and the length in bytes of its name followed by those bytes of UTF-8;
 *   - GEAR_BASE + 128 × its kind's position in GEAR_KINDS + how many, for each third-party switch, gateway, rack or access point, followed
 *     for a switch or gateway by its PoE budget in watts (0 for none given), its rack units, its depth in mm (0 for none given),
 *     how many runs of ports it has and, for each, how many ports, their kind, speed in Mbps and PoE class given out; for a rack
 *     by its rack units, its posts and its depth in mm (0 for none given); then its name as a device's is. TEN_INCH more when
 *     it is a 10-inch rack, or goes in one; POE_IN more when it is a switch powered by PoE, and then its PoE class and its own draw
 *     in tenths of a watt (0 for none given) come before the rest. For an access point (also in GEAR_KINDS) what follows is its
 *     speed in Mbps, its PoE class and draw as a device's are, 1 when it is outdoors (else 0), what one covers (0 for not
 *     given) and, when that is given, its unit (its position in AREA_METRICS);
 *   - NAME_BASE + the length in bytes of the plan's name, first, followed by those bytes of UTF-8 (MAX_NAME characters of up to four bytes each at most).
 */
const POWER_BASE = 2 ** 29;
const OWNED_BASE = POWER_BASE + 2 ** 28;
const HOSTING_BASE = 2 ** 30;
const KEEP_DAYS = HOSTING_BASE + 2 ** 28;
const ISP_MBPS = KEEP_DAYS + 1;
const ISP_PORT = KEEP_DAYS + 2;
const PLUGS_INTO = KEEP_DAYS + 3;
const DEVICE_BASE = HOSTING_BASE + 2 ** 29;
const GEAR_BASE = DEVICE_BASE + 2 ** 16;
const TEN_INCH = 2 ** 10;
const POE_IN = 2 ** 11;
const MAX_DEVICE_NAME_BYTES = MAX_DEVICE_NAME * 4;
const NAME_BASE = 2 ** 31;
const MAX_NAME_BYTES = MAX_NAME * 4;
const hostingNumber = (role: HostedRole) => HOSTING_BASE + HOSTED_ROLES.indexOf(role);
/** The role a number stands for; null when it stands for none. */
const hostingOf = (num: number): HostedRole | null => HOSTED_ROLES[num - HOSTING_BASE] ?? null;

/** The variants by number: which product (as "region/slug") and which SKU each is. */
export function variantsByNum(products: Iterable<Product>): Map<number, { ref: string; sku: string }> {
  const out = new Map<number, { ref: string; sku: string }>();
  for (const p of products) {
    // Retired first: where one has the SKU of a listed variant, the listed one is the number to give out.
    for (const v of p.retired ?? []) {
      out.set(v.num, { ref: productRef(p), sku: v.sku });
    }
    for (const v of p.variants) {
      out.set(v.num, { ref: productRef(p), sku: v.sku });
    }
  }
  return out;
}

/**
 * A plan as a short URL-safe slug. Lines whose variant isn't in the catalog have no number and
 * are left out, so there may be nothing to share (an empty slug).
 */
export function encodePlan(
  lines: PlanLine[],
  products: Iterable<Product>,
  hosting: Hosting = {},
  powering: Powering = {},
  name = '',
  devices: readonly PlanDevice[] = [],
  keepDays?: number,
  ispMbps?: number,
  ispPort?: IspPort,
  plugs: Plugs = {},
): string {
  const numByKey = new Map<string, number>();
  for (const [num, { ref, sku }] of variantsByNum(products)) {
    numByKey.set(lineKey({ ref, sku }), num);
  }
  const bytes: number[] = [];
  const nameBytes = [...new TextEncoder().encode(cleanName(name))];
  if (nameBytes.length > 0) {
    writeVarint(bytes, NAME_BASE + nameBytes.length);
    bytes.push(...nameBytes);
  }
  const namePart = bytes.length;
  for (const l of lines) {
    const num = numByKey.get(lineKey(l));
    if (num === undefined) {
      continue;
    }
    writeVarint(bytes, num);
    writeVarint(bytes, l.qty);
  }
  for (const l of lines) {
    const num = numByKey.get(lineKey(l));
    const code = powering[lineKey(l)];
    if (num === undefined || code === undefined) {
      continue;
    }
    writeVarint(bytes, POWER_BASE + num);
    writeVarint(bytes, code);
  }
  for (const l of lines) {
    const num = numByKey.get(lineKey(l));
    const owned = Math.min(l.owned ?? 0, l.qty);
    if (num === undefined || owned < 1) {
      continue;
    }
    writeVarint(bytes, OWNED_BASE + num);
    writeVarint(bytes, owned);
  }
  for (const role of HOSTED_ROLES) {
    if (!hosting[role]) {
      continue;
    }
    writeVarint(bytes, hostingNumber(role));
    writeVarint(bytes, 1);
  }
  for (const d of devices.slice(0, MAX_DEVICES)) {
    writeDescribed(bytes, d);
  }
  // A name with nothing to go with it isn't worth a link.
  if (bytes.length === namePart) {
    return '';
  }
  if (keepDays !== undefined) {
    writeVarint(bytes, KEEP_DAYS);
    writeVarint(bytes, keepDays);
  }
  if (ispMbps !== undefined) {
    writeVarint(bytes, ISP_MBPS);
    writeVarint(bytes, ispMbps);
  }
  if (ispPort !== undefined) {
    writeVarint(bytes, ISP_PORT);
    writeVarint(bytes, ISP_PORTS.indexOf(ispPort) + 1);
  }
  const described = new Map(devices.slice(0, MAX_DEVICES).map((d, i) => [deviceKey(d), 2 * i + 1]));
  const inLink = new Set(lines.map(lineKey));
  const rowNumber = (key: string): number | undefined => {
    const num = inLink.has(key) ? numByKey.get(key) : undefined;
    return num === undefined ? described.get(key) : 2 * num;
  };
  for (const [row, host] of Object.entries(plugs)) {
    const [from, to] = [rowNumber(row), rowNumber(host)];
    if (from !== undefined && to !== undefined) {
      writeVarint(bytes, PLUGS_INTO);
      writeVarint(bytes, from);
      writeVarint(bytes, to);
    }
  }
  return toBase64Url(packPlan(bytes));
}

const poeCode = (c: DevicePoe): number => (c ? POE_CLASSES.indexOf(c) + 1 : 0);

/** Something described in the plan, as integers (see the ranges above). */
function writeDescribed(out: number[], d: PlanDevice): void {
  const count = Math.min(MAX_DEVICE_COUNT, Math.max(1, d.count));
  const w = (n: number) => writeVarint(out, n);
  const gearHead = (g: NetGear | RackGear | ApGear) =>
    GEAR_BASE +
    ('widthIn' in g && g.widthIn ? TEN_INCH : 0) +
    ('poeIn' in g && g.poeIn ? POE_IN : 0) +
    128 * GEAR_KINDS.indexOf(g.kind) +
    count;
  switch (d.kind) {
    case 'device':
      w(DEVICE_BASE + count);
      w(DEVICE_MEDIA.indexOf(d.media));
      w(d.speedMbps);
      w(poeCode(d.poe));
      w(d.poe && d.watts !== undefined ? Math.round(d.watts * 10) : 0);
      break;
    case 'switch':
    case 'gateway':
      w(gearHead(d));
      if (d.poeIn) {
        w(poeCode(d.poeIn));
        w(d.drawW !== undefined ? Math.round(d.drawW * 10) : 0);
      }
      w(d.budgetW ?? 0);
      w(d.rackUnits);
      w(d.depthMm ?? 0);
      w(d.ports.length);
      for (const g of d.ports) {
        w(g.count);
        w(DEVICE_MEDIA.indexOf(g.media));
        w(g.speedMbps);
        w(poeCode(g.poe));
      }
      break;
    case 'rack':
      w(gearHead(d));
      w(d.units);
      w(d.posts);
      w(d.depthMm ?? 0);
      break;
    case 'ap':
      w(gearHead(d));
      w(d.speedMbps);
      w(poeCode(d.poe));
      w(d.poe && d.watts !== undefined ? Math.round(d.watts * 10) : 0);
      w(d.outdoor ? 1 : 0);
      w(d.coverage?.size ?? 0);
      if (d.coverage) {
        w(AREA_METRICS.indexOf(d.coverage.metric));
      }
      break;
  }
  const nb = [...new TextEncoder().encode(d.name)];
  w(nb.length);
  out.push(...nb);
}

/**
 * Reads something described starting at bytes[at] (whose first integer is in the device or gear range); null for anything we
 * wouldn't have written: a number out of range, or a speed a port of that kind can't have.
 */
function readDescribed(bytes: number[], at: number): { device: PlanDevice; next: number } | null {
  let next = at;
  const r = (): number => {
    const f = readVarint(bytes, next);
    if (!f) {
      throw new RangeError('cut short');
    }
    next = f.next;
    return f.value;
  };
  const media = (i: number): DeviceMedia => {
    const m = DEVICE_MEDIA[i];
    if (!m) {
      throw new RangeError('media');
    }
    return m;
  };
  const poe = (i: number): DevicePoe => {
    if (i > POE_CLASSES.length) {
      throw new RangeError('poe');
    }
    return i === 0 ? '' : POE_CLASSES[i - 1]!;
  };
  const within = (n: number, lo: number, hi: number): number => {
    if (n < lo || n > hi) {
      throw new RangeError('range');
    }
    return n;
  };
  try {
    const head = r();
    let raw: Record<string, unknown>;
    if (head < GEAR_BASE) {
      const count = within(head - DEVICE_BASE, 1, MAX_DEVICE_COUNT);
      const m = media(r());
      const speedMbps = r();
      const cls = poe(r());
      const deciwatts = r();
      if (cls && deciwatts > Math.round(POE_CLASS_WATTS[cls] * 10)) {
        return null;
      }
      raw = {
        kind: 'device',
        count,
        media: m,
        speedMbps,
        poe: cls,
        ...(deciwatts > 0 ? { watts: deciwatts / 10 } : {}),
      };
    } else {
      const powered = head - GEAR_BASE >= POE_IN;
      const rest = head - GEAR_BASE - (powered ? POE_IN : 0);
      const narrow = rest >= TEN_INCH;
      const num = rest - (narrow ? TEN_INCH : 0);
      const kind = GEAR_KINDS[Math.floor(num / 128)];
      const count = within(num % 128, 1, MAX_DEVICE_COUNT);
      const width = narrow ? { widthIn: 10 } : {};
      if (!kind || (powered && kind !== 'switch') || (narrow && kind === 'ap')) {
        return null;
      }
      if (kind === 'rack') {
        raw = {
          kind,
          count,
          units: within(r(), 1, MAX_RACK_UNITS),
          ...width,
          posts: within(r(), 2, 4),
          depthMm: within(r(), 0, MAX_DEPTH_MM) || undefined,
        };
        if (raw.posts === 3) {
          return null;
        }
      } else if (kind === 'ap') {
        const speedMbps = r();
        const cls = poe(r());
        const deciwatts = within(r(), 0, cls ? Math.round(POE_CLASS_WATTS[cls] * 10) : 0);
        const outdoor = within(r(), 0, 1) === 1;
        const size = within(r(), 0, MAX_COVERAGE);
        raw = {
          kind,
          count,
          speedMbps,
          poe: cls,
          ...(deciwatts > 0 ? { watts: deciwatts / 10 } : {}),
          outdoor,
          ...(size > 0 ? { coverage: { size, metric: AREA_METRICS[within(r(), 0, AREA_METRICS.length - 1)] } } : {}),
        };
      } else {
        const poeIn = powered ? poe(within(r(), 1, POE_CLASSES.length)) : '';
        const deciwatts = poeIn ? within(r(), 0, Math.round(POE_CLASS_WATTS[poeIn] * 10)) : 0;
        const budgetW = within(r(), 0, MAX_BUDGET_W);
        const rackUnits = within(r(), 0, MAX_RACK_UNITS);
        const depthMm = within(r(), 0, MAX_DEPTH_MM);
        const n = within(r(), 1, MAX_PORT_GROUPS);
        const ports: PortGroup[] = [];
        for (let i = 0; i < n; i++) {
          ports.push({ count: within(r(), 1, MAX_GROUP_PORTS), media: media(r()), speedMbps: r(), poe: poe(r()) });
        }
        raw = {
          kind,
          count,
          ports,
          ...(budgetW > 0 ? { budgetW } : {}),
          ...(poeIn ? { poeIn } : {}),
          ...(deciwatts > 0 ? { drawW: deciwatts / 10 } : {}),
          rackUnits,
          ...width,
          ...(depthMm > 0 ? { depthMm } : {}),
        };
      }
    }
    const len = within(r(), 0, MAX_DEVICE_NAME_BYTES);
    if (next + len > bytes.length) {
      return null;
    }
    const name = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes.slice(next, next + len)));
    const device = cleanDevice({ ...raw, name });
    if (!device) {
      return null;
    }
    // A speed or PoE class a port of its kind can't have isn't one we wrote.
    const asRead =
      raw.kind === 'device' || raw.kind === 'ap'
        ? [raw as { speedMbps: number; poe: DevicePoe }]
        : ((raw.ports as PortGroup[] | undefined) ?? []);
    const kept =
      device.kind === 'device' || device.kind === 'ap' ? [device] : device.kind === 'rack' ? [] : device.ports;
    if (asRead.some((g, i) => g.speedMbps !== kept[i]?.speedMbps || g.poe !== kept[i]?.poe)) {
      return null;
    }
    return { device, next: next + len };
  } catch {
    return null;
  }
}

/** What a slug holds: its lines, and how many of them name a variant the catalog doesn't have. */
export interface DecodedPlan {
  /** What it is called; the default when the link doesn't say. */
  name: string;
  lines: PlanLine[];
  unknown: number;
  /** The controllers it runs elsewhere. */
  hosting: Hosting;
  /** How its switches are powered, by line key. */
  powering: Powering;
  /** The devices described in it, which aren't store products. */
  devices: PlanDevice[];
  /** How many days of footage its NVRs are to keep; absent when it doesn't say. */
  keepDays?: number;
  /** The speed of its internet connection, in Mbps; absent when it doesn't say. */
  ispMbps?: number;
  /** The kind of port its internet connection comes in on; absent when it doesn't say. */
  ispPort?: IspPort;
  /** What its devices are said to plug into; those not in it go where there is a port. */
  plugs: Plugs;
}

/** The inverse. Null when the slug isn't one we made. */
export function decodePlan(slug: string, products: Iterable<Product>): DecodedPlan | null {
  if (slug === '' || slug.length > MAX_SLUG || !/^[A-Za-z0-9_-]+$/.test(slug)) {
    return null;
  }
  let bytes: number[] | null;
  try {
    bytes = unpackPlan(fromBase64Url(slug));
  } catch {
    return null;
  }
  if (!bytes) {
    return null;
  }
  const byNum = variantsByNum(products);
  const seen = new Set<string>();
  const lines: PlanLine[] = [];
  const hosting: Hosting = {};
  const powerEntries: [number, number][] = [];
  const ownedEntries: [number, number][] = [];
  const devices: PlanDevice[] = [];
  const plugEntries: [number, number][] = [];
  let unknown = 0;
  let name = '';
  let keepDays: number | undefined;
  let ispMbps: number | undefined;
  let ispPort: IspPort | undefined;
  for (let at = 0; at < bytes.length;) {
    const num = readVarint(bytes, at);
    if (num && num.value >= NAME_BASE) {
      const len = num.value - NAME_BASE;
      if (at !== 0 || len < 1 || len > MAX_NAME_BYTES || num.next + len > bytes.length) {
        return null;
      }
      try {
        name = cleanName(
          new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes.slice(num.next, num.next + len))),
        );
      } catch {
        return null;
      }
      at = num.next + len;
      continue;
    }
    if (num && num.value >= DEVICE_BASE && num.value < NAME_BASE) {
      // Something described in the plan: a device, or third-party equipment.
      const got = readDescribed(bytes, at);
      if (!got) {
        return null;
      }
      if (devices.length < MAX_DEVICES) {
        devices.push(got.device);
      }
      at = got.next;
      continue;
    }
    const qty = num && readVarint(bytes, num.next);
    if (num && qty && num.value === KEEP_DAYS) {
      keepDays = cleanKeepDays(qty.value);
      if (keepDays === undefined) {
        return null;
      }
      at = qty.next;
      continue;
    }
    if (num && qty && num.value === PLUGS_INTO) {
      const host = readVarint(bytes, qty.next);
      if (!host) {
        return null;
      }
      plugEntries.push([qty.value, host.value]);
      at = host.next;
      continue;
    }
    if (num && qty && num.value === ISP_MBPS) {
      ispMbps = cleanIspMbps(qty.value);
      if (ispMbps === undefined) {
        return null;
      }
      at = qty.next;
      continue;
    }
    if (num && qty && num.value === ISP_PORT) {
      ispPort = ISP_PORTS[qty.value - 1];
      if (ispPort === undefined) {
        return null;
      }
      at = qty.next;
      continue;
    }
    if (num && qty && num.value >= OWNED_BASE && num.value < HOSTING_BASE) {
      // How many of a line are owned: the count stands where the quantity does, and the variant may come later, as with powering.
      if (qty.value < 1 || qty.value > MAX_QTY) {
        return null;
      }
      ownedEntries.push([num.value - OWNED_BASE, qty.value]);
      at = qty.next;
      continue;
    }
    if (num && qty && num.value >= POWER_BASE && num.value < OWNED_BASE) {
      // How a switch is powered: the code stands where the quantity does. The variant may come later in the slug, so it is resolved after.
      if (qty.value < 1 || qty.value > 0xffff) {
        return null;
      }
      powerEntries.push([num.value - POWER_BASE, qty.value]);
      at = qty.next;
      continue;
    }
    if (!num || !qty || num.value < 1 || qty.value < 1 || qty.value > MAX_QTY) {
      return null;
    }
    at = qty.next;
    const host = hostingOf(num.value);
    if (host) {
      hosting[host] = 'self';
      continue;
    }
    // Lines past the most a plan holds are skipped, not the end of the slug: the devices come after them.
    if (lines.length + unknown >= MAX_LINES) {
      continue;
    }
    const target = byNum.get(num.value);
    if (!target) {
      unknown++;
      continue;
    }
    const line: PlanLine = { ...target, qty: qty.value, addedCents: null };
    if (seen.has(lineKey(line))) {
      continue;
    }
    seen.add(lineKey(line));
    lines.push(line);
  }
  const powering: Powering = {};
  for (const [vnum, code] of powerEntries) {
    const target = byNum.get(vnum);
    if (target && seen.has(lineKey(target))) {
      powering[lineKey(target)] = code;
    }
  }
  for (const [vnum, count] of ownedEntries) {
    const target = byNum.get(vnum);
    const i = target ? lines.findIndex((l) => lineKey(l) === lineKey(target)) : -1;
    if (i >= 0) {
      lines[i] = { ...lines[i]!, owned: Math.min(count, lines[i]!.qty) };
    }
  }
  // One for something the link or the catalog doesn't have is dropped, which leaves the row automatic.
  const rowKey = (n: number): string | undefined => {
    if (n % 2 === 1) {
      const d = devices[(n - 1) / 2];
      return d && deviceKey(d);
    }
    const target = byNum.get(n / 2);
    return target && seen.has(lineKey(target)) ? lineKey(target) : undefined;
  };
  const chosen: Record<string, string> = {};
  for (const [from, to] of plugEntries) {
    const [row, host] = [rowKey(from), rowKey(to)];
    if (row !== undefined && host !== undefined) {
      chosen[row] = host;
    }
  }
  return {
    name: name || DEFAULT_PLAN_NAME,
    lines,
    unknown,
    hosting,
    powering,
    devices,
    keepDays,
    ispMbps,
    ispPort,
    plugs: prunePlugs(chosen, lines, devices),
  };
}

/** Adds a line, or raises the quantity of the one already there. */
export function addLine(plan: PlanLine[], line: PlanLine): PlanLine[] {
  const same = plan.find((l) => lineKey(l) === lineKey(line));
  if (same) {
    const qty = Math.min(MAX_QTY, same.qty + line.qty);
    const owned = Math.min(qty, (same.owned ?? 0) + (line.owned ?? 0));
    return plan.map((l) => (l === same ? { ...l, qty, ...(owned > 0 ? { owned } : { owned: undefined }) } : l));
  }
  return plan.length >= MAX_LINES ? plan : [...plan, line];
}

export const removeLine = (plan: PlanLine[], key: string): PlanLine[] => plan.filter((l) => lineKey(l) !== key);

/** Sets a quantity, clamped to 1..MAX_QTY. */
export const setQty = (plan: PlanLine[], key: string, qty: number): PlanLine[] =>
  plan.map((l) => {
    if (lineKey(l) !== key) {
      return l;
    }
    const n = Math.min(MAX_QTY, Math.max(1, Math.round(qty) || 1));
    return { ...l, qty: n, ...(l.owned ? { owned: Math.min(l.owned, n) } : {}) };
  });

/** Sets how many of a line are already owned, from none to all of it. */
export const setOwned = (plan: PlanLine[], key: string, owned: number): PlanLine[] =>
  plan.map((l) => {
    if (lineKey(l) !== key) {
      return l;
    }
    const n = Math.min(l.qty, Math.max(0, Math.round(owned) || 0));
    const rest = { ...l };
    delete rest.owned;
    return n > 0 ? { ...rest, owned: n } : rest;
  });

/** Switches a line to another variant of the same product, merging with a line that already has it. */
export function changeVariant(plan: PlanLine[], key: string, variant: Variant): PlanLine[] {
  const line = plan.find((l) => lineKey(l) === key);
  if (!line || variant.sku === line.sku) {
    return plan;
  }
  const moved: PlanLine = { ...line, sku: variant.sku, addedCents: totalCents(variant) };
  // It stays where it was; if the new variant is already in the plan, the two merge into that line.
  const there = plan.find((l) => lineKey(l) === lineKey(moved));
  if (there) {
    return addLine(removeLine(plan, key), moved);
  }
  return plan.map((l) => (l === line ? moved : l));
}

/**
 * Chooses which of a product's linked products (the SSDs sold with a gateway) goes in the plan beside it: the
 * others come out and the chosen one goes in, as many as the product itself, or none to take them all out.
 */
export function setAddOn(plan: PlanLine[], options: Product[], chosen: Product | null, qty: number): PlanLine[] {
  const refs = new Set(options.map(productRef));
  const line = chosen ? lineFor(chosen, qty) : null;
  if (line) {
    refs.add(line.ref);
  }
  // The chosen one goes where the first of them was, so changing a drive's size doesn't move it to the end.
  const at = plan.findIndex((l) => refs.has(l.ref));
  const kept = plan.filter((l) => !refs.has(l.ref));
  if (!line) {
    return kept;
  }
  return at < 0 ? addLine(kept, line) : [...kept.slice(0, at), line, ...kept.slice(at)];
}

/** Replaces a line with another product's, where it was (or into the line already in the plan for that product). */
export function replaceLine(plan: PlanLine[], key: string, line: PlanLine): PlanLine[] {
  const old = plan.find((l) => lineKey(l) === key);
  if (!old) {
    return plan;
  }
  if (plan.some((l) => lineKey(l) === lineKey(line))) {
    return addLine(removeLine(plan, key), line);
  }
  return plan.map((l) => (l === old ? line : l));
}

/** Adds a line just after another, or raises the quantity of the one already there. */
function addLineAfter(plan: PlanLine[], afterKey: string, line: PlanLine): PlanLine[] {
  const at = plan.findIndex((l) => lineKey(l) === afterKey);
  if (at < 0 || plan.some((l) => lineKey(l) === lineKey(line))) {
    return addLine(plan, line);
  }
  return plan.length >= MAX_LINES ? plan : [...plan.slice(0, at + 1), line, ...plan.slice(at + 1)];
}

/** Swaps a line for others (a switch for the one, or two, replacing it): the first takes its place and the rest follow it. */
export function substituteLine(plan: PlanLine[], key: string, [first, ...rest]: PlanLine[]): PlanLine[] {
  if (!first) {
    return plan;
  }
  let next = replaceLine(plan, key, first);
  let after = lineKey(first);
  for (const line of rest) {
    next = addLineAfter(next, after, line);
    after = lineKey(line);
  }
  return next;
}

/**
 * Swaps several lines for others, as a finder proposes: the first of `keys` still in the plan has its place taken
 * (see substituteLine), the other lines come out, and with none to replace the new lines are added at the end.
 */
export function substituteLines(plan: PlanLine[], keys: string[], added: PlanLine[]): PlanLine[] {
  const [first, ...others] = keys.filter((k) => plan.some((l) => lineKey(l) === k));
  if (first === undefined || added.length === 0) {
    return added.reduce(addLine, keys.reduce(removeLine, plan));
  }
  return substituteLine(others.reduce(removeLine, plan), first, added);
}

/** Makes sure the plan has at least `qty` of a product (one more line, or a bigger quantity on its line), which is what an adapter for each switch needs. */
export function ensureQty(plan: PlanLine[], p: Product, qty: number): PlanLine[] {
  const line = lineFor(p, qty);
  if (!line) {
    return plan;
  }
  const have = plan.filter((l) => l.ref === line.ref).reduce((n, l) => n + l.qty, 0);
  return have >= qty ? plan : addLine(plan, { ...line, qty: qty - have });
}

/** What to add when someone says "add this product": the cheapest variant in stock, else the cheapest, else the first. */
export function defaultVariant(p: Product): Variant | undefined {
  const cheapest = (vs: Variant[]) =>
    vs.filter((v) => totalCents(v) !== null).sort((a, b) => totalCents(a)! - totalCents(b)!)[0];
  return cheapest(p.variants.filter((v) => v.status === 'Available')) ?? cheapest(p.variants) ?? p.variants[0];
}

export function lineFor(p: Product, qty = 1): PlanLine | null {
  const v = defaultVariant(p);
  return v ? { ref: productRef(p), sku: v.sku, qty, addedCents: totalCents(v) } : null;
}

// ---- Pricing a plan against the current catalog ----

export type LineState = 'in' | 'preorder' | 'soon' | 'out' | 'distributors' | 'unlisted' | 'untracked';

/** A line with what the catalog says about it now. */
export interface LineView {
  line: PlanLine;
  product?: Product;
  variant?: Variant;
  /** One's out-the-door price now; null when none is shown. */
  unitCents: number | null;
  /** What the units still to be bought cost; the owned ones aren't counted. */
  totalCents: number | null;
  /** How many of the line are still to be bought (its quantity less the owned). */
  buy: number;
  currency: string;
  /** 'unlisted': the product is tracked but no longer has this variant. 'untracked': the product isn't tracked. */
  state: LineState;
  /** The price when the line was added, when it has changed since. */
  wasCents: number | null;
}

export function viewLine(line: PlanLine, products: Map<string, Product>): LineView {
  const product = products.get(line.ref);
  const variant = product?.variants.find((v) => v.sku === line.sku);
  const unitCents = variant ? totalCents(variant) : null;
  // What is owned needs no stock, so a line with nothing left to buy is as good as in stock (to the checks and finders alike) whatever the store says.
  const state: LineState =
    buyQty(line) === 0
      ? 'in'
      : !product
        ? 'untracked'
        : !variant
          ? 'unlisted'
          : variant.status === 'Available'
            ? 'in'
            : variant.status === 'PreOrderRegister'
              ? 'preorder'
              : variant.status === 'ComingSoon'
                ? 'soon'
                : variant.status === 'RegionNotAvailable'
                  ? 'distributors'
                  : 'out';
  return {
    line,
    product,
    variant,
    unitCents,
    totalCents: unitCents === null ? null : unitCents * buyQty(line),
    buy: buyQty(line),
    currency: variant?.currency ?? 'USD',
    state,
    wasCents: !buyQty(line)
      ? null
      : line.addedCents !== null && unitCents !== null && line.addedCents !== unitCents
        ? line.addedCents
        : null,
  };
}

export interface PlanTotals {
  /** Per currency, since products from different regions can be priced differently. */
  sums: { currency: string; cents: number }[];
  /** Lines with no price to add up. */
  unpriced: number;
  items: number;
}

export function planTotals(views: LineView[]): PlanTotals {
  const sums = new Map<string, number>();
  for (const v of views) {
    if (v.totalCents !== null) {
      sums.set(v.currency, (sums.get(v.currency) ?? 0) + v.totalCents);
    }
  }
  return {
    sums: [...sums].map(([currency, cents]) => ({ currency, cents })),
    unpriced: views.filter((v) => v.totalCents === null).length,
    items: views.reduce((n, v) => n + v.line.qty, 0),
  };
}
