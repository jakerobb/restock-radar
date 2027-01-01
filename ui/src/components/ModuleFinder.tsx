import { useMemo } from 'react';
import type { Product } from '../api/types';
import { findModules } from '../lib/moduleFinder';
import type { ModuleLink } from '../lib/modules';
import { lineFor, type PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import { FinderCard, FinderOption, OptionList } from './Finder';

/** RJ45 modules for the plan's copper links that go into an SFP-style port and have none (`short`). */
export function ModuleFinder({
  plan,
  short,
  products,
  onAdd,
  onClose,
}: {
  plan: DerivedLine[];
  short: ModuleLink[];
  products: Product[];
  onAdd: (lines: PlanLine[]) => void;
  onClose: () => void;
}) {
  const options = useMemo(() => findModules(short, products), [short, products]);
  return (
    <FinderCard title="RJ45 modules" plan={plan} onClose={onClose}>
      <p className="hint mt-1">
        An RJ45 module goes in an SFP-style port and gives it a copper one. Each of these is enough for every link in
        the plan without one, at its full speed.
      </p>
      {options.length === 0 ? (
        <p className="mt-3 text-sm">We track no modules in your region that would do for every link.</p>
      ) : (
        <OptionList>
          {options.map((o) => (
            <FinderOption
              key={o.adds.map((a) => `${a.qty}x${a.product.slug}`).join()}
              parts={o.adds}
              cents={o.cents}
              currency={o.currency}
              inStock={o.inStock}
              onAdd={() => onAdd(o.adds.flatMap((a) => lineFor(a.product, a.qty) ?? []))}
            />
          ))}
        </OptionList>
      )}
    </FinderCard>
  );
}
