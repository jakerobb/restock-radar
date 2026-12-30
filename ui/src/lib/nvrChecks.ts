import type { Derived } from '../api/types';
import { cameraMbps, ENCODING_NOTE } from './cameraBitrate';
import {
  DRIVE_SIZES_TB,
  driveBays,
  driveOf,
  fixedStorageTb,
  formatTb,
  INCLUDED_DRIVE_TB,
  raidOptions,
  retentionDays,
} from './nvrStorage';
import type { DerivedLine, DetailRow, PlanCheck } from './planChecks';

/** The resolution classes an NVR states its camera capacity in. */
export type CameraClass = 'hd' | '2k' | '4k';
export const CAMERA_CLASSES: readonly CameraClass[] = ['4k', '2k', 'hd'];
export const CLASS_LABEL: Record<CameraClass, string> = { hd: 'HD', '2k': '2K', '4k': '4K' };

/** Store categories that hold cameras (and doorbells), as opposed to recorders, sensors and accessories. */
export const CAMERA_CATEGORIES = new Set([
  'physical-security-bullet',
  'physical-security-compact',
  'physical-security-dome-turret',
  'physical-security-doorbells',
  'physical-security-ptz',
]);

const metric = (d: Derived | null, n: string): number | null => {
  const v = d?.metrics.find((m) => m.name === n)?.value;
  return typeof v === 'number' && v > 0 ? v : null;
};

/** How many cameras of each class an NVR manages, as it states them; a class it doesn't state is missing. */
export function nvrCapacity(d: Derived | null): Partial<Record<CameraClass, number>> {
  const out: Partial<Record<CameraClass, number>> = {};
  for (const c of CAMERA_CLASSES) {
    const n = metric(d, `nvr_cameras_${c}`);
    if (n !== null) {
      out[c] = n;
    }
  }
  return out;
}

export const isNvr = (d: Derived | null): boolean => Object.keys(nvrCapacity(d)).length > 0;

/** Maps a sensor's megapixels to the class the NVRs count it in (up to HD's 2 MP, 2K's 4 MP, else 4K; a 5 MP camera counts as 4K, the safe side). */
export function cameraClass(megapixels: number): CameraClass {
  if (megapixels <= 2.2) {
    return 'hd';
  }
  if (megapixels <= 4.2) {
    return '2k';
  }
  return '4k';
}

/** Whether a line is a camera: its class when its resolution is known, null when it is a camera of unknown resolution, undefined when it isn't a camera. */
export function cameraOf(l: DerivedLine): CameraClass | null | undefined {
  if (isNvr(l.derived) || !CAMERA_CATEGORIES.has(l.view.product?.category ?? '')) {
    return undefined;
  }
  const mp = metric(l.derived, 'camera_megapixels');
  return mp === null ? null : cameraClass(mp);
}

export interface NvrStats {
  /** Cameras no NVR has room for. */
  unplaced: number;
  /** Capacity left across the NVRs, in whole NVRs' worth (0.45 is 45% of one). */
  spare: number;
  /** The class `room` is counted in: the highest resolution among the plan's cameras (4K when none is known). */
  benchmark: CameraClass;
  /** How many more cameras of the `benchmark` class the NVRs have room for. */
  room: number;
}

const pct = (f: number) => `${Math.round(f * 100)}%`;
const EPS = 1e-9;

interface Unit {
  line: DerivedLine;
  caps: Partial<Record<CameraClass, number>>;
  used: number;
  counts: Record<CameraClass, number>;
  /** What the cameras on it record at together, in Mbps. */
  mbps: number;
  /** The drives in it, in TB, as the plan's drives were dealt to it. */
  drives: number[];
  /** The rated workload of each of `drives`, in TB a year; null where the drive doesn't state one. */
  ratings: (number | null)[];
}

/**
 * Whether the plan's NVRs can manage its cameras. Each camera takes 1/capacity of an NVR for its class
 * ("(60) HD, (30) 2K, (18) 4K": a 4K camera is 1/18 of a UNVR, a 2K one 1/30), which is a rough, linear
 * estimate. Cameras are placed biggest class first, filling the largest NVR before the next. With `keepDays`, also whether the
 * storage holds that many days of footage.
 */
export function nvrCheck(lines: DerivedLine[], keepDays?: number): PlanCheck[] {
  const counts: Record<CameraClass, number> = { hd: 0, '2k': 0, '4k': 0 };
  const rates: Record<CameraClass, number[]> = { hd: [], '2k': [], '4k': [] };
  let unknown = 0;
  for (const l of lines) {
    const c = cameraOf(l);
    if (c === undefined) {
      continue;
    }
    if (c === null) {
      unknown += l.view.line.qty;
    } else {
      counts[c] += l.view.line.qty;
      for (let i = 0; i < l.view.line.qty; i++) {
        rates[c].push(cameraMbps(l.derived) ?? 0);
      }
    }
  }
  const known = counts.hd + counts['2k'] + counts['4k'];
  const cameras = known + unknown;
  if (cameras === 0) {
    return [];
  }
  const s = (n: number) => (n === 1 ? '' : 's');

  const units: Unit[] = lines
    .filter((l) => isNvr(l.derived))
    .flatMap((l) =>
      Array.from({ length: l.view.line.qty }, () => ({
        line: l,
        caps: nvrCapacity(l.derived),
        used: 0,
        counts: { hd: 0, '2k': 0, '4k': 0 },
        mbps: 0,
        drives: [],
        ratings: [],
      })),
    );
  if (units.length === 0) {
    return [
      {
        id: 'nvr',
        label: 'Protect controller (NVR)',
        verdict: 'warn',
        nvrShortfall: true,
        text: `${cameras} camera${s(cameras)} in the plan, and no NVR (Protect controller) to record ${cameras === 1 ? 'it' : 'them'}.`,
      },
    ];
  }

  // An NVR that can't be bought now gives no capacity to count on.
  const unavailable = lines.filter((l) => isNvr(l.derived) && l.view.state !== 'in');
  const stock: PlanCheck[] =
    unavailable.length === 0
      ? []
      : [
          {
            id: 'nvr-stock',
            label: 'NVR stock',
            verdict: 'warn',
            nvrShortfall: true,
            text: `${unavailable.map((l) => l.label ?? l.view.product?.title ?? l.view.line.ref).join(', ')} ${unavailable.length === 1 && unavailable[0]!.view.line.qty === 1 ? "isn't" : "aren't"} in stock, so the camera capacity ${unavailable.length === 1 ? 'it gives' : 'they give'} can't be had now.`,
          },
        ];

  // Cameras go on the biggest NVR until it is full, and only then on the next: separate Protect controllers
  // share nothing (facial recognition data, alarm settings), so using more of them than needed costs usability.
  const WEIGHT: Record<CameraClass, number> = { hd: 1, '2k': 2, '4k': 3.3 };
  const size = (u: Unit) => Math.max(0, ...CAMERA_CLASSES.map((c) => (u.caps[c] ?? 0) * WEIGHT[c]));
  units.sort((a, b) => size(b) - size(a));
  let unplaced = 0;
  for (const c of CAMERA_CLASSES) {
    for (let i = 0; i < counts[c]; i++) {
      const fit = units.filter((u) => u.caps[c] !== undefined && u.used + 1 / u.caps[c]! <= 1 + EPS)[0];
      if (!fit) {
        unplaced++;
        continue;
      }
      fit.used += 1 / fit.caps[c]!;
      fit.counts[c]++;
      fit.mbps += rates[c][i] ?? 0;
    }
  }
  const spare = units.reduce((n, u) => n + Math.max(0, 1 - u.used), 0);
  const benchmark: CameraClass = CAMERA_CLASSES.find((c) => counts[c] > 0) ?? '4k'; // CAMERA_CLASSES runs highest first
  const room = units.reduce(
    (n, u) =>
      n + (u.caps[benchmark] === undefined ? 0 : Math.floor(Math.max(0, 1 - u.used) * u.caps[benchmark]! + EPS)),
    0,
  );
  const stats: NvrStats = { unplaced, spare, benchmark, room };
  const many = units.length > 1;
  const spilled = units.filter((u) => u.used > 0).length > 1;
  const spillNote =
    ' Cameras are spread over several NVRs, which works, but they share no facial recognition data, alarm settings or the like.';
  dealDrives(lines, units);
  const storage = [
    ...storageCheck(units),
    ...(keepDays === undefined ? [] : retentionCheck(units, keepDays, unknown)),
    ...workloadCheck(units),
  ];
  const detail = units.map((u, i) => {
    const mix = CAMERA_CLASSES.filter((c) => u.counts[c] > 0).map((c) => `${u.counts[c]} × ${CLASS_LABEL[c]}`);
    return {
      title: `${u.line.label ?? u.line.view.product?.title ?? u.line.view.line.ref}${many ? ` (${i + 1} of ${units.length})` : ''}`,
      rows: [
        mix.length > 0
          ? `${mix.join(', ')}: ${pct(u.used)} of its camera capacity used, ${pct(Math.max(0, 1 - u.used))} left`
          : 'No cameras on it',
        ...storageRows(u, unknown > 0),
      ],
    };
  });

  if (unplaced > 0) {
    return [
      ...stock,
      {
        id: 'nvr',
        label: 'Protect controller (NVR)',
        verdict: 'bad',
        nvrShortfall: true,
        nvr: stats,
        detail,
        text: `${unplaced} of ${cameras} cameras have no room on the plan's ${many ? 'NVRs' : 'NVR'}.`,
      },
      ...storage,
    ];
  }
  const used = units.length - spare;
  const text = `${cameras} camera${s(cameras)} use${cameras === 1 ? 's' : ''} ${pct(used / units.length)} of the NVR${many ? 's’ combined' : '’s'} capacity.`;
  if (unknown > 0) {
    return [
      ...stock,
      {
        id: 'nvr',
        label: 'Protect controller (NVR)',
        verdict: 'unknown',
        nvr: stats,
        detail,
        text: `Can't tell for ${unknown} camera${s(unknown)} whose resolution isn't known. The other ${known} use ${pct(used / units.length)} of the NVR${many ? 's’ combined' : '’s'} capacity.${spilled ? spillNote : ''}`,
      },
      ...storage,
    ];
  }
  return [
    ...stock,
    {
      id: 'nvr',
      label: 'Protect controller (NVR)',
      verdict: spilled ? 'warn' : 'ok',
      nvr: stats,
      detail,
      text: spilled ? text + spillNote : text,
    },
    ...storage,
  ];
}

/**
 * Hands out the plan's drives to the NVRs that take them, one at a time round the NVRs so that each gets its share
 * (drives for each of two NVRs are four in the plan, two apiece), largest first, up to the bays. The M.2 SSDs sold with a
 * gateway go the same way, one to a gateway. An NVR with neither has the storage it comes with, if it has any.
 */
function dealDrives(lines: DerivedLine[], units: Unit[]): void {
  type Drive = { tb: number; rating: number | null };
  const pools = { bay: [] as Drive[], m2: [] as Drive[] };
  for (const l of lines) {
    const d = driveOf(l.view.line.sku);
    const rating = metric(l.derived, 'drive_workload_tb_year');
    if (d) {
      for (let i = 0; i < l.view.line.qty; i++) {
        pools[d.kind].push({ tb: d.tb, rating });
      }
    }
  }
  const deal = (pool: Drive[], takers: { u: Unit; cap: number }[]) => {
    pool.sort((a, b) => b.tb - a.tb);
    let at = 0;
    for (const drive of pool) {
      for (let tried = 0; tried < takers.length; tried++) {
        const t = takers[at++ % takers.length]!;
        if (t.u.drives.length < t.cap) {
          t.u.drives.push(drive.tb);
          t.u.ratings.push(drive.rating);
          break;
        }
      }
    }
  };
  const slot = (u: Unit) => ((u.line.view.product?.linked ?? []).some((x) => x.slug.startsWith('uacc-ssd')) ? 1 : 0);
  deal(
    pools.bay,
    units.map((u) => ({ u, cap: driveBays(u.line.derived) })).filter((t) => t.cap > 0),
  );
  deal(
    pools.m2,
    units.map((u) => ({ u, cap: driveBays(u.line.derived) > 0 ? 0 : slot(u) })).filter((t) => t.cap > 0),
  );
  for (const u of units) {
    const included = INCLUDED_DRIVE_TB[u.line.view.product?.slug ?? ''];
    if (included && u.drives.length === 0) {
      u.drives.push(included);
      u.ratings.push(null);
    }
  }
}

/** Whether an NVR has somewhere to put storage: drive bays, or the slot for an SSD sold with it. */
const takesDrives = (u: Unit): boolean =>
  driveBays(u.line.derived) > 0 || (u.line.view.product?.linked ?? []).some((x) => x.slug.startsWith('uacc-ssd'));

/**
 * Warns of an NVR that cameras are on and that has somewhere to put storage but none there. It is a warning only: Protect
 * allows it. An NVR whose specs say nothing about storage isn't judged. When no camera could be placed (their
 * resolutions aren't known), it warns only if no NVR has any.
 */
function storageCheck(units: Unit[]): PlanCheck[] {
  const empty = (u: Unit) => takesDrives(u) && u.drives.length === 0 && fixedStorageTb(u.line.derived) === 0;
  const recording = units.filter((u) => u.used > 0);
  const lacking = recording.length > 0 ? recording.filter(empty) : units.every(empty) ? units : [];
  if (lacking.length === 0) {
    return [];
  }
  const counts = new Map<string, number>();
  for (const u of lacking) {
    const title = u.line.label ?? u.line.view.product?.title ?? u.line.view.line.ref;
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  const names = [...counts].map(([title, n]) => (n > 1 ? `${n} × ${title}` : title)).join(', ');
  return [
    {
      id: 'nvr-storage',
      label: 'Recording storage',
      verdict: 'warn',
      text: `No storage in the plan for ${names}, so nothing is recorded there.`,
    },
  ];
}

/** What the storage in an NVR comes to, in TB, its drives protected as Protect does by default (the first of `raidOptions`). */
function effectiveTb(u: Unit): number {
  if (u.drives.length === 0) {
    return fixedStorageTb(u.line.derived);
  }
  const bays = driveBays(u.line.derived);
  return (bays > 0 ? (raidOptions(u.drives.length, bays)[0]?.usable ?? 1) : 1) * Math.min(...u.drives);
}

/** So many days as text, rounded down, so that a little short of the target never reads as the target. */
function wholeDays(n: number): string {
  const text = (n >= 10 ? Math.floor(n) : Math.floor(n * 10) / 10).toLocaleString('en-US');
  return `${text} day${text === '1' ? '' : 's'}`;
}

/** What would hold so many TB in an NVR short of it: its bays filled with the smallest size of drive that does. Empty for one without bays. */
function drivesFor(u: Unit, tb: number): string {
  const bays = driveBays(u.line.derived);
  const usable = raidOptions(bays, bays)[0]?.usable;
  if (usable === undefined) {
    return '';
  }
  const size = DRIVE_SIZES_TB.find((s) => s * usable >= tb);
  if (size === undefined) {
    return ` Even ${bays === 1 ? 'a' : `${bays} ×`} ${formatTb(Math.max(...DRIVE_SIZES_TB))} drive${bays === 1 ? '' : 's'} would hold less than that.`;
  }
  return ` ${bays === 1 ? 'A' : `${bays} ×`} ${formatTb(size)} drive${bays === 1 ? '' : 's'} would hold about ${wholeDays(retentionDays(size * usable, u.mbps))}.`;
}

/**
 * Whether each NVR that cameras are on holds the days of footage the plan asks for. Falling short is a warning, not a
 * failure, since the cameras' bitrates are estimates. Cameras of unknown resolution can't be counted, so with any in the
 * plan, storage that is enough for the rest is "can't tell", as is an NVR whose specs say nothing about storage.
 */
function retentionCheck(units: Unit[], keepDays: number, unknown: number): PlanCheck[] {
  const recording = units.filter((u) => u.mbps > 0);
  if (recording.length === 0) {
    return [];
  }
  const label = 'Days of footage';
  const wanted = wholeDays(keepDays);
  const name = (u: Unit) => u.line.label ?? u.line.view.product?.title ?? u.line.view.line.ref;
  const known = recording.filter((u) => takesDrives(u) || effectiveTb(u) > 0);
  const held = known.map((u) => ({ u, held: retentionDays(effectiveTb(u), u.mbps) }));
  const short = held.filter((h) => h.held < keepDays);
  if (short.length > 0) {
    const text = short.map(({ u, held: n }) => {
      const has = n > 0 ? `holds about ${wholeDays(n)}` : 'has no storage';
      return `${name(u)} ${has}, short of the ${wanted} you want.${drivesFor(u, (keepDays * u.mbps * 86400) / 8e6)}`;
    });
    return [{ id: 'nvr-retention', label, verdict: 'warn', text: `${[...new Set(text)].join(' ')} ${ENCODING_NOTE}` }];
  }
  if (known.length < recording.length) {
    const names = [...new Set(recording.filter((u) => !known.includes(u)).map(name))].join(', ');
    return [
      {
        id: 'nvr-retention',
        label,
        verdict: 'unknown',
        text: `Can't tell whether ${names} would keep ${wanted}, as the specs don't say what storage it has.`,
      },
    ];
  }
  const least = Math.min(...held.map((h) => h.held));
  const enough = `The storage holds about ${wholeDays(least)}, enough for the ${wanted} you want`;
  return [
    unknown > 0
      ? {
          id: 'nvr-retention',
          label,
          verdict: 'unknown',
          text: `${enough}, not counting cameras of unknown resolution. ${ENCODING_NOTE}`,
        }
      : { id: 'nvr-retention', label, verdict: 'ok', text: `${enough}. ${ENCODING_NOTE}` },
  ];
}

/** What recording at mbps around the clock writes in a year, in TB (decimal, as drives are rated). */
export const tbPerYear = (mbps: number): number => (mbps * 86400 * 365) / 8e6;

/**
 * Warns of an NVR whose cameras would write more to each of its drives in a year than the drives are rated for (the
 * Basic Capacity drives' 180 TB a year is about 46 Mbps around the clock), going by what they record with Super Encoding. Each drive takes the footage over the drives'
 * worth of storage the array leaves (`usable`): all of it on one drive or a mirror, 1/(n-1) in RAID 5 (its share of
 * the data and of the parity), 2/n in RAID 10. The array is taken to be the one Protect makes by default, the first of
 * `raidOptions`. Cameras of unknown resolution aren't counted, nor drives that state no rating.
 */
function workloadCheck(units: Unit[]): PlanCheck[] {
  const over: string[] = [];
  for (const u of units) {
    const bays = driveBays(u.line.derived);
    const rated = u.ratings.filter((r): r is number => r !== null);
    if (u.mbps <= 0 || rated.length === 0) {
      continue;
    }
    const usable = bays > 0 ? (raidOptions(u.drives.length, bays)[0]?.usable ?? 1) : 1;
    const level = bays > 0 ? (raidOptions(u.drives.length, bays)[0]?.level ?? '') : '';
    const perDrive = tbPerYear(u.mbps) / usable;
    const rating = Math.min(...rated);
    if (perDrive <= rating) {
      continue;
    }
    const title = u.line.label ?? u.line.view.product?.title ?? u.line.view.line.ref;
    over.push(
      `${title}: its cameras would write about ${Math.round(perDrive).toLocaleString('en-US')} TB a year to each drive${level ? ` (${level})` : ''}, more than the ${rating.toLocaleString('en-US')} TB a year ${u.drives.length === 1 ? 'its drive is' : 'its drives are'} rated for.`,
    );
  }
  if (over.length === 0) {
    return [];
  }
  return [
    {
      id: 'nvr-workload',
      label: 'Drive workload',
      verdict: 'warn',
      text: `${over.join(' ')} That is with Super Encoding on; without it, they could write twice as much. Drives worked past their rating wear out sooner; Enterprise drives are rated for 550 TB a year.`,
    },
  ];
}

const days = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString('en-US');

/** What an NVR's storage comes to: the drives, the effective storage for each way of protecting them, and how many days of its cameras' footage that is. */
function storageRows(u: Unit, someUnknown: boolean): DetailRow[] {
  const bays = driveBays(u.line.derived);
  const fixed = fixedStorageTb(u.line.derived);
  const m2 = (u.line.view.product?.linked ?? []).some((x) => x.slug.startsWith('uacc-ssd'));
  if (bays === 0 && !m2 && fixed === 0) {
    return [];
  }
  const retention = (tb: number) =>
    u.mbps > 0 ? `approximately ${days(retentionDays(tb, u.mbps))} days of footage` : 'no cameras on it to record';
  const encoding = u.mbps > 0 ? [ENCODING_NOTE] : [];
  const note = someUnknown && u.mbps > 0 ? ' (not counting cameras of unknown resolution)' : '';
  if (u.drives.length === 0) {
    if (bays === 0 && !m2) {
      return [`${formatTb(fixed)} of storage built in: ${retention(fixed)}${note}`, ...encoding];
    }
    return [
      bays > 0
        ? `No drives in the plan for its ${bays} bay${bays === 1 ? '' : 's'}, so it records nothing until some are added.`
        : 'No SSD in the plan, so it records nothing until one is added.',
    ];
  }
  const size = Math.min(...u.drives);
  const mixed = new Set(u.drives).size > 1;
  const raw = u.drives.reduce((a, b) => a + b, 0);
  const head = mixed
    ? `${u.drives.length} drives, ${formatTb(raw)} raw storage (counted at the smallest, ${formatTb(size)}, as drives of different sizes are in an array)`
    : `${u.drives.length} × ${formatTb(size)} drive${u.drives.length === 1 ? '' : 's'}, ${formatTb(raw)} raw storage`;
  const options = bays > 0 ? raidOptions(u.drives.length, bays) : [{ level: '', usable: 1 }];
  const items = options.map(
    (o) =>
      `${o.level ? `${o.level}: ` : ''}${formatTb(o.usable * size)} effective; ${retention(o.usable * size)}${note}`,
  );
  return [{ text: `${head}:`, items }, ...encoding];
}
