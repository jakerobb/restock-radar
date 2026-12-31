import type { Derived, Metric, Port } from '../api/types';
import type { LineView } from './plan';
import type { DerivedLine } from './planChecks';
import { POE_CLASSES } from './requirements';

/**
 * What a plan holds that isn't a store product, described by what the checks need to know of it:
 *   - devices and drops (a desktop, a TV, a NAS, wall drops to rooms): the port each needs;
 *   - third-party switches and gateways (a MikroTik switch, an OPNsense router): their ports and PoE, and what a switch
 *     that runs on PoE takes;
 *   - third-party racks: their height, width, posts and depth;
 *   - third-party access points: the port each needs, whether it is outdoors, and how much one covers.
 * Each counts in every check, finder and the topology like a product would, but has no price or stock, is never bought,
 * and is never offered by a finder.
 */

/** The kinds of port that can be described: copper, or an SFP-style cage. */
export const DEVICE_MEDIA = ['rj45', 'sfp', 'sfp+', 'sfp28'] as const;
export type DeviceMedia = (typeof DEVICE_MEDIA)[number];

export const MEDIA_LABEL: Record<DeviceMedia, string> = { rj45: 'RJ45', sfp: 'SFP', 'sfp+': 'SFP+', sfp28: 'SFP28' };

/** The speeds each kind of port can be given, in Mbps. A cage's speed is its kind's. */
export const MEDIA_SPEEDS: Record<DeviceMedia, readonly number[]> = {
  rj45: [100, 1000, 2500, 5000, 10000],
  sfp: [1000],
  'sfp+': [10000],
  sfp28: [25000],
};

export type DevicePoe = '' | (typeof POE_CLASSES)[number];

/** The most a powered device of each class can draw, in watts (IEEE 802.3af, at, bt Type 3 and Type 4): what one is taken to draw when no figure is given. */
export const POE_CLASS_WATTS: Record<(typeof POE_CLASSES)[number], number> = {
  PoE: 12.95,
  'PoE+': 25.5,
  'PoE++': 51,
  'PoE+++': 71.3,
};

/** The kinds of thing that can be described. */
export const DEVICE_KINDS = ['device', 'switch', 'gateway', 'rack', 'ap'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
/** The kinds of third-party equipment, as opposed to devices of any other sort. A share link gives a kind by its position here. */
export const GEAR_KINDS = ['switch', 'gateway', 'rack', 'ap'] as const;
export type GearKind = (typeof GEAR_KINDS)[number];

export const KIND_LABEL: Record<DeviceKind, string> = {
  device: 'Device',
  switch: 'Switch',
  gateway: 'Gateway',
  rack: 'Rack',
  ap: 'Access point',
};

/** The metrics that say how much floor area one access point covers, each in a unit of its own. */
export const AREA_METRICS = ['coverage_sqft', 'coverage_m2'] as const;
export type AreaMetric = (typeof AREA_METRICS)[number];
export const AREA_UNIT: Record<AreaMetric, string> = { coverage_sqft: 'ft²', coverage_m2: 'm²' };
const M2_PER_SQFT = 0.09290304;

interface Described {
  /** Tells them apart in this browser; not part of a share link. */
  id: string;
  /** What the user calls it ("Office drops", "NAS", "MikroTik CRS"); may be empty. */
  name: string;
  count: number;
}

/** A device or drop that needs a port. */
export interface EndDevice extends Described {
  kind: 'device';
  media: DeviceMedia;
  speedMbps: number;
  /** The PoE class it is powered by; '' for none. Only a copper port takes PoE. */
  poe: DevicePoe;
  /** What one draws over PoE, in watts; absent for the class's maximum. */
  watts?: number;
}

/** A run of alike ports on a third-party switch or gateway. */
export interface PortGroup {
  count: number;
  media: DeviceMedia;
  speedMbps: number;
  /** The PoE class the ports give out; '' for none. Only copper ports give PoE. */
  poe: DevicePoe;
}

/** A third-party switch, or a gateway (by its LAN ports; its WAN and the internet aren't modelled, as for a UniFi one). */
export interface NetGear extends Described {
  kind: 'switch' | 'gateway';
  ports: PortGroup[];
  /** PoE budget of one, in watts; absent when not known (then the PoE checks can't tell). */
  budgetW?: number;
  /** The PoE class a switch is powered by, on one of its copper ports; absent for one that runs on mains, as a gateway does. */
  poeIn?: (typeof POE_CLASSES)[number];
  /** What a switch powered by PoE draws itself, in watts, without what it passes on; absent for its class's maximum in all. */
  drawW?: number;
  /** Rack units one takes; 0 for one that sits on a shelf or desk. */
  rackUnits: number;
  /** 10 for one made for a 10-inch rack; absent for a 19-inch one. Only what is rack-mount has one. */
  widthIn?: 10;
  /** How deep one is, in mm; absent when not known. */
  depthMm?: number;
}

/** A third-party rack. */
export interface RackGear extends Described {
  kind: 'rack';
  /** Rack units it holds. */
  units: number;
  /** 10 for a 10-inch rack; absent for a 19-inch one. */
  widthIn?: 10;
  posts: 2 | 4;
  /** The farthest apart its posts can be set, in mm; absent when not known. */
  depthMm?: number;
}

/** A third-party access point, on one copper port. */
export interface ApGear extends Described {
  kind: 'ap';
  speedMbps: number;
  /** The PoE class it is powered by; '' for one that runs on mains. */
  poe: DevicePoe;
  /** What one draws over PoE, in watts; absent for the class's maximum. */
  watts?: number;
  /** Set for one that is outdoors, which covers no indoor area. */
  outdoor?: true;
  /** The floor area one covers, in the unit it was given in; absent when not known. */
  coverage?: { size: number; metric: AreaMetric };
}

export type PlanDevice = EndDevice | NetGear | RackGear | ApGear;

export const MAX_DEVICES = 20;
export const MAX_DEVICE_COUNT = 99;
export const MAX_DEVICE_NAME = 40;
/** The most runs of alike ports one switch or gateway can be given, and ports in one run. */
export const MAX_PORT_GROUPS = 6;
export const MAX_GROUP_PORTS = 64;
export const MAX_RACK_UNITS = 60;
export const MAX_DEPTH_MM = 2000;
export const MAX_BUDGET_W = 9999;
/** The most floor area one access point can be said to cover, in either unit. */
export const MAX_COVERAGE = 99999;

/** Starting points for the device form: they fill the fields, and the device is kept as those fields. */
export const DEVICE_PRESETS: readonly { label: string; device: Omit<EndDevice, 'id' | 'count'> }[] = [
  { label: 'Wall drop', device: { kind: 'device', name: 'Wall drops', media: 'rj45', speedMbps: 1000, poe: '' } },
  { label: 'Desktop', device: { kind: 'device', name: 'Desktop', media: 'rj45', speedMbps: 1000, poe: '' } },
  { label: 'TV or console', device: { kind: 'device', name: 'TV', media: 'rj45', speedMbps: 1000, poe: '' } },
  { label: 'NAS', device: { kind: 'device', name: 'NAS', media: 'rj45', speedMbps: 10000, poe: '' } },
  { label: 'Server (SFP+)', device: { kind: 'device', name: 'Server', media: 'sfp+', speedMbps: 10000, poe: '' } },
  {
    label: 'PoE camera or phone',
    device: { kind: 'device', name: 'PoE device', media: 'rj45', speedMbps: 100, poe: 'PoE' },
  },
];

export const newDeviceId = (): string => Math.random().toString(36).slice(2, 10);

const cleanText = (raw: unknown): string =>
  typeof raw !== 'string'
    ? ''
    : Array.from(
        raw
          .replace(/\p{Cc}+/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      )
        .slice(0, MAX_DEVICE_NAME)
        .join('')
        .trim();

/** A whole number from lo to hi, or the fallback for anything else. */
const intIn = (raw: unknown, lo: number, hi: number, fallback: number): number =>
  typeof raw === 'number' && Number.isFinite(raw) ? Math.min(hi, Math.max(lo, Math.round(raw))) : fallback;
/** A positive whole number no more than hi (a fraction rounded up to 1 at least), or undefined; with hi Infinity, any positive number as it is. */
const positive = (raw: unknown, hi: number): number | undefined =>
  typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? hi === Infinity
      ? raw
      : Math.min(hi, Math.max(1, Math.round(raw)))
    : undefined;

const mediaOf = (raw: unknown): DeviceMedia | undefined => DEVICE_MEDIA.find((m) => m === raw);
/** A speed the port can have: the one given if it can, else 1 GbE if that is one, else its only speed. */
const speedFor = (media: DeviceMedia, raw: unknown): number =>
  typeof raw === 'number' && MEDIA_SPEEDS[media].includes(raw)
    ? raw
    : MEDIA_SPEEDS[media].includes(1000)
      ? 1000
      : MEDIA_SPEEDS[media][0]!;
const poeFor = (media: DeviceMedia, raw: unknown): DevicePoe =>
  media === 'rj45' ? (POE_CLASSES.find((c) => c === raw) ?? '') : '';
/** Watts drawn over PoE of a class: kept to one decimal (rounded so no float's tail is left), and no more than the class allows. */
const drawFor = (cls: (typeof POE_CLASSES)[number], raw: unknown): number | undefined => {
  const given = positive(raw, Infinity);
  return given === undefined ? undefined : Math.min(POE_CLASS_WATTS[cls], Math.max(0.1, Math.round(given * 10) / 10));
};
/** The most a switch powered by PoE can pass on, in whole watts: what its class allows, less what it draws itself. */
export const maxPassedOn = (cls: (typeof POE_CLASSES)[number], drawW = 0): number =>
  Math.floor(POE_CLASS_WATTS[cls] - drawW);
/** The run of ports a switch powered by PoE takes its power on: the first copper one that gives none out, else the first copper one. */
const inputGroup = (ports: readonly PortGroup[]): PortGroup | undefined =>
  ports.find((g) => g.media === 'rj45' && !g.poe) ?? ports.find((g) => g.media === 'rj45');
const idOf = (raw: unknown): string => (typeof raw === 'string' && /^[a-z0-9]{1,16}$/.test(raw) ? raw : newDeviceId());

function cleanCoverage(raw: unknown): ApGear['coverage'] {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const size = positive(r.size, MAX_COVERAGE);
  const unit = AREA_METRICS.find((m) => m === r.metric);
  return size !== undefined && unit ? { size, metric: unit } : undefined;
}

function cleanGroup(raw: unknown): PortGroup | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const media = mediaOf(r.media);
  if (!media) {
    return null;
  }
  return {
    count: intIn(r.count, 1, MAX_GROUP_PORTS, 1),
    media,
    speedMbps: speedFor(media, r.speedMbps),
    poe: poeFor(media, r.poe),
  };
}

/**
 * A device or piece of equipment as it is kept, or null for anything that doesn't describe one: the name trimmed, numbers
 * clamped, PoE only on copper. What was kept before kinds existed is a device.
 */
export function cleanDevice(raw: unknown): PlanDevice | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const base = { id: idOf(r.id), name: cleanText(r.name), count: intIn(r.count, 1, MAX_DEVICE_COUNT, 1) };
  const kind = r.kind === undefined ? 'device' : DEVICE_KINDS.find((k) => k === r.kind);
  const depthMm = positive(r.depthMm, MAX_DEPTH_MM);
  const width = r.widthIn === 10 ? { widthIn: 10 as const } : {};
  switch (kind) {
    case 'device': {
      const media = mediaOf(r.media);
      if (!media) {
        return null;
      }
      const poe = poeFor(media, r.poe);
      const watts = poe ? drawFor(poe, r.watts) : undefined;
      return {
        ...base,
        kind,
        media,
        speedMbps: speedFor(media, r.speedMbps),
        poe,
        ...(watts !== undefined ? { watts } : {}),
      };
    }
    case 'switch':
    case 'gateway': {
      const ports = (Array.isArray(r.ports) ? r.ports : [])
        .map(cleanGroup)
        .filter((g): g is PortGroup => g !== null)
        .slice(0, MAX_PORT_GROUPS);
      if (ports.length === 0) {
        return null;
      }
      const poeIn = kind === 'switch' && inputGroup(ports) ? POE_CLASSES.find((c) => c === r.poeIn) : undefined;
      const drawW = poeIn && drawFor(poeIn, r.drawW);
      const most = poeIn ? maxPassedOn(poeIn, drawW) : MAX_BUDGET_W;
      const budgetW = ports.some((g) => g.poe) && most > 0 ? positive(r.budgetW, most) : undefined;
      const rackUnits = intIn(r.rackUnits, 0, MAX_RACK_UNITS, 0);
      return {
        ...base,
        kind,
        ports,
        ...(budgetW !== undefined ? { budgetW } : {}),
        ...(poeIn ? { poeIn } : {}),
        ...(drawW !== undefined ? { drawW } : {}),
        rackUnits,
        ...(rackUnits > 0 ? width : {}),
        ...(depthMm !== undefined ? { depthMm } : {}),
      };
    }
    case 'rack':
      return {
        ...base,
        kind,
        units: intIn(r.units, 1, MAX_RACK_UNITS, 12),
        ...width,
        posts: r.posts === 2 ? 2 : 4,
        ...(depthMm !== undefined ? { depthMm } : {}),
      };
    case 'ap': {
      const poe = poeFor('rj45', r.poe);
      const watts = poe ? drawFor(poe, r.watts) : undefined;
      const coverage = cleanCoverage(r.coverage);
      return {
        ...base,
        kind,
        speedMbps: speedFor('rj45', r.speedMbps),
        poe,
        ...(watts !== undefined ? { watts } : {}),
        ...(r.outdoor === true ? { outdoor: true as const } : {}),
        ...(coverage ? { coverage } : {}),
      };
    }
    default:
      return null;
  }
}

/** The devices in a list, skipping what isn't one and giving repeated ids new ones. */
export function parseDevices(list: unknown): PlanDevice[] {
  if (!Array.isArray(list)) {
    return [];
  }
  const out: PlanDevice[] = [];
  const ids = new Set<string>();
  for (const item of list) {
    const d = cleanDevice(item);
    if (!d) {
      continue;
    }
    if (ids.has(d.id)) {
      d.id = newDeviceId();
    }
    ids.add(d.id);
    out.push(d);
    if (out.length >= MAX_DEVICES) {
      break;
    }
  }
  return out;
}

/** "1 GbE", "2.5 GbE", "100 Mbps". */
export const speedLabel = (mbps: number): string => (mbps >= 1000 ? `${mbps / 1000} GbE` : `${mbps} Mbps`);

/** A PoE class and what is drawn over it, as "PoE+ (8 W)" or "PoE+ (up to 25.5 W)". */
const poeDraw = (cls: (typeof POE_CLASSES)[number], watts: number | undefined): string =>
  `${cls} (${watts !== undefined ? `${watts} W` : `up to ${POE_CLASS_WATTS[cls]} W`})`;

/** What a device's port is, as "RJ45 1 GbE, PoE+ (up to 25.5 W)". */
export function portSummary(d: Pick<EndDevice, 'media' | 'speedMbps' | 'poe' | 'watts'>): string {
  const poe = d.poe ? `, ${poeDraw(d.poe, d.watts)}` : '';
  return `${MEDIA_LABEL[d.media]} ${speedLabel(d.speedMbps)}${poe}`;
}

/** A run of ports, as "8 × RJ45 1 GbE PoE+". */
export const groupSummary = (g: PortGroup): string =>
  `${g.count} × ${MEDIA_LABEL[g.media]} ${speedLabel(g.speedMbps)}${g.poe ? ` ${g.poe}` : ''}`;

/** What something described is, in a line: its port, its ports, or its size. */
export function deviceSummary(d: PlanDevice): string {
  switch (d.kind) {
    case 'device':
      return portSummary(d);
    case 'switch':
    case 'gateway': {
      const parts = [
        `${d.kind === 'gateway' ? 'LAN ' : ''}${d.ports.map(groupSummary).join(', ')}`,
        d.ports.some((g) => g.poe) && (d.budgetW !== undefined ? `${d.budgetW} W PoE budget` : 'PoE budget not given'),
        d.poeIn && `powered by ${poeDraw(d.poeIn, d.drawW)}`,
        d.rackUnits > 0 ? `${d.rackUnits}U ${d.widthIn ? '10-inch ' : ''}rack-mount` : 'desktop',
      ];
      return parts.filter(Boolean).join('; ');
    }
    case 'rack':
      return `${d.units}U, ${d.widthIn ? '10-inch, ' : ''}${d.posts}-post${d.depthMm !== undefined ? `, up to ${d.depthMm} mm deep` : ''}`;
    case 'ap':
      return [
        portSummary({ ...d, media: 'rj45' }),
        d.outdoor ? 'outdoor' : 'indoor',
        d.coverage
          ? `covers ${d.coverage.size.toLocaleString()} ${AREA_UNIT[d.coverage.metric]}`
          : 'coverage not given',
      ].join('; ');
  }
}

/** What something described is called in the checks and the topology: its name, or what it is. */
export function deviceTitle(d: PlanDevice): string {
  if (d.name) {
    return d.name;
  }
  switch (d.kind) {
    case 'device':
      return `${MEDIA_LABEL[d.media]} ${speedLabel(d.speedMbps)} device`;
    case 'switch':
      return `${d.ports.reduce((n, g) => n + g.count, 0)}-port switch`;
    case 'gateway':
      return 'Gateway';
    case 'rack':
      return `${d.units}U rack`;
    case 'ap':
      return 'Access point';
  }
}

/** A described line's ref. It names no region (nothing before the slash), so it is never counted as one of the plan's stores. */
const refOf = (d: PlanDevice) => `/device-${d.id}`;
const DEVICE_SKU = 'device';
/** A described line's key, as `lineKey` has it. */
export const deviceKey = (d: PlanDevice): string => `${refOf(d)}:${DEVICE_SKU}`;

export const isDescribed = (l: DerivedLine): boolean => l.view.line.ref.startsWith('/device-');

const metric = (name: string, value: number, unit = ''): Metric => ({ name, value, unit, at_least: false, raw: '' });
/** The width of rack that something described is, or goes in. */
const widthMetric = (d: NetGear | RackGear): Metric => metric('rack_width_in', d.widthIn ?? 19, 'in');

/** What an access point covers, in both units, since the area to cover is given in the region's. */
function coverageMetrics({ coverage }: ApGear): Metric[] {
  if (!coverage) {
    return [];
  }
  const { size } = coverage;
  const inSqft = coverage.metric === 'coverage_sqft';
  return [
    metric('coverage_sqft', inSqft ? size : size / M2_PER_SQFT, 'ft²'),
    metric('coverage_m2', inSqft ? size * M2_PER_SQFT : size, 'm²'),
  ];
}

const portOf = (
  media: DeviceMedia,
  speedMbps: number,
  count: number,
  poe: DevicePoe,
  direction: 'in' | 'out',
): Port => ({
  label: `${speedLabel(speedMbps)} ${MEDIA_LABEL[media]}`,
  media,
  role: 'data',
  count,
  max_speed_mbps: speedMbps,
  speeds_mbps: [speedMbps],
  poe_class: poe,
  poe_direction: poe ? direction : '',
});

/** The ports of a described switch or gateway; on one powered by PoE, one of the copper ports takes the power in, and is its way up. */
function gearPorts(d: NetGear): Port[] {
  const input = d.poeIn && inputGroup(d.ports);
  return [
    ...(d.poeIn && input ? [portOf('rj45', input.speedMbps, 1, d.poeIn, 'in')] : []),
    ...d.ports
      .map((g) => portOf(g.media, g.speedMbps, g === input ? g.count - 1 : g.count, g.poe, 'out'))
      .filter((p) => p.count > 0),
  ];
}

/** The specification something described stands for: its ports, PoE and rack facts, and nothing else. */
function derivedOf(d: PlanDevice): Derived {
  const base: Derived = {
    region: '',
    product_id: '',
    slug: '',
    title: deviceTitle(d),
    category: '',
    version: 0,
    derived_at: '',
    ports: [],
    poe_budget: [],
    poe_max_class: '',
    radios: [],
    power: [],
    metrics: [],
    rack: { mountable: false, units: 0, full_depth: false },
    dims: { min_mm: 0, mid_mm: 0, max_mm: 0 },
    known: { ports: false, poe: false, radios: false, rack: false, dims: false },
    issues: [],
    overridden: { ports: false, poe_budget: false, radios: false, rack: false, dims: false, metrics: [] },
  };
  switch (d.kind) {
    case 'device':
    case 'ap': {
      const watts = d.poe ? (d.watts ?? POE_CLASS_WATTS[d.poe]) : null;
      return {
        ...base,
        ports: [portOf(d.kind === 'ap' ? 'rj45' : d.media, d.speedMbps, 1, d.poe, 'in')],
        // Mains power is left out: a device's plug isn't the plan's to count, any more than its price.
        power: d.poe ? [{ kind: 'poe', poe_class: d.poe, detail: '' }] : [],
        metrics: [
          ...(watts === null ? [] : [metric('power_draw_max_w', watts, 'W')]),
          ...(d.kind === 'ap' ? coverageMetrics(d) : []),
        ],
        known: { ...base.known, ports: true, poe: true },
      };
    }
    case 'switch':
    case 'gateway':
      return {
        ...base,
        ports: gearPorts(d),
        // Unless it runs on PoE, it takes an outlet like any switch or gateway.
        power: [d.poeIn ? { kind: 'poe', poe_class: d.poeIn, detail: '' } : { kind: 'ac', poe_class: '', detail: '' }],
        metrics: [
          ...(d.budgetW !== undefined ? [metric('poe_budget_w', d.budgetW, 'W')] : []),
          // With no draw given it is taken to draw all its class allows, what it passes on included.
          ...(d.poeIn
            ? [
                d.drawW !== undefined
                  ? metric('power_draw_excl_poe_w', d.drawW, 'W')
                  : metric('power_draw_max_w', POE_CLASS_WATTS[d.poeIn], 'W'),
              ]
            : []),
          ...(d.rackUnits > 0 ? [widthMetric(d)] : []),
        ],
        rack: { mountable: d.rackUnits > 0, units: d.rackUnits, full_depth: false },
        ...(d.depthMm !== undefined ? { dims: { min_mm: 0, mid_mm: 0, max_mm: d.depthMm, depth_mm: d.depthMm } } : {}),
        known: { ...base.known, ports: true, poe: true, rack: true, dims: d.depthMm !== undefined },
      };
    case 'rack':
      return {
        ...base,
        metrics: [
          metric('rack_capacity_u', d.units, 'U'),
          widthMetric(d),
          metric('rack_posts', d.posts),
          ...(d.depthMm !== undefined ? [metric('rack_mount_depth_max_mm', d.depthMm, 'mm')] : []),
        ],
      };
  }
}

/** Something described as a line the checks take like any other: always to hand (nothing to buy), with no price. */
export function deviceLine(d: PlanDevice): DerivedLine {
  const view: LineView = {
    line: { ref: refOf(d), sku: DEVICE_SKU, qty: d.count, addedCents: null, owned: d.count },
    unitCents: null,
    totalCents: null,
    buy: 0,
    currency: 'USD',
    state: 'in',
    wasCents: null,
  };
  return {
    view,
    derived: derivedOf(d),
    label: deviceTitle(d),
    ...(d.kind === 'switch' || d.kind === 'gateway' ? { stands: d.kind } : {}),
    ...(d.kind === 'ap' ? { ap: d.outdoor ? ('outdoor' as const) : ('indoor' as const) } : {}),
  };
}

export const deviceLines = (devices: readonly PlanDevice[]): DerivedLine[] => devices.map(deviceLine);
