import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import type { Derived, Product } from '../api/types';
import { buildCatalog } from '../lib/catalog';
import { productRef } from '../lib/compare';
import { formatPrice } from '../lib/format';
import { isFiltering, mountLines, NO_FILTERS } from '../lib/finderFilters';
import { CLASS_LABEL } from '../lib/nvrChecks';
import { findNvrs, type ListedNvr } from '../lib/nvrFinder';
import { lineFor, type PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import { lineName, planWithout, rowsWithout, needsNvr } from '../lib/replace';
import { FinderFilterBar } from './FinderFilterBar';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { PlanRegionNotice } from './PlanRegionNotice';
import { Card } from './ui/Card';

const metric = (d: Derived | null, n: string) => d?.metrics.find((m) => m.name === n)?.value ?? null;

function facts(o: ListedNvr): string {
  const poe = metric(o.row.derived, 'poe_budget_w');
  const poePorts = (o.row.derived?.ports ?? [])
    .filter((p) => p.poe_class !== '' && p.poe_direction === 'out')
    .reduce((n, p) => n + p.count, 0);
  return [
    `room for ${o.room} more ${CLASS_LABEL[o.benchmark]} camera${o.room === 1 ? '' : 's'}`,
    poe !== null && `has its own PoE switch: ${poe} W${poePorts > 0 ? ` over ${poePorts} ports` : ''}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function NvrRow({
  o,
  label,
  replacing,
  onAdd,
}: {
  o: ListedNvr;
  label?: string;
  /** The name of the line this one would take the place of. */ replacing?: string;
  onAdd: (lines: PlanLine[], replacing: PlanLine[]) => void;
}) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-56 text-sm">
        {label && <div className="text-xs font-medium tracking-wide text-muted uppercase">{label}</div>}
        <div className="mt-0.5">
          <Link
            to="/p/$region/$slug"
            params={{ region: o.row.product.region, slug: o.row.product.slug }}
            className="text-accent underline-offset-2 hover:underline"
          >
            {o.row.product.title}
          </Link>
          <span className="ml-2 font-medium tabular-nums">
            {o.cents === null ? 'n/a' : formatPrice(o.cents, o.currency)}
          </span>
          <Badge tone={o.inStock ? 'ok' : 'bad'} className="ml-2">
            {o.inStock ? 'In stock' : 'Not in stock'}
          </Badge>
        </div>
        <div className="mt-0.5 text-muted">{facts(o)}</div>
        {o.mounts.length > 0 && (
          <div className="mt-0.5 text-muted">
            With {o.mounts.map((m) => `${m.qty > 1 ? `${m.qty} × ` : ''}${m.product.title}`).join(', ')}, which it needs
            to go in a rack.
          </div>
        )}
        {o.alsoGateway && (
          <div className="mt-0.5 text-muted">
            Also a gateway or console, so it takes on the network too; its camera capacity is lower when it also runs
            other applications.
          </div>
        )}
        {o.replaces.length > 0 && (
          <div className="mt-0.5 text-muted">
            Replaces {o.replaces.map((l) => l.view.product?.title ?? l.view.line.ref).join(', ')}, which can't be bought
            now.
          </div>
        )}
      </div>
      <Button
        variant="secondary"
        className="shrink-0 py-1 text-sm"
        aria-label={
          replacing ? `Replace ${replacing} with ${o.row.product.title}` : `Add ${o.row.product.title} to the plan`
        }
        onClick={() => {
          const line = lineFor(o.row.product, 1);
          if (line) {
            onAdd(
              [line, ...mountLines(o.mounts)],
              o.replaces.map((l) => l.view.line),
            );
          }
        }}
      >
        {replacing ? 'Use this instead' : 'Add to plan'}
      </Button>
    </li>
  );
}

/** NVRs that, added to the plan, have room for its cameras. With `replacing`, a line of the plan, as if that line weren't in it. */
export function NvrFinder({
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
  const [filters, setFilters] = useState(NO_FILTERS);
  const found = useMemo(() => {
    const byRef = new Map(products.map((p) => [productRef(p), p]));
    return findNvrs(
      planWithout(plan, replacing),
      rowsWithout(buildCatalog(products, derived), replacing),
      byRef,
      filters,
    );
  }, [plan, replacing, products, derived, filters]);
  const oldName = replacing && lineName(replacing);
  const unneeded = !!replacing && !needsNvr(planWithout(plan, replacing));
  const extra = found.all.length - found.options.length;

  const heading = replacing ? `NVRs to replace ${oldName}` : 'NVRs that would cover it';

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
          : "Each is added to what's already in the plan, so an NVR you have already chosen still counts."}{' '}
        Only the number of cameras is considered, not storage.
      </p>
      {!unneeded && <FinderFilterBar filters={filters} onChange={setFilters} />}
      {unneeded ? (
        <p className="mt-3 text-sm">There are no cameras in the plan, so there is nothing to match an NVR against.</p>
      ) : found.options.length === 0 ? (
        <p className="mt-3 text-sm">
          No NVR we track{isFiltering(filters) ? ' that fits the filters' : ''}, has room for these cameras.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {found.options.map((o) => (
            <NvrRow key={o.label} o={o} label={o.label} replacing={oldName} onAdd={onAdd} />
          ))}
        </ul>
      )}
      {!unneeded && extra > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-muted">{found.all.length} NVRs would work in all</summary>
          <ul className="mt-1 divide-y divide-line">
            {found.all.map((o) => (
              <NvrRow key={`${o.row.product.region}/${o.row.product.slug}`} o={o} replacing={oldName} onAdd={onAdd} />
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
