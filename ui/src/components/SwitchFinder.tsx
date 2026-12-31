import { useMemo, useState } from 'react';
import type { Derived, Product } from '../api/types';
import { buildCatalog } from '../lib/catalog';
import { productRef } from '../lib/compare';
import { lineFor, type PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import { powerSummary } from '../lib/power';
import type { Internet } from '../lib/ispPort';
import type { Powering } from '../lib/powering';
import { lineName, planWithout, rowsWithout } from '../lib/replace';
import { formatSpeed, type PortRequirement } from '../lib/requirements';
import { isFiltering, mountLines, NO_FILTERS } from '../lib/finderFilters';
import {
  DEFAULT_POWER_METHODS,
  findFits,
  MAX_SWITCHES,
  pickOptions,
  POWER_METHODS,
  type ListedSwitch,
  type PowerMethod,
} from '../lib/switchFinder';
import { FinderFilterBar, HotSwapBox } from './FinderFilterBar';
import { RequirementChips, RequirementForm, withRequirement } from './RequirementForm';
import { FinderCard, FinderFact, FinderOption, MoreOptions, MountsFact, OptionList, ReplacesFact } from './Finder';

function facts(o: ListedSwitch): string {
  const { stats } = o;
  const poe = stats.devices > 0;
  const parts = [
    poe && stats.spareWatts !== null && `${stats.spareWatts} W of PoE budget to spare`,
    poe && `${stats.sparePorts} PoE ${stats.sparePorts === 1 ? 'port' : 'ports'} spare`,
    stats.netSpare !== null && `${stats.netSpare} switch ${stats.netSpare === 1 ? 'port' : 'ports'} spare`,
    poe &&
      (stats.slowed === 0
        ? 'every device at full speed'
        : `${stats.slowed} ${stats.slowed === 1 ? 'device' : 'devices'} slowed to ${formatSpeed(stats.slowestMbps ?? 0)} (from ${formatSpeed(stats.slowedFromMbps ?? 0)})`),
  ];
  return parts.filter(Boolean).join(' · ');
}

const partsOf = (o: ListedSwitch) => [{ row: o.row, qty: o.qty }, ...(o.also ? [o.also] : [])];

/** One switch (or a few of the same) with its price, stock, how it is powered, how it would sit in the plan, and a way to add it (or to put it in place of the switch being replaced). */
function SwitchRow({
  o,
  label,
  replacing,
  onAdd,
}: {
  o: ListedSwitch;
  label?: string;
  /** The name of the switch this one would take the place of. */ replacing?: string;
  onAdd: (lines: PlanLine[], replacing: PlanLine[]) => void;
}) {
  const parts = partsOf(o);
  const powers = parts.map((p) => powerSummary(p.row.derived?.power));
  const power = powers.every(Boolean) ? powers.join(' / ') : null;
  return (
    <FinderOption
      label={label}
      parts={parts.map((p) => ({ product: p.row.product, qty: p.qty }))}
      cents={o.cents}
      currency={o.currency}
      inStock={o.inStock}
      replacing={replacing}
      onAdd={() => {
        const lines = parts.flatMap((p) => lineFor(p.row.product, p.qty) ?? []);
        if (lines.length === parts.length) {
          onAdd(
            [...lines, ...mountLines(o.mounts)],
            o.replaces.map((l) => l.view.line),
          );
        }
      }}
    >
      <FinderFact>{facts(o)}</FinderFact>
      <FinderFact>{power ? `Powered by ${power}` : 'Power method not specified'}</FinderFact>
      <MountsFact mounts={o.mounts} />
      <ReplacesFact replaces={o.replaces} />
      {o.partial && <FinderFact>Some devices have no known power draw, so this counts only those that do.</FinderFact>}
    </FinderOption>
  );
}

/**
 * Switches that, added to the plan, give its PoE devices the power and ports they need. With `replacing`, a line of the plan,
 * they are worked out as if that line weren't in it, and its own product isn't among them.
 */
export function SwitchFinder({
  plan,
  replacing,
  covered = false,
  products,
  derived,
  powering,
  internet,
  onAdd,
  onClose,
}: {
  plan: DerivedLine[];
  replacing?: DerivedLine;
  /** Nothing in the plan falls short, so it was opened to leave ports free or to speed devices up. */ covered?: boolean;
  products: Product[];
  derived: Derived[];
  powering?: Powering;
  /** The plan's internet connection, which takes a port of its gateway. */
  internet?: Internet;
  onAdd: (lines: PlanLine[], replacing: PlanLine[]) => void;
  onClose: () => void;
}) {
  const [methods, setMethods] = useState<ReadonlySet<PowerMethod>>(new Set(DEFAULT_POWER_METHODS));
  // Trying every switch is the costly part; the power filter only narrows what it found.
  const [filters, setFilters] = useState(NO_FILTERS);
  // Ports to leave free for devices that aren't in the plan yet. These change which quantities work, so they are part of the costly part.
  const [ports, setPorts] = useState<PortRequirement[]>([]);
  const byRef = useMemo(() => new Map(products.map((p) => [productRef(p), p])), [products]);
  const old = replacing?.view.line;
  const oldName = replacing && lineName(replacing);
  // Opened with nothing short, it has something to look for only once ports are asked for.
  const idle = covered && !replacing && ports.length === 0;
  const fits = useMemo(
    () =>
      idle
        ? { fits: [], pairs: [], replaces: [], needed: false }
        : findFits(
            planWithout(plan, replacing),
            rowsWithout(buildCatalog(products, derived), replacing),
            byRef,
            powering,
            ports,
            internet,
          ),
    [idle, plan, replacing, products, derived, byRef, powering, ports, internet],
  );
  // Hot-swappable power supplies are a matter of mains power, so the box is there, and counts, only while AC is accepted.
  const applied = useMemo(() => ({ ...filters, hotSwap: filters.hotSwap && methods.has('ac') }), [filters, methods]);
  const found = useMemo(() => pickOptions(fits, methods, applied, byRef), [fits, methods, applied, byRef]);
  const toggle = (m: PowerMethod) =>
    setMethods((cur) => new Set(cur.has(m) ? [...cur].filter((x) => x !== m) : [...cur, m]));
  const extra = found.all.length - found.options.length;

  const heading = old ? `Switches to replace ${oldName}` : 'Switches that would cover it';

  return (
    <FinderCard title={heading} plan={plan} onClose={onClose}>
      <p className="hint mt-1">
        {old
          ? `Each is checked against the rest of the plan, as if ${old.qty > 1 ? `the ${old.qty} × ${oldName} weren't` : `${oldName} weren't`} in it.`
          : "Each is added to what's already in the plan, with its own PoE budget and ports counted, so a switch you have already chosen still helps."}
      </p>
      <FinderFilterBar filters={filters} onChange={setFilters} hideHotSwap />
      <section className="mt-3 space-y-2 border-t border-line pt-3" aria-label="Ports to leave free">
        <p className="hint">Leave ports free for devices that aren't in the plan yet:</p>
        <RequirementChips reqs={ports} onRemove={(i) => setPorts(ports.filter((_, j) => j !== i))} />
        <RequirementForm
          kinds={['port']}
          lead=""
          onAdd={(r) => r.kind === 'port' && setPorts(withRequirement(ports, r) as PortRequirement[])}
        />
      </section>
      <fieldset className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <legend className="sr-only">Power methods you can use</legend>
        <span className="text-muted" aria-hidden>
          Switch can be powered by:
        </span>
        {POWER_METHODS.map((m) => (
          <label key={m.id} className="inline-flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={methods.has(m.id)} onChange={() => toggle(m.id)} />
            {m.label}
          </label>
        ))}
      </fieldset>
      {methods.has('ac') && (
        <div className="mt-2 text-sm">
          <HotSwapBox filters={filters} onChange={setFilters} />
        </div>
      )}
      {!fits.needed && old ? (
        <p className="mt-3 text-sm">
          Nothing else in the plan needs a switch, so there is nothing to match one against.
        </p>
      ) : idle ? (
        <p className="mt-3 text-sm">
          The plan already has the PoE power and switch ports its devices need. Add ports to leave free to look for
          more.
        </p>
      ) : found.options.length === 0 ? (
        <p className="mt-3 text-sm">
          No switch we track{isFiltering(applied) ? ' that fits the filters' : ''}, even {MAX_SWITCHES} of one, gives
          these devices the power and ports they need
          {ports.length > 0 ? ' and leaves the ports you asked for free' : ''}
          {found.hidden > 0 ? ` on the power methods you've chosen (${found.hidden} would work on others)` : ''}. A
          device may want a higher PoE class than any switch offers.
          {plan.some((l) => l.plugsInto !== undefined) &&
            ' Nor does another switch help a device you have said plugs into one: replace that one, or set the device back to Automatic.'}
        </p>
      ) : (
        <OptionList>
          {found.options.map((o) => (
            <SwitchRow key={o.label} o={o} label={o.label} replacing={oldName} onAdd={onAdd} />
          ))}
        </OptionList>
      )}
      {extra > 0 ? (
        <MoreOptions
          summary={
            <>
              {found.all.length} {found.all.some((o) => o.also) ? 'options' : 'switches'} would work in all
              {found.hidden > 0 && `; ${found.hidden} more on other power methods`}
            </>
          }
        >
          {found.all.map((o) => (
            <SwitchRow
              key={`${o.row.product.region}/${o.row.product.slug}/${o.qty}/${o.also?.row.product.slug ?? ''}/${o.also?.qty ?? ''}`}
              o={o}
              replacing={oldName}
              onAdd={onAdd}
            />
          ))}
        </MoreOptions>
      ) : (
        found.options.length > 0 &&
        found.hidden > 0 && <p className="hint mt-2">{found.hidden} more would work on other power methods.</p>
      )}
    </FinderCard>
  );
}
