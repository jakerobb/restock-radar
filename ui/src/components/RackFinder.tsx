import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import type { Derived, Product } from '../api/types';
import { buildCatalog } from '../lib/catalog';
import { formatPrice } from '../lib/format';
import type { PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import type { OtherGear } from '../lib/rackFit';
import { findRacks, rackFacts, rackNeeds, type RackFit, type RackNeeds } from '../lib/rackFinder';
import { lineName, planWithout, rowsWithout } from '../lib/replace';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { TextInput } from './ui/TextInput';
import { PlanRegionNotice } from './PlanRegionNotice';

/** What the rack fields hold as typed, before they are read as numbers. */
export interface RackFieldValues {
  units: string;
  depth: string;
  needs4: boolean;
  free: string;
}

export const EMPTY_RACK_FIELDS: RackFieldValues = { units: '', depth: '', needs4: false, free: '' };

const whole = (s: string): number | undefined => {
  const n = Number(s);
  return s.trim() !== '' && Number.isInteger(n) && n >= 0 ? n : undefined;
};

/** Reads the fields: equipment described by size (none without a height), and rack units to leave free; or what is wrong with them. */
export function readRackFields(v: RackFieldValues): { other?: OtherGear; free?: number } | string {
  if (v.units.trim() !== '' && !whole(v.units)) {
    return 'Other equipment must be a whole number of rack units.';
  }
  if (v.depth.trim() !== '' && !whole(v.depth)) {
    return 'Depth must be a whole number of millimetres.';
  }
  if (v.free.trim() !== '' && whole(v.free) === undefined) {
    return 'Rack units to leave free must be a whole number.';
  }
  if (v.units.trim() === '' && (v.depth.trim() !== '' || v.needs4)) {
    return 'Give the height of the other equipment too.';
  }
  const units = whole(v.units);
  const free = whole(v.free);
  return {
    ...(units
      ? {
          other: {
            units,
            ...(whole(v.depth) ? { depthMm: whole(v.depth) } : {}),
            ...(v.needs4 ? { needs4: true } : {}),
          },
        }
      : {}),
    ...(free ? { free } : {}),
  };
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-muted">{label}</span>
      {children}
    </label>
  );
}

/** Equipment not sold here, described by size, and rack units to leave free: asked by both rack finders. */
export function RackFields({
  values,
  onChange,
}: {
  values: RackFieldValues;
  onChange: (next: RackFieldValues) => void;
}) {
  const set = (over: Partial<RackFieldValues>) => onChange({ ...values, ...over });
  return (
    <>
      <Field label="Other equipment (U)">
        <TextInput
          inputMode="numeric"
          className="w-24"
          value={values.units}
          onChange={(e) => set({ units: e.target.value })}
          placeholder="none"
        />
      </Field>
      <Field label="Its depth (mm)">
        <TextInput
          inputMode="numeric"
          className="w-24"
          value={values.depth}
          onChange={(e) => set({ depth: e.target.value })}
          placeholder="any"
        />
      </Field>
      <label className="inline-flex cursor-pointer items-center gap-1.5 self-end pb-2 text-sm">
        <input type="checkbox" checked={values.needs4} onChange={(e) => set({ needs4: e.target.checked })} />
        Needs 4 posts
      </label>
      <Field label="Leave free (U)">
        <TextInput
          inputMode="numeric"
          className="w-24"
          value={values.free}
          onChange={(e) => set({ free: e.target.value })}
          placeholder="0"
        />
      </Field>
    </>
  );
}

/** "That's 7U, up to 420 mm deep, and needs a 4-post rack." */
export function describeNeeds(n: RackNeeds, free = 0): string {
  const parts = [
    `${n.units}U${n.unsized.length > 0 ? ` and ${n.unsized.join(', ')}, whose height isn't known` : ''}`,
    n.deepest &&
      `${n.deepest.exact ? '' : 'at most '}${n.deepest.mm} mm deep${n.undepthed.length > 0 ? ` (not counting ${n.undepthed.join(', ')})` : ''}`,
    !n.deepest && n.undepthed.length > 0 && 'of unknown depth',
    n.needs4 && 'needs a 4-post rack',
  ].filter(Boolean);
  return `That's ${parts.join(', ')}${free > 0 ? `, with ${free}U to leave free` : ''}.`;
}

export function RackRow({
  f,
  label,
  replacing,
  onAdd,
}: {
  f: RackFit;
  label?: string;
  /** The name of the line this one would take the place of. */ replacing?: string;
  onAdd: (line: PlanLine) => void;
}) {
  const { row, line, title } = f.candidate;
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-56 text-sm">
        {label && <div className="text-xs font-medium tracking-wide text-muted uppercase">{label}</div>}
        <div className="mt-0.5">
          <Link
            to="/p/$region/$slug"
            params={{ region: row.product.region, slug: row.product.slug }}
            className="text-accent underline-offset-2 hover:underline"
          >
            {title}
          </Link>
          <span className="ml-2 font-medium tabular-nums">
            {f.cents === null ? 'n/a' : formatPrice(f.cents, f.currency)}
          </span>
          <Badge tone={f.inStock ? 'ok' : 'bad'} className="ml-2">
            {f.inStock ? 'In stock' : 'Not in stock'}
          </Badge>
        </div>
        <div className="mt-0.5 text-muted">
          {rackFacts(f)}
          {/* With other racks in the plan, what is left over is more than this one's. */}
          {f.free !== null &&
            f.rack?.capacity != null &&
            f.free !== f.rack.capacity - f.rack.used &&
            ` · ${f.free}U free in all the racks`}
        </div>
        {f.caveats.map((c) => (
          <div key={c} className="mt-0.5 text-muted">
            {c}
          </div>
        ))}
      </div>
      <Button
        variant="secondary"
        className="shrink-0 py-1 text-sm"
        aria-label={replacing ? `Replace ${replacing} with ${title}` : `Add ${title} to the plan`}
        onClick={() => onAdd({ ...line, addedCents: f.cents })}
      >
        {replacing ? 'Use this instead' : 'Add to plan'}
      </Button>
    </li>
  );
}

/** Racks that, added to the plan, hold what goes in a rack. With `replacing`, a rack in the plan, as if that line weren't in it. */
export function RackFinder({
  plan,
  replacing,
  products,
  derived,
  onAdd,
  onClose,
}: {
  plan: DerivedLine[];
  replacing?: DerivedLine;
  products: Product[];
  derived: Derived[];
  onAdd: (lines: PlanLine[], replacing: PlanLine[]) => void;
  onClose: () => void;
}) {
  const [fields, setFields] = useState(EMPTY_RACK_FIELDS);
  const [inStock, setInStock] = useState(false);
  const read = useMemo(() => readRackFields(fields), [fields]);
  const asked = useMemo(() => (typeof read === 'string' ? {} : read), [read]);
  const rest = useMemo(() => planWithout(plan, replacing), [plan, replacing]);
  const rows = useMemo(() => rowsWithout(buildCatalog(products, derived), replacing), [products, derived, replacing]);
  const found = useMemo(() => findRacks(rest, rows, { ...asked, inStock }), [rest, rows, asked, inStock]);
  const needs = useMemo(() => rackNeeds(rest, asked.other), [rest, asked]);
  const oldName = replacing && lineName(replacing);
  const add = (line: PlanLine) =>
    onAdd(
      [line],
      found.replaces.map((l) => l.view.line),
    );
  const extra = found.all.length - found.options.length;
  const empty = needs.units === 0 && needs.unsized.length === 0 && !asked.free;

  const heading = replacing ? `Racks to replace ${oldName}` : 'Racks that would hold it';

  return (
    <Card
      className="mt-5"
      title={heading}
      titleClassName="text-lg"
      aside={
        <button
          type="button"
          className="cursor-pointer text-sm text-muted underline underline-offset-2 hover:text-ink"
          onClick={onClose}
        >
          Close
        </button>
      }
    >
      <PlanRegionNotice refs={plan.map((l) => l.view.line.ref)} />
      <p className="mt-1 text-sm text-muted">
        {replacing
          ? `Each is checked against the rest of the plan, as if ${oldName} weren't in it.`
          : "Each is added to what's already in the plan, so a rack you have already chosen still counts."}{' '}
        The rack units, depth and posts are checked, not the width.
      </p>
      <fieldset className="mt-3 flex flex-wrap items-end gap-3">
        <legend className="sr-only">Equipment that isn't in the plan</legend>
        <RackFields values={fields} onChange={setFields} />
        <label className="inline-flex cursor-pointer items-center gap-1.5 self-end pb-2 text-sm">
          <input type="checkbox" checked={inStock} onChange={(e) => setInStock(e.target.checked)} />
          In stock only
        </label>
      </fieldset>
      {typeof read === 'string' && (
        <p role="alert" className="mt-2 text-sm text-bad">
          {read}
        </p>
      )}
      {!empty && <p className="mt-2 text-sm">{describeNeeds(needs, asked.free)}</p>}
      {empty ? (
        <p className="mt-3 text-sm">
          Nothing in the plan goes in a rack. Give the size of other equipment, or rack units to leave free, to look for
          one.
        </p>
      ) : found.options.length === 0 ? (
        <p className="mt-3 text-sm">
          No rack we track{inStock ? ' that is in stock' : ''} holds all of it
          {found.maybe.length > 0 ? ' for certain' : ''}.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {found.options.map((o) => (
            <RackRow key={o.label} f={o} label={o.label} replacing={oldName} onAdd={add} />
          ))}
        </ul>
      )}
      {!empty && extra > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-muted">{found.all.length} racks would work in all</summary>
          <ul className="mt-1 divide-y divide-line">
            {found.all.map((f) => (
              <RackRow key={`${f.candidate.line.ref}/${f.candidate.line.sku}`} f={f} replacing={oldName} onAdd={add} />
            ))}
          </ul>
        </details>
      )}
      {!empty && found.maybe.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-muted">
            {found.maybe.length} more might, but the specifications don't say enough to tell
          </summary>
          <ul className="mt-1 divide-y divide-line">
            {found.maybe.map((f) => (
              <RackRow key={`${f.candidate.line.ref}/${f.candidate.line.sku}`} f={f} replacing={oldName} onAdd={add} />
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
