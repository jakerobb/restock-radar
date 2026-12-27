import { useMemo } from 'react';
import type { Derived, Product } from '../api/types';
import { buildCatalog } from '../lib/catalog';
import { productRef } from '../lib/compare';
import { findInjectors, type ListedInjector } from '../lib/injectorFinder';
import { lineFor, type PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import type { Internet } from '../lib/ispPort';
import type { Powering } from '../lib/powering';
import { lineName, planWithout, rowsWithout } from '../lib/replace';
import { formatSpeed } from '../lib/requirements';
import { FinderCard, FinderFact, FinderOption, MoreOptions, OptionList, ReplacesFact } from './Finder';

/** "PoE+ · 30 W · 1 GbE": what an injector gives. */
function facts(row: ListedInjector['adds'][number]['row']): string {
  const out = (row.derived?.ports ?? []).find((p) => p.poe_direction === 'out');
  const watts = row.derived?.metrics.find((m) => m.name === 'poe_budget_w')?.value;
  return [
    out?.poe_class,
    watts !== undefined && `${watts} W`,
    out && out.max_speed_mbps > 0 && formatSpeed(out.max_speed_mbps),
  ]
    .filter(Boolean)
    .join(' · ');
}

function InjectorRow({
  o,
  label,
  replacing,
  onAdd,
}: {
  o: ListedInjector & { label?: string };
  label?: string;
  /** The name of the line this one would take the place of. */ replacing?: string;
  onAdd: (lines: PlanLine[], replacing: PlanLine[]) => void;
}) {
  return (
    <FinderOption
      label={label}
      parts={o.adds.map((a) => ({ product: a.row.product, qty: a.qty }))}
      cents={o.cents}
      currency={o.currency}
      inStock={o.inStock}
      replacing={replacing}
      onAdd={() => {
        const lines = o.adds.flatMap((a) => lineFor(a.row.product, a.qty) ?? []);
        if (lines.length === o.adds.length) {
          onAdd(
            lines,
            o.replaces.map((l) => l.view.line),
          );
        }
      }}
    >
      <FinderFact>{o.adds.map((a) => facts(a.row)).join(' and ')}</FinderFact>
      {o.slowed > 0 && (
        <FinderFact>
          {o.slowed === 1 ? 'A device would' : `${o.slowed} devices would`} run slower than{' '}
          {o.slowed === 1 ? 'its' : 'their'} own port.
        </FinderFact>
      )}
      <ReplacesFact replaces={o.replaces} />
    </FinderOption>
  );
}

/** PoE injectors that, added to the plan, power the devices its switches can't. With `replacing`, a line of the plan, as if that line weren't in it. */
export function InjectorFinder({
  plan,
  replacing,
  products,
  derived,
  powering,
  internet,
  onAdd,
  onClose,
}: {
  plan: DerivedLine[];
  replacing?: DerivedLine;
  products: Product[];
  derived: Derived[];
  powering: Powering;
  /** The plan's internet connection, which takes a port of its gateway. */
  internet?: Internet;
  onAdd: (lines: PlanLine[], replacing: PlanLine[]) => void;
  onClose: () => void;
}) {
  const found = useMemo(() => {
    const byRef = new Map(products.map((p) => [productRef(p), p]));
    return findInjectors(
      planWithout(plan, replacing),
      rowsWithout(buildCatalog(products, derived), replacing),
      byRef,
      powering,
      internet,
    );
  }, [plan, replacing, products, derived, powering, internet]);
  const oldName = replacing && lineName(replacing);
  const extra = found.all.length - found.options.length;

  const heading = replacing
    ? `PoE injectors to replace ${oldName}`
    : `PoE injectors that would power ${found.devices === 1 ? 'it' : 'them'}`;

  return (
    <FinderCard title={heading} plan={plan} onClose={onClose}>
      {replacing && (
        <p className="hint mt-1">Each is checked against the rest of the plan, as if {oldName} weren't in it.</p>
      )}
      {(!replacing || found.devices > 0) && (
        <p className="hint mt-1">
          {found.devices === 1 ? 'One device has' : `${found.devices} devices have`} no port with the PoE class and
          power it needs on a switch. An injector goes between a switch port and the device, so each takes a port of the
          switch and a wall outlet. Only injectors of a high enough class are listed; one slower than a device's own
          port says so.
        </p>
      )}
      {found.devices === 0 ? (
        <p className="mt-3 text-sm">
          {replacing
            ? `Every device has power without ${oldName}, so there is nothing to match an injector against.`
            : 'Every device now has power.'}
        </p>
      ) : found.options.length === 0 ? (
        <p className="mt-3 text-sm">
          No PoE injector we track would do: either none has the class and speed these devices need, or the switches
          have no free port to plug them into. A switch with more ports or PoE would.
        </p>
      ) : (
        <OptionList>
          {found.options.map((o) => (
            <InjectorRow key={o.label} o={o} label={o.label} replacing={oldName} onAdd={onAdd} />
          ))}
        </OptionList>
      )}
      {extra > 0 && (
        <MoreOptions summary={<>{found.all.length} choices would work in all</>}>
          {found.all.map((o) => (
            <InjectorRow
              key={o.adds.map((a) => `${a.row.product.slug}/${a.qty}`).join('+')}
              o={o}
              replacing={oldName}
              onAdd={onAdd}
            />
          ))}
        </MoreOptions>
      )}
    </FinderCard>
  );
}
