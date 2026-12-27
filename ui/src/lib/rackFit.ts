import { baseSlug } from './convertPlan';
import type { DerivedLine, PlanCheck } from './planChecks';
import {
  NEEDS_RACK_MOUNT,
  OPEN_FRAME_POSTS,
  panelUnits,
  RACK_MOUNTS,
  RACK_PANELS,
  RACK_UNITS,
  SHALLOW,
} from './rackMounts';

/** Equipment that goes in a rack: a line of the plan, how many of it, and the rack units each takes (null when not known). */
export interface RackItem {
  line: DerivedLine;
  name: string;
  count: number;
  /** 0 for what takes no space of its own: it sits in a rack-mount accessory, or beside the rails. */
  units: number | null;
}

/**
 * Rack equipment the store doesn't sell, described by its size alone: a server or a NAS of another make, say. It is
 * taken as one piece, which goes in one rack.
 */
export interface OtherGear {
  /** Rack units it takes. */
  units: number;
  /** How deep it is; any depth when absent. */
  depthMm?: number;
  /** Whether it needs a 4-post rack. */
  needs4?: boolean;
}

/** What the rack finders ask of the racks beyond what is in the plan. */
export interface RackFitOptions {
  other?: OtherGear;
  /** Rack units to leave free, for equipment that isn't in the plan yet. */
  free?: number;
}

/** One rack in the plan. */
export interface Rack {
  /** The plan line it is one of. */
  line: DerivedLine;
  name: string;
  /** Rack units it holds; null when not known. */
  capacity: number | null;
  posts: number | null;
  /** An open frame has nothing behind the equipment, so any depth goes. */
  open: boolean;
  /** A 10-inch rack, which the store sells none of; the others are 19-inch. */
  narrow: boolean;
  /** The farthest apart its posts can be set; null when not known, or for an open frame. */
  depthMm: number | null;
  used: number;
  holds: Map<string, number>;
}

/** How the racks came out, for the rack finders. */
export interface RackFitStats {
  /** The rack units the equipment takes, of known height. */
  needed: number;
  /** The rack units of all the racks together; null when a rack's height isn't known. */
  room: number | null;
  racks: Rack[];
}

/** The name of the equipment described by its size alone. */
export const OTHER_GEAR = 'other equipment';

/** How deep something is. When not `exact`, it is no deeper than `mm`, but may well be shallower. */
interface Depth {
  mm: number;
  exact: boolean;
}

type Fits = 'yes' | 'no' | 'unknown';

/** Anything at least this wide is as wide as a 19-inch rack, so its depth is one of the other two dimensions. */
const RACK_WIDE_MM = 430;

/** What a 10-inch rack takes, in mm: the opening between its posts, and the full width of a panel with its ears (10 inches). */
const NARROW_OPENING_MM = 222;
const NARROW_PANEL_MM = 254;

const metric = (l: DerivedLine, name: string): number | null =>
  l.derived?.metrics.find((m) => m.name === name)?.value ?? null;

export const isRack = (l: DerivedLine): boolean =>
  metric(l, 'rack_posts') !== null || metric(l, 'rack_open_frame') !== null;

/** How deep a device is, from its specs or what is stated here; null when not known. */
export function depthOf(l: DerivedLine): Depth | null {
  if (SHALLOW.has(baseSlug(l.view.product?.slug ?? ''))) {
    return { mm: 0, exact: false };
  }
  const d = l.derived?.known.dims ? l.derived.dims : null;
  if (!d) {
    return null;
  }
  if (d.depth_mm != null) {
    return { mm: d.depth_mm, exact: true };
  }
  return { mm: d.max_mm >= RACK_WIDE_MM ? d.mid_mm : d.max_mm, exact: false };
}

/** Rack equipment whose fit is stated in this app, by slug: all of it is made for a 19-inch rack. */
const isStated = (slug: string): boolean =>
  RACK_MOUNTS[slug] !== undefined ||
  NEEDS_RACK_MOUNT.has(slug) ||
  RACK_UNITS[slug] !== undefined ||
  RACK_PANELS.has(slug);

/**
 * Whether something goes in a 10-inch rack. What is described in the plan says so. A product does when it is no wider than the
 * opening between the posts, and doesn't when it is wider than a 10-inch panel; between the two, the store's figure may be with
 * or without the ears. Where the store's sizes don't say which is the width, both that could be must agree.
 */
export function fitsNarrow(l: DerivedLine): Fits {
  const width = metric(l, 'rack_width_in');
  if (width !== null) {
    return width <= 10 ? 'yes' : 'no';
  }
  if (isStated(baseSlug(l.view.product?.slug ?? ''))) {
    return 'no';
  }
  const d = l.derived?.known.dims ? l.derived.dims : null;
  if (!d) {
    return 'unknown';
  }
  // The smallest is taken for the height, which leaves the other two.
  const [least, most] = d.width_mm != null ? [d.width_mm, d.width_mm] : [d.mid_mm, d.max_mm];
  return most <= NARROW_OPENING_MM ? 'yes' : least > NARROW_PANEL_MM ? 'no' : 'unknown';
}

function fitsDepth(rack: Rack, depth: Depth | null): Fits {
  if (rack.open) {
    return 'yes';
  }
  if (rack.depthMm === null || depth === null) {
    return 'unknown';
  }
  if (depth.mm <= rack.depthMm) {
    return 'yes';
  }
  return depth.exact ? 'no' : 'unknown';
}

/** Whether rails that need `min` mm between posts can go in; yes when that can't be told, so nothing is claimed. */
const takesRails = (rack: Rack, min: number): boolean =>
  rack.posts !== 2 && (rack.open || rack.depthMm === null || rack.depthMm >= min);

const counted = (m: Map<string, number>): string[] => [...m].map(([name, n]) => (n > 1 ? `${n} × ${name}` : name));
const bump = (m: Map<string, number>, key: string, n = 1) => m.set(key, (m.get(key) ?? 0) + n);

function racksOf(lines: DerivedLine[]): Rack[] {
  return lines.filter(isRack).flatMap((l) => {
    const slug = baseSlug(l.view.product?.slug ?? '');
    const title = l.label ?? l.view.product?.title ?? l.view.line.ref;
    const open = metric(l, 'rack_open_frame') !== null;
    // A rack sold in several heights says which by its variant.
    const capacity = metric(l, 'rack_capacity_u') ?? panelUnits(l.view.line.sku);
    return Array.from({ length: l.view.line.qty }, (_, i) => ({
      line: l,
      name: l.view.line.qty > 1 ? `${title} #${i + 1}` : title,
      capacity,
      posts: metric(l, 'rack_posts') ?? OPEN_FRAME_POSTS[slug] ?? null,
      open,
      narrow: metric(l, 'rack_width_in') === 10,
      depthMm: open ? null : metric(l, 'rack_mount_depth_max_mm'),
      used: 0,
      holds: new Map<string, number>(),
    }));
  });
}

/**
 * Whether what goes in a rack fits the racks in the plan: rack units, width, depth and number of posts. Each unit of equipment
 * is put in a rack, the pickiest first, in the shallowest that suits it. Equipment that fits but can't go on its own rails, or
 * is 10-inch in a 19-inch rack, is noted, which doesn't count against the plan. Nothing is said when the plan has no rack.
 */
export function rackFitCheck(lines: DerivedLine[], items: RackItem[], opts: RackFitOptions = {}): PlanCheck[] {
  const racks = racksOf(lines);
  if (racks.length === 0) {
    return [];
  }

  const anyNarrow = racks.some((r) => r.narrow);
  const units = items
    .flatMap((item) => {
      const needs4 = metric(item.line, 'rack_requires_4_post') !== null;
      const rails = item.units ? metric(item.line, 'rack_rails_min_depth_mm') : null;
      return Array.from({ length: item.count }, () => ({
        name: item.name,
        units: item.units,
        depth: depthOf(item.line),
        narrow: fitsNarrow(item.line),
        needs4,
        rails,
      }));
    })
    .concat(
      opts.other
        ? [
            {
              name: OTHER_GEAR,
              units: opts.other.units,
              depth: opts.other.depthMm ? { mm: opts.other.depthMm, exact: true } : { mm: 0, exact: false },
              narrow: 'no' as Fits,
              needs4: !!opts.other.needs4,
              rails: null,
            },
          ]
        : [],
    )
    .sort(
      (a, b) =>
        // What only a 19-inch rack takes goes first, so what could go in either doesn't use up its room.
        (anyNarrow ? Number(b.narrow === 'no') - Number(a.narrow === 'no') : 0) ||
        Number(b.needs4) - Number(a.needs4) ||
        (b.depth?.mm ?? -1) - (a.depth?.mm ?? -1) ||
        (b.units ?? 0) - (a.units ?? 0),
    );

  const tooWide = new Map<string, number>();
  const tooDeep = new Map<string, number>(); // name and depth
  const noRoom = new Map<string, number>();
  const twoPost = new Map<string, number>();
  const noRails = new Map<string, number>();
  const adapted = new Map<string, number>(); // 10-inch equipment in a 19-inch rack
  const noWidth = new Set<string>();
  const noDepth = new Set<string>();
  const noHeight = new Set<string>();
  let deepest = 0; // of the racks that took the width of what was too deep

  for (const u of units) {
    const size = u.units ?? 0;
    if (u.units === null) {
      noHeight.add(u.name);
    }
    const wideEnough = racks.filter((r) => !r.narrow || u.narrow !== 'no');
    if (wideEnough.length === 0) {
      bump(tooWide, u.name);
      continue;
    }
    const deepEnough = wideEnough.filter((r) => fitsDepth(r, u.depth) !== 'no');
    if (deepEnough.length === 0) {
      deepest = Math.max(deepest, ...wideEnough.map((r) => r.depthMm ?? 0));
      bump(tooDeep, `${u.name} (${u.depth!.mm} mm)`);
      continue;
    }
    const score = (r: Rack): number[] => [
      r.narrow && u.narrow === 'unknown' ? 1 : 0,
      !r.narrow && u.narrow === 'yes' ? 1 : 0,
      fitsDepth(r, u.depth) === 'yes' ? 0 : 1,
      u.needs4 && r.posts === 2 ? 1 : 0,
      u.rails !== null && !takesRails(r, u.rails) ? 1 : 0,
      r.open ? Number.MAX_SAFE_INTEGER : (r.depthMm ?? 0),
    ];
    const rack = deepEnough
      .filter((r) => r.capacity === null || r.capacity - r.used >= size)
      .map((r) => ({ r, s: score(r) }))
      .sort((a, b) => a.s.reduce((d, x, i) => d || x - b.s[i]!, 0))[0]?.r;
    if (!rack) {
      bump(noRoom, `${u.name} (${size}U)`);
      continue;
    }
    rack.used += size;
    bump(rack.holds, u.name);
    if (rack.narrow && u.narrow === 'unknown') {
      noWidth.add(u.name);
    }
    if (!rack.narrow && u.narrow === 'yes') {
      bump(adapted, u.name);
    }
    if (fitsDepth(rack, u.depth) === 'unknown') {
      noDepth.add(u.name);
    }
    if (u.needs4 && rack.posts === 2) {
      bump(twoPost, u.name);
    }
    if (u.rails !== null && !takesRails(rack, u.rails)) {
      bump(
        noRails,
        `${u.name} (${rack.posts === 2 ? 'its rails need 4 posts' : `its rails need ${u.rails} mm; ${rack.name} gives up to ${rack.depthMm} mm`})`,
      );
    }
  }

  const needed = units.reduce((n, u) => n + (u.units ?? 0), 0);
  const unsized = racks.some((r) => r.capacity === null);
  const room = racks.reduce((n, r) => n + (r.capacity ?? 0), 0);
  const free = opts.free ?? 0;
  const theRacks = racks.length === 1 ? 'the rack' : 'the racks';
  const has = `${theRacks} ${racks.length === 1 ? 'has' : 'have'} ${room}U`;

  type Group = NonNullable<PlanCheck['groups']>[number];
  const bad: Group[] = [];
  if (!unsized && needed > room) {
    bad.push({ text: `Not enough rack units: the equipment needs ${needed}U and ${has}.` });
  } else if (!unsized && needed + free > room) {
    bad.push({ text: `Not enough rack units to leave ${free}U free: the equipment needs ${needed}U and ${has}.` });
  }
  if (noRoom.size > 0) {
    bad.push({ text: 'No room left for:', items: counted(noRoom) });
  }
  if (tooWide.size > 0) {
    bad.push({
      text: `Too wide for ${theRacks}, which ${racks.length === 1 ? 'is' : 'are'} 10-inch:`,
      items: counted(tooWide),
    });
  }
  if (tooDeep.size > 0) {
    bad.push({
      text: `Too deep for ${theRacks}, which ${racks.length === 1 ? 'takes' : 'take'} up to ${deepest} mm:`,
      items: counted(tooDeep),
    });
  }
  const warn: Group[] =
    twoPost.size > 0
      ? [
          {
            text: 'Needs a 4-post rack, or a center-mount bracket or cantilever shelf on a 2-post one:',
            items: counted(twoPost),
          },
        ]
      : [];
  const unknown: Group[] = [
    ...(unsized
      ? [
          {
            text: `Can't tell how many rack units there are${free > 0 ? `, or whether ${free}U are left free` : ''}: a rack's height isn't known.`,
          },
        ]
      : []),
    ...(noHeight.size > 0 ? [{ text: "Can't tell how many rack units these take:", items: [...noHeight] }] : []),
    ...(noWidth.size > 0 ? [{ text: "Can't tell whether these are narrow enough:", items: [...noWidth] }] : []),
    ...(noDepth.size > 0 ? [{ text: "Can't tell whether these are shallow enough:", items: [...noDepth] }] : []),
  ];
  const notes: Group[] = [
    ...(noRails.size > 0 ? [{ text: 'Fits, but not on its rails:', items: counted(noRails) }] : []),
    ...(adapted.size > 0
      ? [{ text: 'Fits, but needs an adapter or a shelf in a 19-inch rack:', items: counted(adapted) }]
      : []),
  ];

  const verdict = bad.length > 0 ? 'bad' : warn.length > 0 ? 'warn' : unknown.length > 0 ? 'unknown' : 'ok';
  const summary: Group[] =
    verdict === 'ok'
      ? [
          {
            text:
              needed > 0
                ? `Everything fits: ${needed}U of ${room}U${free > 0 ? `, leaving ${room - needed}U free` : ''}.`
                : `Nothing to put in ${theRacks} yet: ${room}U free.`,
          },
        ]
      : [];
  const contents: Group[] = racks.map((r) => ({
    text: `${r.name}: ${r.used}${r.capacity === null ? 'U used' : ` of ${r.capacity}U used`}, ${[r.narrow && '10-inch', r.posts && `${r.posts}-post`, r.open ? 'open frame' : r.depthMm && `up to ${r.depthMm} mm deep`].filter(Boolean).join(', ')}`,
    items: counted(r.holds),
  }));
  const groups = [...summary, ...bad, ...warn, ...unknown, ...notes, ...contents];
  const text = [...summary, ...bad, ...warn, ...unknown, ...notes]
    .map((g) => (g.items ? `${g.text} ${g.items.join(', ')}.` : g.text))
    .join(' ');
  return [
    {
      id: 'rack-fit',
      label: 'Rack fit',
      verdict,
      text,
      groups,
      rackFit: { needed, room: unsized ? null : room, racks },
    },
  ];
}
