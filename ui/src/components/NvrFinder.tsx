import { useMemo, useState } from 'react';
import type { Derived, Product } from '../api/types';
import { buildCatalog } from '../lib/catalog';
import { productRef } from '../lib/compare';
import { isFiltering, mountLines, NO_FILTERS } from '../lib/finderFilters';
import { CLASS_LABEL } from '../lib/nvrChecks';
import { findNvrs, type ListedNvr } from '../lib/nvrFinder';
import { lineFor, type PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import { shadowPair } from '../lib/roles';
import { lineName, planWithout, rowsWithout, needsNvr } from '../lib/replace';
import { FinderFilterBar } from './FinderFilterBar';
import { FinderCard, FinderFact, FinderOption, MoreOptions, MountsFact, OptionList, ReplacesFact } from './Finder';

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
    <FinderOption
      label={label}
      parts={[{ product: o.row.product, qty: o.qty }]}
      cents={o.cents}
      currency={o.currency}
      inStock={o.inStock}
      replacing={replacing}
      onAdd={() => {
        const line = lineFor(o.row.product, o.qty);
        if (line) {
          onAdd(
            [line, ...mountLines(o.mounts)],
            o.replaces.map((l) => l.view.line),
          );
        }
      }}
    >
      <FinderFact>{facts(o)}</FinderFact>
      {o.qty === 2 && <FinderFact>A shadow mode pair, like the one it replaces.</FinderFact>}
      <MountsFact mounts={o.mounts} />
      {o.alsoGateway && (
        <FinderFact>
          Also a gateway or console, so it takes on the network too; its camera capacity is lower when it also runs
          other applications.
        </FinderFact>
      )}
      <ReplacesFact replaces={o.replaces} />
    </FinderOption>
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
      shadowPair(plan) !== null,
    );
  }, [plan, replacing, products, derived, filters]);
  const oldName = replacing && lineName(replacing);
  const unneeded = !!replacing && !needsNvr(planWithout(plan, replacing));
  const extra = found.all.length - found.options.length;

  const heading = replacing ? `NVRs to replace ${oldName}` : 'NVRs that would cover it';

  return (
    <FinderCard title={heading} plan={plan} onClose={onClose}>
      <p className="hint mt-1">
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
        <OptionList>
          {found.options.map((o) => (
            <NvrRow key={o.label} o={o} label={o.label} replacing={oldName} onAdd={onAdd} />
          ))}
        </OptionList>
      )}
      {!unneeded && extra > 0 && (
        <MoreOptions summary={<>{found.all.length} NVRs would work in all</>}>
          {found.all.map((o) => (
            <NvrRow key={`${o.row.product.region}/${o.row.product.slug}`} o={o} replacing={oldName} onAdd={onAdd} />
          ))}
        </MoreOptions>
      )}
    </FinderCard>
  );
}
