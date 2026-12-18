import type { CatalogRow } from './catalog';
import { productRef } from './compare';
import { defaultVariant, viewLine, type PlanLine } from './plan';
import { rackChecks, type DerivedLine, type PlanCheck, type Trace } from './planChecks';
import type { Outcome } from './requirements';
import { depthOf, isRack, type OtherGear, type Rack, type RackItem } from './rackFit';
import { NEEDS_RACK_MOUNT, panelUnits, RACK_MOUNTS, RACK_PANELS, RACK_UNITS } from './rackMounts';

/** A rack the catalog sells, in one of its heights. */
export interface RackCandidate {
  row: CatalogRow;
  line: PlanLine;
  /** Its name, with the height when it comes in several ("Open Frame Vertical Mount Bracket, 4U"). */
  title: string;
}

const rowLine = (row: CatalogRow, line: PlanLine): DerivedLine => ({
  view: viewLine(line, new Map([[line.ref, row.product]])),
  derived: row.derived,
});

/** Whether a product is a rack (a cabinet, an open frame, a bracket that holds equipment by its ears). */
export const rowIsRack = (row: CatalogRow): boolean =>
  !!row.derived?.metrics.some((m) => m.name === 'rack_posts' || m.name === 'rack_open_frame');

/**
 * Each rack the catalog sells, once for each height it comes in: a rack whose specs give no height but whose variants
 * say one in their SKU ("...-VMB-4U") is a candidate in each. Otherwise its cheapest variant, as "Add to plan" would choose.
 */
export function rackCandidates(rows: CatalogRow[]): RackCandidate[] {
  return rows.filter(rowIsRack).flatMap((row) => {
    const ref = productRef(row.product);
    const sized = row.derived?.metrics.some((m) => m.name === 'rack_capacity_u')
      ? []
      : row.product.variants.filter((v) => panelUnits(v.sku) !== null);
    if (sized.length > 0) {
      return sized.map((v) => ({
        row,
        line: { ref, sku: v.sku, qty: 1, addedCents: null },
        title: `${row.product.title}, ${panelUnits(v.sku)}U`,
      }));
    }
    const v = defaultVariant(row.product);
    return v ? [{ row, line: { ref, sku: v.sku, qty: 1, addedCents: null }, title: row.product.title }] : [];
  });
}

/** How a rack came out once the equipment was put in it and the rest of the plan's racks. */
export interface RackFit {
  candidate: RackCandidate;
  /** 'unknown' when it may well fit but the specs don't say enough to be sure (a device's depth, say). */
  verdict: 'ok' | 'unknown';
  /** The rack itself, with what it was given. */
  rack: Rack | undefined;
  /** Rack units left free in all the racks, once everything is in; null when a rack's height isn't known. */
  free: number | null;
  /** What can't be told, and what fits only off its rails. */
  caveats: string[];
  cents: number | null;
  currency: string;
  inStock: boolean;
}

type RackOpts = { other?: OtherGear; free?: number };

/** The rack fit check with one candidate rack added to `lines`; undefined when nothing could be checked. */
function assess(
  lines: DerivedLine[],
  candidate: RackCandidate,
  opts: RackOpts,
): { line: DerivedLine; check: PlanCheck | undefined } {
  const line = rowLine(candidate.row, candidate.line);
  return { line, check: rackChecks([...lines, line], opts).find((c) => c.id === 'rack-fit') };
}

function toFit(candidate: RackCandidate, line: DerivedLine, fit: PlanCheck & { verdict: 'ok' | 'unknown' }): RackFit {
  return {
    candidate,
    verdict: fit.verdict,
    rack: fit.rackFit?.racks.find((r) => r.line === line),
    free: fit.rackFit && fit.rackFit.room !== null ? fit.rackFit.room - fit.rackFit.needed : null,
    caveats: caveatsOf(fit),
    cents: line.view.unitCents,
    currency: line.view.currency,
    inStock: line.view.state === 'in',
  };
}

const passes = (c: PlanCheck | undefined): c is PlanCheck & { verdict: 'ok' | 'unknown' } =>
  c?.verdict === 'ok' || c?.verdict === 'unknown';

/** Judges one rack: the equipment in `lines` put in it (and in any rack among them), with `other` and `free` asked for too. */
export function fitRack(lines: DerivedLine[], candidate: RackCandidate, opts: RackOpts = {}): RackFit | null {
  const { line, check } = assess(lines, candidate, opts);
  return passes(check) ? toFit(candidate, line, check) : null;
}

/**
 * For the product finder: whether a product is a rack that holds the equipment in `lines`, with `other` and `free`, in any
 * height it comes in. "unknown" when it may, but the specs don't say enough to tell.
 */
export function rackHolds(lines: DerivedLine[], row: CatalogRow, opts: RackOpts = {}): Outcome {
  if (!rowIsRack(row)) {
    return { verdict: 'no', detail: 'not a rack' };
  }
  const candidates = rackCandidates([row]);
  const named = (c: RackCandidate, s: string) => (candidates.length > 1 ? `${c.title}: ${s}` : s);
  let maybe: Outcome | undefined;
  let no: Outcome | undefined;
  for (const c of candidates) {
    const { line, check } = assess(lines, c, opts);
    if (!check) {
      continue;
    }
    if (passes(check)) {
      const f = toFit(c, line, check);
      const facts = [rackFacts(f), ...f.caveats].filter(Boolean).join(' · ');
      if (f.verdict === 'ok') {
        return { verdict: 'match', detail: named(c, facts) };
      }
      maybe ??= { verdict: 'unknown', detail: named(c, facts) };
    } else {
      no ??= { verdict: 'no', detail: named(c, check.text) };
    }
  }
  return maybe ?? no ?? { verdict: 'unknown', detail: "its size isn't known" };
}

const caveatsOf = (c: PlanCheck): string[] =>
  (c.groups ?? [])
    .filter((g) => g.text.startsWith("Can't tell") || g.text.startsWith('Fits, but'))
    .map((g) => (g.items?.length ? `${g.text} ${g.items.join(', ')}.` : g.text));

/** "7 of 12U used · 4-post, up to 508 mm deep". */
export function rackFacts(f: RackFit): string {
  const r = f.rack;
  if (!r) {
    return '';
  }
  return [
    r.capacity === null ? `${r.used}U used` : `${r.used} of ${r.capacity}U used`,
    [
      r.posts && `${r.posts}-post`,
      r.open ? 'open frame, so any depth goes' : r.depthMm && `equipment up to ${r.depthMm} mm deep`,
    ]
      .filter(Boolean)
      .join(', '),
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface RackOption extends RackFit {
  /** Why this one is on the list. */
  label: string;
}

export interface RackSuggestions {
  options: RackOption[];
  /** Every rack that fits, cheapest first. */
  all: RackFit[];
  /** Racks that may fit, but the specs don't say enough to tell. */
  maybe: RackFit[];
  /** Racks in the plan that can't be bought now, which these stand in for (the plan is checked without them). */
  replaces: DerivedLine[];
}

/**
 * Tries each rack in the catalog, in each height it comes in, added to the plan, and keeps those after which the
 * plan's rack fit check passes: everything that goes in a rack has room, is shallow enough, and has the posts it needs
 * (a rack already in the plan still counts, so a second one adds to it). With `free`, that many rack units must also be
 * left over; with `other`, equipment that isn't sold here must go in too. Offers the cheapest in stock and a cheaper one
 * that isn't. A rack in the plan that can't be bought now is checked without and replaced.
 */
export function findRacks(
  fullPlan: DerivedLine[],
  rows: CatalogRow[],
  opts: { free?: number; other?: OtherGear; inStock?: boolean } = {},
): RackSuggestions {
  const replaces = fullPlan.filter((l) => isRack(l) && l.view.state !== 'in');
  const plan = fullPlan.filter((l) => !replaces.includes(l));
  const fits: RackFit[] = [];
  for (const c of rackCandidates(rows)) {
    if (replaces.some((l) => l.view.line.ref === c.line.ref && l.view.line.sku === c.line.sku)) {
      continue;
    }
    const f = fitRack(plan, c, opts);
    if (!f || (opts.inStock && !f.inStock)) {
      continue;
    }
    fits.push(f);
  }
  const price = (f: RackFit) => f.cents ?? Infinity;
  const order = (a: RackFit, b: RackFit) => price(a) - price(b) || a.candidate.title.localeCompare(b.candidate.title);
  const sure = fits.filter((f) => f.verdict === 'ok').sort(order);
  const cheapest = sure.find((f) => f.inStock);
  const picks: [string, RackFit | undefined][] = [
    ['Cheapest that fits', cheapest],
    [
      cheapest ? 'Cheaper, but not in stock' : 'Cheapest, but not in stock',
      sure.find((f) => !f.inStock && (cheapest === undefined || price(f) < price(cheapest))),
    ],
  ];
  const options = picks.flatMap(([label, f]) => (f ? [{ ...f, label }] : []));
  return { options, all: sure, maybe: fits.filter((f) => f.verdict === 'unknown').sort(order), replaces };
}

/** What the equipment asks of a rack, for showing before any rack is tried. */
export interface RackNeeds {
  /** Rack units of the equipment of known height. */
  units: number;
  /** Equipment whose height isn't known. */
  unsized: string[];
  /** The deepest piece, in mm; `exact` false when that is only a bound (the store gave sizes, but not which is depth). */
  deepest: { mm: number; exact: boolean } | null;
  /** Equipment whose depth isn't known. */
  undepthed: string[];
  needs4: boolean;
}

const metricOf = (l: DerivedLine, name: string) => l.derived?.metrics.find((m) => m.name === name)?.value ?? null;

/** Sums up what goes in a rack: the plan's (or the picked products') equipment, and `other` described by size alone. */
export function rackNeeds(lines: DerivedLine[], other?: OtherGear): RackNeeds {
  const trace: Trace = {};
  rackChecks(
    lines.filter((l) => !isRack(l)),
    {},
    trace,
  );
  const items: RackItem[] = trace.rackItems ?? [];
  const depths = items.filter((i) => i.count > 0 && i.units !== 0).map((i) => ({ i, d: depthOf(i.line) }));
  const known = depths
    .flatMap(({ d }) => (d ? [d] : []))
    .concat(other?.depthMm ? [{ mm: other.depthMm, exact: true }] : []);
  const deepest = known.reduce<RackNeeds['deepest']>(
    (a, d) => (a === null || d.mm > a.mm || (d.mm === a.mm && d.exact) ? d : a),
    null,
  );
  return {
    units: items.reduce((n, i) => n + (i.units ?? 0) * i.count, 0) + (other?.units ?? 0),
    unsized: items.filter((i) => i.units === null).map((i) => i.name),
    deepest: deepest && deepest.mm > 0 ? deepest : null,
    undepthed: depths.filter(({ d }) => d === null).map(({ i }) => i.name),
    needs4: !!other?.needs4 || items.some((i) => i.count > 0 && metricOf(i.line, 'rack_requires_4_post') !== null),
  };
}

/** Plan lines for products picked by slug, from `rows` (one region's catalog); slugs it doesn't have are left out. */
export function linesFor(items: readonly { slug: string; qty: number }[], rows: CatalogRow[]): DerivedLine[] {
  const bySlug = new Map(rows.map((r) => [r.product.slug, r]));
  return items.flatMap(({ slug, qty }) => {
    const row = bySlug.get(slug);
    const v = row && defaultVariant(row.product);
    return row && v ? [rowLine(row, { ref: productRef(row.product), sku: v.sku, qty, addedCents: null })] : [];
  });
}

/** Products that go in a rack (or in a rack-mount accessory), for picking what a rack must hold. Racks themselves aren't. */
export function rackGear(rows: CatalogRow[]): CatalogRow[] {
  return rows.filter(
    (r) =>
      !rowIsRack(r) &&
      (!!r.derived?.rack.mountable ||
        NEEDS_RACK_MOUNT.has(r.product.slug) ||
        RACK_UNITS[r.product.slug] !== undefined ||
        RACK_PANELS.has(r.product.slug) ||
        RACK_MOUNTS[r.product.slug] !== undefined),
  );
}
