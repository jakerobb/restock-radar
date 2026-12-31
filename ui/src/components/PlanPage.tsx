import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDerived, useProducts, useSpecsGaps } from '../api/queries';
import { PUBLIC } from '../api/site';
import type { Derived, Product } from '../api/types';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { usePlan } from '../hooks/usePlan';
import { deviceKey, deviceLines, MAX_DEVICES, type PlanDevice } from '../lib/devices';
import { DeviceDialog, DeviceRow, GearDialog } from './PlanDevices';
import { useRegion } from '../hooks/useRegion';
import { inRegion, regionName } from '../lib/region';
import { planRegionState, refRegion } from '../lib/regionMismatch';
import { convertPlan } from '../lib/convertPlan';
import { productRef } from '../lib/compare';
import { DRIVE_SIZES_TB, driveBays, driveOf } from '../lib/nvrStorage';
import { cn } from '../lib/cn';
import { formatPrice, totalCents } from '../lib/format';
import { specsGapOf } from '../lib/specsGaps';
import { replaceFinders } from '../lib/replace';
import { groupAttached, listTitles } from '../lib/attached';
import { shareDrives, type DriveNeed, type DriveShare } from '../lib/drives';
import {
  decodePlan,
  DEFAULT_PLAN_NAME,
  defaultVariant,
  encodePlan,
  lineFor,
  lineKey,
  MAX_QTY,
  planTotals,
  viewLine,
  type LineState,
  type LineView,
  type PlanLine,
} from '../lib/plan';
import {
  budgetOf,
  includedScenario,
  powerOptions,
  withSiblings,
  type PowerOption,
  type Powering,
} from '../lib/powering';
import { rankHosts, takesPort } from '../lib/netPorts';
import { hostsOf, isHost, withPlugs } from '../lib/plugs';
import { buildTopology, type TopoNode } from '../lib/topology';
import {
  groupChecks,
  isPoePowered,
  overall,
  planChecks,
  type CheckVerdict,
  type DerivedLine,
  type TreeNode,
} from '../lib/planChecks';
import { activeQty, APP_NAME, HOSTED_ROLES, shadowPair, type HostedRole, type Hosting } from '../lib/roles';
import { availabilityNotes, statusInfo } from '../lib/status';
import { MAX_PLANS, nameTaken, uniqueName } from '../lib/planStore';
import { Dialog } from './Dialog';
import { TopologyGraph } from './TopologyGraph';
import { RoleFinder } from './RoleFinder';
import { NvrFinder } from './NvrFinder';
import { InjectorFinder } from './InjectorFinder';
import { InternetPortField } from './InternetPortField';
import { InternetSpeedField } from './InternetSpeedField';
import { KeepDaysField } from './KeepDaysField';
import { DeviceFinder, type DeviceKind } from './DeviceFinder';
import { PlanSearch } from './PlanSearch';
import { PlanRow, RowAction, RowOption } from './PlanRow';
import { PlugsIntoField, plugsIntoName } from './PlugsIntoField';
import { RegionBanner } from './RegionBanner';
import { SaleBadge } from './SaleBadge';
import { ShareLink } from './ShareLink';
import { AddToStoreCart } from './AddToStoreCart';
import { PlanWatchButton } from './alerts/PlanWatchDialog';
import { ConvertPlan } from './ConvertPlan';
import { ImportUnifi } from './ImportUnifi';
import { NamePlanDialog } from './NamePlanDialog';
import { SwitchFinder } from './SwitchFinder';
import { WanSwitchFinder } from './WanSwitchFinder';
import { RackFinder } from './RackFinder';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Notice } from './ui/Notice';
import { Select } from './ui/Select';
import type { Tone } from './ui/tone';
import { Page } from './ui/Page';
import { LoadState } from './ui/LoadState';

const STATE: Record<LineState, { label: string; tone: Tone }> = {
  in: statusInfo('Available'),
  preorder: statusInfo('PreOrderRegister'),
  distributors: statusInfo('RegionNotAvailable'),
  soon: statusInfo('ComingSoon'),
  out: statusInfo('SoldOut'),
  unlisted: { label: 'Variant no longer listed', tone: 'bad' },
  untracked: { label: 'No longer tracked', tone: 'bad' },
};

const VERDICT_TONE = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', unsure: 'text-muted' } as const;

const VERDICT: Record<CheckVerdict, { mark: string; tone: string }> = {
  ok: { mark: '✓', tone: 'text-ok' },
  bad: { mark: '✕', tone: 'text-bad' },
  warn: { mark: '!', tone: 'text-warn' },
  unknown: { mark: '?', tone: 'text-muted' },
  info: { mark: '•', tone: 'text-muted' },
};

/** A quantity box you can clear and retype in: only a whole number from 1 to 99 changes the plan, and leaving the box shows the real quantity. */
/** A numbered list when the order is the point (what goes in the rack, top to bottom), else bullets. */
/** A nested list of points, each with what is under it. */
function TreeList({ nodes, root }: { nodes: TreeNode[]; root?: boolean }) {
  if (nodes.length === 0) {
    return null;
  }
  return (
    <ul className={root ? 'mt-1 list-disc space-y-1 pl-5' : 'list-disc pl-5'}>
      {nodes.map((n, i) => (
        <li key={`${i}:${n.text}`}>
          {n.text}
          {n.children && <TreeList nodes={n.children} />}
        </li>
      ))}
    </ul>
  );
}

function ListTag({ ordered, children }: { ordered?: boolean; children: React.ReactNode }) {
  return ordered ? (
    <ol className="list-decimal pl-5 text-muted">{children}</ol>
  ) : (
    <ul className="list-disc pl-5 text-muted">{children}</ul>
  );
}

function QtyInput({ qty, label, onChange }: { qty: number; label: string; onChange: (qty: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  // Where the box was on screen before its change. A new quantity can resize the topology above the plan; scrolling by
  // however far the box moved keeps it under the pointer, so the next click on its arrows lands on it again.
  const was = useRef<number | null>(null);
  useLayoutEffect(() => {
    const top = was.current;
    was.current = null;
    if (top === null || !box.current) {
      return;
    }
    const moved = box.current.getBoundingClientRect().top - top;
    if (moved !== 0) {
      window.scrollBy({ top: moved, behavior: 'instant' });
    }
  }, [qty]);
  return (
    <input
      ref={box}
      type="number"
      min={1}
      max={MAX_QTY}
      className="w-16 rounded-lg border border-line bg-surface px-2 py-1 text-right text-ink"
      aria-label={label}
      value={draft ?? qty}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && Number.isInteger(n) && n >= 1 && n <= MAX_QTY && n !== qty) {
          was.current = e.target.getBoundingClientRect().top;
          onChange(n);
        }
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

/** How a line's switch can be powered, when that is a choice, and what has been chosen. */
interface PowerChoice {
  options: PowerOption[];
  /** The option in effect: chosen, or the one in the box; null when nothing has been chosen. */
  chosen: PowerOption | null;
  /** The name of the scenario that comes with the product. */
  included: string | null;
  adapterProduct: (slug: string) => Product | null;
  /** A product of the range, by slug, for an option that is a matter of which product it is. */
  sibling: (slug: string) => Product | null;
}

/** A hard drive the plan can put in an NVR's bays, and its size. */
interface DriveOption {
  product: Product;
  tb: number;
}

/** The drive bays of an NVR line, and the drives the plan can fill them with. */
interface DriveChoice {
  bays: number;
  /** How many of the line's units take drives: all but the shadow of a shadow mode pair, whose drives go in the primary. */
  units: number;
  /** Drives by size, smallest first. */
  options: DriveOption[];
}

/** A drive's size in a picker, with its price each and its stock where it isn't in stock. */
function driveLabel({ product, tb }: DriveOption, suffix: string): string {
  const v = defaultVariant(product);
  const cents = v ? totalCents(v) : null;
  return `${tb} TB${suffix}${cents !== null ? ` (+${formatPrice(cents, v!.currency)} each)` : ''}${v && v.status !== 'Available' ? ` — ${statusInfo(v.status).label.toLowerCase()}` : ''}`;
}

/** How an option powers a switch, without the watts: "210W AC adapter", "PoE". */
function powerName(o: PowerOption): string {
  return o.poeInputs && o.poeInputs.length > 1 ? 'PoE' : o.scenario.name.replace(/ input$/i, '');
}

/** What a row plugs into: the name of what was chosen, and the choice itself when there is one to make. */
interface PlugsInto {
  name: string | null;
  field: React.ReactNode;
}

function LineRow({
  view,
  editable,
  open,
  onToggle,
  onMove,
  attachedTo = [],
  replacement,
  linked,
  power,
  drives,
  driveShare = [],
  driveNeeds = [],
  adaptersElsewhere = () => 0,
  driveSizes,
  onReplace,
  plugsInto,
}: {
  view: LineView;
  editable: boolean;
  /** Whether its options are shown. */ open: boolean;
  onToggle: () => void;
  /** Told the line's new key when a choice makes it another line, so that it stays open; null when it is removed. */
  onMove: (to: string | null) => void;
  /** The titles of the lines this one belongs to (an NVR, for its drives), when it is shown under them. */ attachedTo?: string[];
  /** The line as the plan's own region sells it, when this one is from another and there is such a thing. */ replacement: {
    line: PlanLine;
    region: string;
  } | null;
  linked: { product: Product; label?: string }[];
  power: PowerChoice | null;
  drives: DriveChoice | null;
  /** The drives in the plan that are this line's (see shareDrives). */ driveShare?: DriveShare[];
  /** Every NVR's drive bays, to share the drives among them. */ driveNeeds?: DriveNeed[];
  /** How many of an adapter, by ref, the plan's other lines are powered by. */ adaptersElsewhere?: (
    ref: string,
  ) => number;
  /** The sizes this line can be, when it is a drive. */ driveSizes: DriveOption[] | null;
  /** Looks for something to take this line's place; absent when no finder covers this kind of product. */ onReplace?: () => void;
  /** What it plugs into, for a line that needs a port. */ plugsInto?: PlugsInto;
}) {
  const {
    lines,
    remove,
    changeQty,
    changeOwned,
    switchVariant,
    addOn,
    setDrives,
    swapProduct,
    moveLine,
    power: choosePower,
  } = usePlan();
  const { line, product, variant } = view;
  const key = lineKey(line);
  const state = STATE[view.state];
  const toggle = useRef<HTMLButtonElement>(null);
  const name = product?.title ?? line.ref;
  /** Makes the line another product, in its place and quantity. */
  const swapTo = (to: Product) => {
    const next = lineFor(to);
    swapProduct(key, to, line.qty);
    onMove(next && lineKey(next));
  };

  // Only this line's share of the drives, so changing them leaves another NVR's alone.
  const refOf = (k: string) => lines.find((x) => lineKey(x) === k)?.ref;
  const firstRef = driveShare[0] ? refOf(driveShare[0].key) : undefined;
  const chosenDrive = drives?.options.find((o) => productRef(o.product) === firstRef) ?? null;
  const driveTotal = driveShare.filter((s) => refOf(s.key) === firstRef).reduce((n, s) => n + s.qty, 0);
  const driveCount = drives ? Math.min(drives.bays, Math.max(1, Math.ceil(driveTotal / drives.units))) : 0;
  const fillBays = (p: Product | null, n: number) =>
    setDrives(driveNeeds, key, p ? lineFor(p, n * drives!.units) : null);

  const summary = [
    variant?.title || line.sku,
    ...(power?.chosen ? [powerName(power.chosen)] : []),
    ...(chosenDrive ? [`${driveCount} × ${chosenDrive.tb} TB`] : []),
    ...(plugsInto?.name ? [`plugs into ${plugsInto.name}`] : []),
    // When all of it is, the stock column says so.
    ...(line.owned && view.buy > 0 ? [`${line.owned} owned`] : []),
  ];

  const powerSelect = product && power && (
    <Select
      className="block w-full min-w-0 py-1 text-sm"
      aria-label={`Power for ${product.title}`}
      value={power.chosen?.code ?? ''}
      onChange={(e) => {
        const o = power.options.find((x) => x.code === Number(e.target.value));
        const to = o?.swapSlug ? power.sibling(o.swapSlug) : null;
        if (o && to) {
          swapTo(to);
        } else if (o) {
          // One adapter for each switch it powers: another product's line may already be using the adapter line.
          const adapter = o.adapter ? power.adapterProduct(o.adapter.slug) : null;
          choosePower(key, o.code, adapter, line.qty + (adapter ? adaptersElsewhere(productRef(adapter)) : 0));
        }
        // Answered in a closed row, the question goes away; its place in the tab order is the row's button.
        if (!open) {
          toggle.current?.focus();
        }
      }}
    >
      {!power.chosen && (
        <option value="" disabled>
          Choose how it is powered
        </option>
      )}
      {power.options.map((o) => (
        <option key={o.code} value={o.code}>
          {o.poeInputs && o.poeInputs.length > 1
            ? `PoE: ${o.poeInputs[0]!.watts}–${o.scenario.watts} W, by the port it is on`
            : `${powerName(o)}: ${o.scenario.watts} W`}
          {o.scenario.name === power.included && ' (included)'}
          {o.adapter && ' (adapter added)'}
          {o.swapSlug && ` (as ${power.sibling(o.swapSlug)?.title ?? o.swapSlug})`}
        </option>
      ))}
    </Select>
  );

  const options = editable && (
    <>
      {product && product.variants.length > 1 && (
        <RowOption label="Variant">
          <Select
            className="block w-full min-w-0 py-1 text-sm"
            aria-label={`Variant of ${product.title}`}
            value={variant?.sku ?? ''}
            onChange={(e) => {
              const next = product.variants.find((v) => v.sku === e.target.value);
              if (next) {
                switchVariant(key, next);
                onMove(lineKey({ ref: line.ref, sku: next.sku }));
              }
            }}
          >
            {!variant && <option value="">{line.sku} (no longer listed)</option>}
            {product.variants.map((v) => (
              <option key={v.sku} value={v.sku}>
                {v.title || v.sku}
              </option>
            ))}
          </Select>
        </RowOption>
      )}
      {powerSelect && <RowOption label="Power">{powerSelect}</RowOption>}
      {product && drives && (
        <RowOption label="Drives">
          <Select
            className="block min-w-0 flex-1 py-1 text-sm"
            aria-label={`Drives for ${product.title}`}
            value={chosenDrive?.product.slug ?? ''}
            onChange={(e) =>
              fillBays(
                drives.options.find((o) => o.product.slug === e.target.value)?.product ?? null,
                chosenDrive ? driveCount : drives.bays,
              )
            }
          >
            <option value="">No drives</option>
            {drives.options.map((o) => (
              <option key={o.product.slug} value={o.product.slug}>
                {driveLabel(o, ' drives')}
              </option>
            ))}
          </Select>
          {chosenDrive && (
            <>
              <span className="hint">×</span>
              <Select
                className="block w-16 py-1 text-sm"
                aria-label={`Number of drives for ${product.title}`}
                value={driveCount}
                onChange={(e) => fillBays(chosenDrive.product, Number(e.target.value))}
              >
                {Array.from({ length: drives.bays }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </>
          )}
        </RowOption>
      )}
      {product && driveSizes && (
        // Another size is another product: the line becomes it, in its place and quantity, and an NVR's drive picker, which reads the plan, follows.
        <RowOption label="Size">
          <Select
            className="block w-full min-w-0 py-1 text-sm"
            aria-label={`Size of ${product.title}`}
            value={product.slug}
            onChange={(e) => {
              const to = driveSizes.find((o) => o.product.slug === e.target.value)?.product;
              if (to && to.slug !== product.slug) {
                swapTo(to);
              }
            }}
          >
            {driveSizes.map((o) => (
              <option key={o.product.slug} value={o.product.slug}>
                {driveLabel(o, '')}
              </option>
            ))}
          </Select>
        </RowOption>
      )}
      {product && linked.length > 0 && (
        <RowOption label="Sold with it">
          <Select
            className="block w-full min-w-0 py-1 text-sm"
            aria-label={`Sold with ${product.title}`}
            value={linked.find((l) => lines.some((x) => x.ref === productRef(l.product)))?.product.slug ?? ''}
            onChange={(e) =>
              addOn(
                linked.map((l) => l.product),
                linked.find((l) => l.product.slug === e.target.value)?.product ?? null,
                line.qty,
              )
            }
          >
            <option value="">{product.linked_none ?? 'Nothing sold with it'}</option>
            {[...linked]
              .sort((a, b) => (a.label ?? a.product.title).localeCompare(b.label ?? b.product.title))
              .map(({ product: p, label }) => {
                const v = defaultVariant(p);
                const cents = v ? totalCents(v) : null;
                return (
                  <option key={p.slug} value={p.slug}>
                    {label ?? p.title}
                    {cents !== null && ` (+${formatPrice(cents, v!.currency)})`}
                    {v && v.status !== 'Available' && ` — ${statusInfo(v.status).label.toLowerCase()}`}
                  </option>
                );
              })}
          </Select>
        </RowOption>
      )}
      {plugsInto?.field && <RowOption label="Plugs into">{plugsInto.field}</RowOption>}
      <RowOption label="Already own">
        <Select
          className="block w-full min-w-0 py-1 text-sm"
          aria-label={`How many of ${product?.title ?? line.ref} you already own`}
          value={line.owned ?? 0}
          onChange={(e) => changeOwned(key, Number(e.target.value))}
        >
          {Array.from({ length: line.qty + 1 }, (_, n) => (
            <option key={n} value={n}>
              {n === 0 ? 'None owned' : n === line.qty ? (line.qty === 1 ? 'Owned' : 'All owned') : `${n} owned`}
            </option>
          ))}
        </Select>
      </RowOption>
    </>
  );

  return (
    <PlanRow
      name={name}
      open={open}
      onToggle={onToggle}
      toggleRef={toggle}
      indented={attachedTo.length > 0}
      above={attachedTo.length > 0 && <div className="-ml-4 text-xs text-muted">↳ for {listTitles(attachedTo)}</div>}
      title={
        product ? (
          <Link
            to="/p/$region/$slug"
            params={{ region: product.region, slug: product.slug }}
            className="font-medium text-accent underline-offset-2 hover:underline"
          >
            {product.title}
          </Link>
        ) : (
          <span className="font-medium">{line.ref}</span>
        )
      }
      summary={summary}
      prompt={
        editable && (
          <>
            {replacement && (
              <button
                type="button"
                className="mt-1 block cursor-pointer text-left text-xs text-accent underline underline-offset-2"
                onClick={() => {
                  moveLine(key, replacement.line);
                  onMove(lineKey(replacement.line));
                }}
              >
                Replace with {regionName(replacement.region)} equivalent
              </button>
            )}
            {/* The checks can't tell without it, so it is asked for even in a closed row. */}
            {powerSelect && !power.chosen && !open && <div className="mt-1 w-56">{powerSelect}</div>}
          </>
        )
      }
      each={
        <>
          {view.unitCents === null ? (
            <span className="text-muted">n/a</span>
          ) : (
            formatPrice(view.unitCents, view.currency)
          )}
          {/* A sale matters only while there is some of the line left to buy. */}
          {variant && view.buy > 0 && (
            <div>
              <SaleBadge variant={variant} />
            </div>
          )}
          {view.wasCents !== null && (
            <div className="ml-auto max-w-24 text-xs whitespace-normal text-muted">
              was {formatPrice(view.wasCents, view.currency)} when added
            </div>
          )}
        </>
      }
      qty={
        editable ? (
          <QtyInput
            qty={line.qty}
            label={`Quantity of ${product?.title ?? line.ref}`}
            onChange={(n) => changeQty(key, n)}
          />
        ) : (
          <span className="tabular-nums">{line.qty}</span>
        )
      }
      total={
        view.totalCents === null ? <span className="text-muted">n/a</span> : formatPrice(view.totalCents, view.currency)
      }
      stock={view.buy === 0 ? <Badge tone="neutral">Owned</Badge> : <Badge tone={state.tone}>{state.label}</Badge>}
      options={options}
      actions={
        editable ? (
          <>
            {onReplace && (
              <RowAction label={`Replace ${name}`} onClick={onReplace}>
                Replace
              </RowAction>
            )}
            <RowAction
              label={`Remove ${name} from the plan`}
              onClick={() => {
                remove(key);
                onMove(null);
              }}
            >
              Remove
            </RowAction>
          </>
        ) : undefined
      }
    />
  );
}

/** A controller the owner runs themselves: an entry in the plan, though not something to buy. */
function HostedRow({
  role,
  editable,
  open,
  onToggle,
}: {
  role: HostedRole;
  editable: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const { host } = usePlan();
  const name = `Self-hosted ${APP_NAME[role]}`;
  const none = <span className="text-muted">—</span>;
  return (
    <PlanRow
      name={name}
      open={open}
      onToggle={onToggle}
      title={<span className="font-medium">{name}</span>}
      summary={['You run it yourself; not a product']}
      each={none}
      qty={none}
      total={none}
      stock={none}
      actions={
        editable ? (
          <RowAction label={`Remove self-hosted ${APP_NAME[role]} from the plan`} onClick={() => host(role, null)}>
            Remove
          </RowAction>
        ) : undefined
      }
    />
  );
}

/** The size of a hard drive for an NVR's bays, from its SKU; null for anything else. */
function hddSizeOf(sku: string): number | null {
  const drive = /^(?:UACC-)?HDD-/i.test(sku) ? driveOf(sku) : null;
  return drive?.tb ?? null;
}

/** The hard drives of the sizes on offer that the store sells in a region, smallest first. */
function drivesIn(region: string, products: Map<string, Product>): DriveOption[] {
  return [...products.values()]
    .flatMap((p) => {
      const tb = p.region === region ? hddSizeOf(defaultVariant(p)?.sku ?? '') : null;
      return tb !== null && DRIVE_SIZES_TB.includes(tb) ? [{ product: p, tb }] : [];
    })
    .sort((a, b) => a.tb - b.tb);
}

/** The drives an NVR with bays can be given. */
function driveChoiceOf(
  d: Derived | null,
  product: Product | undefined,
  units: number,
  products: Map<string, Product>,
): DriveChoice | null {
  const bays = driveBays(d);
  if (!product || bays === 0 || units === 0) {
    return null;
  }
  const options = drivesIn(product.region, products);
  return options.length === 0 ? null : { bays, units, options };
}

/** The other sizes a drive line can be, itself among them; null when the line isn't a drive or has no other size. */
function driveSizesOf(view: LineView, products: Map<string, Product>): DriveOption[] | null {
  const { product, line } = view;
  const tb = product ? hddSizeOf(line.sku) : null;
  if (!product || tb === null) {
    return null;
  }
  const options = drivesIn(product.region, products);
  // A size the plan doesn't offer (the 8 TB drive) stays choosable on the line that has it.
  if (!options.some((o) => o.product.slug === product.slug)) {
    options.push({ product, tb });
  }
  return options.length < 2 ? null : options.sort((a, b) => a.tb - b.tb);
}

function powerChoiceOf(
  l: DerivedLine,
  powering: Powering,
  products: Map<string, Product>,
  allDerived: Derived[],
): PowerChoice | null {
  const base = powerOptions(l.derived);
  const product = l.view.product;
  if (!base || !l.derived || !product) {
    return null;
  }
  // The other products of its range (a Switch Ultra with its own adapter) are other ways to power it.
  const siblings =
    product.collection === ''
      ? []
      : allDerived.filter(
          (d) =>
            d.slug !== product.slug &&
            d.region === product.region &&
            products.get(`${d.region}/${d.slug}`)?.collection === product.collection,
        );
  const options = withSiblings(
    base,
    l.derived,
    siblings.map((d) => ({ slug: d.slug, derived: d })),
  );
  return {
    options,
    chosen: options.find((o) => o.code === budgetOf(l, powering).option?.code) ?? null,
    included: includedScenario(l.derived)?.name ?? null,
    adapterProduct: (slug) => products.get(`${product.region}/${slug}`) ?? null,
    sibling: (slug) => products.get(`${product.region}/${slug}`) ?? null,
  };
}

/** Which plan is being edited, and the ways to start, rename and delete them. */
function PlanSwitcher() {
  const { plans, activeId, name, select, create, rename, destroy } = usePlan();
  const [dialog, setDialog] = useState<'new' | 'rename' | 'delete' | null>(null);
  // Alphabetical in the list (with numbers in order: Plan 2 before Plan 10); the plans keep the order they were made in.
  const byName = useMemo(
    () => [...plans].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })),
    [plans],
  );
  const close = () => setDialog(null);
  const small = 'cursor-pointer text-sm text-muted underline underline-offset-2 hover:text-ink';
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Select
        className="min-w-0 max-w-full py-1 text-sm font-medium"
        value={activeId}
        onChange={(e) => select(e.target.value)}
        aria-label="Which plan"
      >
        {byName.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      <button type="button" className={small} onClick={() => setDialog('rename')}>
        Rename
      </button>
      <button type="button" className={small} onClick={() => setDialog('new')} disabled={plans.length >= MAX_PLANS}>
        New plan
      </button>
      <button type="button" className={small} onClick={() => setDialog('delete')}>
        Delete
      </button>
      {dialog === 'rename' && (
        <NamePlanDialog
          title="Rename this plan"
          label="Name"
          initial={name}
          submit="Rename"
          taken={(n) => nameTaken(plans, n, activeId)}
          onSubmit={(n) => {
            rename(n);
            close();
          }}
          onClose={close}
        />
      )}
      {dialog === 'new' && (
        <NamePlanDialog
          title="New plan"
          label="Name"
          initial={uniqueName(plans, `Plan ${plans.length + 1}`)}
          submit="Create"
          taken={(n) => nameTaken(plans, n)}
          onSubmit={(n) => {
            create(n);
            close();
          }}
          onClose={close}
        />
      )}
      {dialog === 'delete' && (
        <Dialog title="Delete this plan?" onClose={close}>
          <p className="mb-4 text-sm">
            “{name}” will be gone for good
            {plans.length === 1
              ? ' (you always have a plan, so it will be emptied and named “' + DEFAULT_PLAN_NAME + '” again)'
              : ''}
            .
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>
              Keep it
            </Button>
            <Button
              data-autofocus
              onClick={() => {
                destroy();
                close();
              }}
            >
              Delete
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** /plan?open=<id> opens one of this device's plans by its id, as a plan watch's alert does. */
export function validatePlanSearch(search: Record<string, unknown>): { open?: string } {
  return typeof search.open === 'string' && search.open !== '' ? { open: search.open } : {};
}

export default function PlanPage() {
  const { slug } = useParams({ strict: false }) as { slug?: string };
  const { open } = useSearch({ strict: false }) as { open?: string };
  const navigate = useNavigate();
  const mine = usePlan();
  const { select } = mine;
  useEffect(() => {
    if (open === undefined) {
      return;
    }
    select(open);
    void navigate({ to: '/plan', search: {}, replace: true });
  }, [open, select, navigate]);
  const productsQuery = useProducts();
  const derivedQuery = useDerived();
  const { data: productData } = productsQuery;
  const { data: derived } = derivedQuery;
  const { data: gaps } = useSpecsGaps();
  const { region, setRegion } = useRegion();
  // What can be added is what the chosen store sells; the plan itself may hold lines from any.
  const offered = useMemo(() => inRegion(productData?.products ?? [], region), [productData?.products, region]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [saving, setSaving] = useState(false);

  const shared = slug !== undefined;
  // Numbers in a link mean something only next to the catalog, so a shared plan waits for it.
  const decoded = useMemo(
    () => (slug === undefined || !productData ? undefined : decodePlan(slug, productData.products)),
    [slug, productData],
  );
  const lines = useMemo(() => (shared ? (decoded?.lines ?? []) : mine.lines), [shared, decoded, mine.lines]);
  const products = useMemo(
    () => new Map((productData?.products ?? []).map((p) => [`${p.region}/${p.slug}`, p])),
    [productData?.products],
  );
  const views = useMemo(() => lines.map((l) => viewLine(l, products)), [lines, products]);
  const totals = useMemo(() => planTotals(views), [views]);
  const regionState = useMemo(
    () =>
      planRegionState(
        lines.map((l) => l.ref),
        region,
      ),
    [lines, region],
  );
  // In a plan that mixes stores, a line from one other than the plan's main one can be swapped for what that sells, where it sells it.
  const replacementOf = (line: PlanLine): { line: PlanLine; region: string } | null => {
    if (regionState.kind !== 'mixed' || refRegion(line.ref) === regionState.region || !productData) {
      return null;
    }
    const to = convertPlan([line], {}, productData.products, regionState.region).lines[0];
    return to ? { line: to, region: regionState.region } : null;
  };
  const derivedLines = useMemo(() => {
    const byRef = new Map((derived ?? []).map((d) => [`${d.region}/${d.slug}`, d]));
    return views.map((view) => ({
      view,
      derived: byRef.get(view.line.ref) ?? null,
      gap: specsGapOf(view.product, gaps),
    }));
  }, [views, derived, gaps]);
  const hosting: Hosting = useMemo(
    () => (shared ? (decoded?.hosting ?? {}) : mine.hosting),
    [shared, decoded, mine.hosting],
  );
  const powering = useMemo(
    () => (shared ? (decoded?.powering ?? {}) : mine.powering),
    [shared, decoded, mine.powering],
  );
  const devices = useMemo(() => (shared ? (decoded?.devices ?? []) : mine.devices), [shared, decoded, mine.devices]);
  const plugs = useMemo(() => (shared ? (decoded?.plugs ?? {}) : mine.plugs), [shared, decoded, mine.plugs]);
  // What the checks, the topology and the finders see: the products, and the devices described in the plan, which take ports and PoE too.
  const checkLines = useMemo(
    () => withPlugs([...derivedLines, ...deviceLines(devices)], plugs),
    [derivedLines, devices, plugs],
  );
  const hosts = useMemo(() => rankHosts(hostsOf(checkLines)), [checkLines]);
  /** What a row plugs into, for one that needs a port. */
  const plugsIntoOf = (key: string): PlugsInto | undefined => {
    const l = checkLines.find((x) => lineKey(x.view.line) === key);
    if (!l || isHost(l) || !(takesPort(l) || isPoePowered(l, powering))) {
      return undefined;
    }
    const name = plugsIntoName(l, hosts);
    // Nothing is asked while there are fewer than two to choose from.
    const asked = !shared && (hosts.length > 1 || name !== null);
    return {
      name,
      field: asked && <PlugsIntoField line={l} hosts={hosts} onChange={(host) => mine.plugInto(key, host)} />,
    };
  };
  // The rows whose options are shown, by line key (or role, for a self-hosted controller).
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());
  const toggleRow = (key: string) =>
    setOpenRows((rows) => (rows.has(key) ? new Set([...rows].filter((k) => k !== key)) : new Set([...rows, key])));
  /** Keeps a row open, if it is, when it becomes another line; with null, forgets it. */
  const moveRow = (from: string, to: string | null) =>
    setOpenRows((rows) =>
      rows.has(from) ? new Set([...rows].flatMap((k) => (k !== from ? [k] : to === null ? [] : [to]))) : rows,
    );
  const empty = lines.length === 0 && devices.length === 0;
  const [editingDevice, setEditingDevice] = useState<PlanDevice | 'new-device' | 'new-gear' | null>(null);
  const keepDays = shared ? decoded?.keepDays : mine.keepDays;
  const ispMbps = shared ? decoded?.ispMbps : mine.ispMbps;
  const ispPort = shared ? decoded?.ispPort : mine.ispPort;
  const internet = useMemo(() => ({ mbps: ispMbps, port: ispPort }), [ispMbps, ispPort]);
  const checks = useMemo(
    () => planChecks(checkLines, hosting, powering, undefined, keepDays, ispMbps, ispPort),
    [checkLines, hosting, powering, keepDays, ispMbps, ispPort],
  );
  const answer = useMemo(() => overall(checks), [checks]);
  const shareSlug = encodePlan(
    lines,
    productData?.products ?? [],
    hosting,
    powering,
    shared ? (decoded?.name ?? DEFAULT_PLAN_NAME) : mine.name,
    devices,
    keepDays,
    ispMbps,
    ispPort,
    plugs,
  );
  const topology = useMemo(
    () => buildTopology(checkLines, hosting, powering, internet),
    [checkLines, hosting, powering, internet],
  );
  // Pointing at a check outlines the boxes it is about, and pointing at a box outlines its checks.
  const [hotCheck, setHotCheck] = useState<string | null>(null);
  const [hotNode, setHotNode] = useState<TopoNode | null>(null);
  const wide = useMediaQuery('(min-width: 80rem)'); // Tailwind's xl: two columns under a full-width topology, which is open
  const [finding, setFinding] = useState(false);
  // The line something is being found to replace, and the plan it is in.
  const [replacing, setReplacing] = useState<{ plan: string; key: string } | null>(null);
  const [findingNvr, setFindingNvr] = useState(false);
  const [findingRack, setFindingRack] = useState(false);
  const [findingInjector, setFindingInjector] = useState(false);
  const [findingRoles, setFindingRoles] = useState(false);
  const [findingWan, setFindingWan] = useState(false);
  // Access points and cameras can be looked for whatever the plan holds: wanting one is no shortfall.
  const [findingDevice, setFindingDevice] = useState<DeviceKind | null>(null);
  const [searching, setSearching] = useState(false);
  const replacingLine =
    !shared && replacing?.plan === mine.activeId
      ? derivedLines.find((l) => lineKey(l.view.line) === replacing.key)
      : undefined;
  const replacingKinds = replacingLine ? replaceFinders(replacingLine, derivedLines, hosting) : [];
  // The button that asked for a replacement can be well away from where the finders appear.
  const replaceArea = useRef<HTMLDivElement>(null);
  const replacingKey = replacingLine && replacing?.key;
  useEffect(() => {
    if (replacingKey) {
      replaceArea.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
  }, [replacingKey]);
  /** Swaps lines for what a finder found; what was plugged into them goes on the first of it that is a switch or gateway. */
  const swapIn = (added: PlanLine[], old: PlanLine[]) => {
    const isNewHost = (line: PlanLine) =>
      isHost({
        view: viewLine(line, products),
        derived: (derived ?? []).find((d) => `${d.region}/${d.slug}` === line.ref) ?? null,
      });
    const host = added.find(isNewHost);
    mine.substitute(old.map(lineKey), added, host && lineKey(host));
    for (const l of old) {
      moveRow(lineKey(l), null);
    }
  };
  const takeItsPlace = (added: PlanLine[], alsoReplacing: PlanLine[]) => {
    if (!replacingLine) {
      return;
    }
    swapIn(added, [replacingLine.view.line, ...alsoReplacing]);
    setReplacing(null);
  };
  const stopReplacing = () => setReplacing(null);
  const shortfall = checks.some((c) => c.shortfall);
  const injectorShortfall = checks.some((c) => c.injectorShortfall);
  const nvrShortfall = checks.some((c) => c.nvrShortfall);
  const wanShortfall = checks.some((c) => c.wanShortfall);
  // Something goes in a rack, or there is a rack: a rack can be looked for whether or not the plan's fits.
  const racking = checks.some((c) => c.id === 'rack' || c.id === 'rack-fit');
  const missingRoles = checks.flatMap((c) => (c.roleShortfall ? [c.roleShortfall] : []));
  const roleShortfall = missingRoles.length > 0;
  const roleLabel = missingRoles.includes('gateway')
    ? missingRoles.length > 1
      ? 'a gateway or controller'
      : 'a gateway'
    : 'a controller';
  const clearControl = confirmClear ? (
    <div className="flex items-center gap-3">
      <span>Remove every line?</span>
      <Button
        variant="secondary"
        className="py-1 text-sm"
        onClick={() => {
          mine.replace([]);
          setConfirmClear(false);
        }}
      >
        Yes, clear the plan
      </Button>
      <button
        type="button"
        className="cursor-pointer underline underline-offset-2"
        onClick={() => setConfirmClear(false)}
      >
        Keep it
      </button>
    </div>
  ) : (
    <button
      type="button"
      className="cursor-pointer text-muted underline underline-offset-2 hover:text-ink"
      onClick={() => setConfirmClear(true)}
    >
      Clear the plan
    </button>
  );
  const leaveShared = () => void navigate({ to: '/plan', replace: true });
  // A finder's button stays where it is while the finder is open, shown pressed; pressing it again closes the finder.
  const findButton = (label: string, open: boolean, setOpen: (open: boolean) => void) => (
    <Button
      key={label}
      variant="secondary"
      aria-pressed={open}
      className={cn('py-1 text-sm', open && 'border-accent bg-accent/10')}
      onClick={() => {
        if (!open) {
          setReplacing(null);
        }
        setOpen(!open);
      }}
    >
      {label}
    </Button>
  );
  const deviceButtons = (['ap', 'camera'] as const).map((k) =>
    findButton(k === 'ap' ? 'Find an access point' : 'Find a camera', findingDevice === k, (open) =>
      setFindingDevice(open ? k : null),
    ),
  );
  const deviceFinder = !shared && findingDevice && (
    <DeviceFinder
      key={findingDevice}
      kind={findingDevice}
      plan={checkLines}
      products={offered}
      derived={derived ?? []}
      hosting={hosting}
      powering={powering}
      internet={internet}
      keepDays={keepDays}
      onAdd={(added) => {
        for (const l of added) {
          mine.add(l);
        }
        setFindingDevice(null);
      }}
      onClose={() => setFindingDevice(null)}
    />
  );

  return (
    <Page title="Build plan" width="4xl" className="xl:max-w-[88rem]">
      <p className="hint mt-1">
        What you intend to use, with current prices and whether it adds up. Nothing is bought here. Your plans are kept
        in this browser.
      </p>
      {!shared && (
        <div className="mt-3">
          <PlanSwitcher />
        </div>
      )}

      {productData && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          {!shared && (
            <Button variant="secondary" className="py-1 text-sm" onClick={() => setSearching(true)}>
              Add product
            </Button>
          )}
          {!shared && (
            <Button
              variant="secondary"
              className="py-1 text-sm"
              onClick={() => setEditingDevice('new-device')}
              disabled={mine.devices.length >= MAX_DEVICES}
            >
              Add device or drop
            </Button>
          )}
          {!shared && (
            <Button
              variant="secondary"
              className="py-1 text-sm"
              onClick={() => setEditingDevice('new-gear')}
              disabled={mine.devices.length >= MAX_DEVICES}
            >
              Add third-party gear
            </Button>
          )}
          {!shared && <ImportUnifi products={offered} region={region} />}
          <ConvertPlan
            name={shared ? (decoded?.name ?? DEFAULT_PLAN_NAME) : mine.name}
            lines={lines}
            hosting={hosting}
            powering={powering}
            devices={devices}
            keepDays={keepDays}
            ispMbps={ispMbps}
            ispPort={ispPort}
            plugs={plugs}
            products={productData.products}
            regions={productData.regions}
            suggested={
              lines.some((l) => !l.ref.startsWith(`${region}/`))
                ? region
                : (productData.regions.find((r) => r !== region) ?? region)
            }
          />
          <AddToStoreCart
            name={shared ? (decoded?.name ?? DEFAULT_PLAN_NAME) : mine.name}
            views={views}
            region={region}
          />
          {PUBLIC && !shared && (
            <PlanWatchButton plan={{ id: mine.activeId, name: mine.name, lines: mine.lines }} products={products} />
          )}
          {shareSlug !== '' && <ShareLink what="plan" url={`${window.location.origin}/plan/${shareSlug}`} />}
        </div>
      )}
      {productData && regionState.kind !== 'none' && regionState.kind !== 'match' && (
        <RegionBanner
          actions={
            <>
              {regionState.region !== region && (
                <Button variant="secondary" className="py-1 text-sm" onClick={() => setRegion(regionState.region)}>
                  Switch region to {regionName(regionState.region)}
                </Button>
              )}
              <ConvertPlan
                cta
                name={shared ? (decoded?.name ?? DEFAULT_PLAN_NAME) : mine.name}
                lines={lines}
                hosting={hosting}
                powering={powering}
                devices={devices}
                keepDays={keepDays}
                ispMbps={ispMbps}
                ispPort={ispPort}
                plugs={plugs}
                products={productData.products}
                regions={productData.regions}
                suggested={region}
              />
            </>
          }
        >
          {regionState.kind === 'elsewhere'
            ? `This plan is made of ${regionName(regionState.region)} store products, but your region is set to ${regionName(region)}.`
            : `This plan mixes stores: ${regionState.counts.map((c) => `${c.count} ${c.count === 1 ? 'line' : 'lines'} from ${regionName(c.region)}`).join(', ')}. Each store has its own prices, currency and cart.`}
        </RegionBanner>
      )}
      {editingDevice &&
        !shared &&
        (() => {
          const save = (d: PlanDevice) => {
            mine.putDevice(d);
            setEditingDevice(null);
          };
          const close = () => setEditingDevice(null);
          if (editingDevice === 'new-device') {
            return <DeviceDialog onSave={save} onClose={close} />;
          }
          if (editingDevice === 'new-gear') {
            return <GearDialog onSave={save} onClose={close} />;
          }
          return editingDevice.kind === 'device' ? (
            <DeviceDialog initial={editingDevice} onSave={save} onClose={close} />
          ) : (
            <GearDialog initial={editingDevice} onSave={save} onClose={close} />
          );
        })()}
      {searching && productData && (
        <PlanSearch
          products={offered}
          refs={lines.map((l) => l.ref)}
          inPlan={(ref) => mine.lines.filter((l) => l.ref === ref).reduce((n, l) => n + l.qty, 0)}
          onAdd={mine.add}
          onClose={() => setSearching(false)}
        />
      )}

      {shared && decoded === null && (
        <Notice tone="bad" className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>That link doesn't hold a plan; it may have been cut short.</span>
          <button type="button" className="cursor-pointer text-sm underline underline-offset-2" onClick={leaveShared}>
            Back to my plan
          </button>
        </Notice>
      )}
      {shared && decoded && (
        <Notice tone="ok" className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>
            This is a plan someone shared with you: <strong>{decoded.name}</strong>. It isn’t one of yours.
            {decoded.unknown > 0 &&
              ` ${decoded.unknown === 1 ? '1 item in it isn’t' : `${decoded.unknown} items in it aren’t`} tracked here, so ${decoded.unknown === 1 ? 'it is' : 'they are'} left out.`}
          </span>
          <Button
            variant="secondary"
            className="py-1 text-sm"
            onClick={() => setSaving(true)}
            disabled={mine.plans.length >= MAX_PLANS}
          >
            Save as a new plan
          </Button>
          <button type="button" className="cursor-pointer text-sm underline underline-offset-2" onClick={leaveShared}>
            Back to my plan
          </button>
        </Notice>
      )}
      {saving && decoded && (
        <NamePlanDialog
          title="Save as a new plan"
          label="Name for your copy"
          initial={uniqueName(mine.plans, decoded.name)}
          submit="Save"
          taken={(n) => nameTaken(mine.plans, n)}
          onSubmit={(n) => {
            mine.create(
              n,
              views.map((v) => ({ ...v.line, addedCents: v.unitCents })),
              decoded.hosting,
              decoded.powering,
              decoded.devices,
              decoded.keepDays,
              decoded.ispMbps,
              decoded.ispPort,
              decoded.plugs,
            );
            setSaving(false);
            leaveShared();
          }}
          onClose={() => setSaving(false)}
        />
      )}
      <LoadState queries={[productsQuery, derivedQuery]} what="the catalog" className="mt-4" />

      {productData && empty && (
        <p className="py-8 text-muted">
          Nothing in the plan yet. Add products from the{' '}
          <Link to="/find" className="underline">
            finder
          </Link>
          , a product page or a comparison.
        </p>
      )}
      {productData && empty && !shared && (
        <>
          <div className="flex flex-wrap gap-2">{deviceButtons}</div>
          {deviceFinder}
        </>
      )}

      {productData &&
        !empty &&
        // Stacked when narrow; wide, the plan and what it needs go on the left and the checks on the right.
        (() => {
          const planCard = (
            // Relative, so the table's text for screen readers scrolls with it, and doesn't widen the whole page on a phone.
            <Card className="relative mt-4 overflow-x-auto" aria-label="Plan">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col" className="text-right">
                      Each
                    </th>
                    <th scope="col" className="text-right">
                      Qty
                    </th>
                    <th scope="col" className="text-right">
                      Total
                    </th>
                    <th scope="col">Stock</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const pair = shadowPair(derivedLines);
                    const rows = derivedLines.map((l) => {
                      const { view: v, derived: d } = l;
                      const drives = driveChoiceOf(d, v.product, activeQty(l, pair), products);
                      const power = powerChoiceOf({ view: v, derived: d }, powering, products, derived ?? []);
                      const linked = (v.product?.linked ?? []).flatMap((l) => {
                        const p = products.get(`${v.product!.region}/${l.slug}`);
                        return p ? [{ product: p, label: l.label }] : [];
                      });
                      const adapter = power?.chosen?.adapter ? power.adapterProduct(power.chosen.adapter.slug) : null;
                      return {
                        key: lineKey(v.line),
                        ref: v.line.ref,
                        title: v.product?.title ?? v.line.ref,
                        v,
                        d,
                        drives,
                        power,
                        linked,
                        adapter,
                      };
                    });
                    // Lines don't say which NVR their drives are for, or which switch an adapter powers, so both are worked out from the plan.
                    const needs: DriveNeed[] = rows.flatMap((r) =>
                      r.drives
                        ? [
                            {
                              key: r.key,
                              qty: r.drives.units,
                              bays: r.drives.bays,
                              refs: r.drives.options.map((o) => productRef(o.product)),
                            },
                          ]
                        : [],
                    );
                    const shares = shareDrives(
                      derivedLines.map((l) => l.view.line),
                      needs,
                    );
                    const adapterUse = new Map<string, number>();
                    for (const r of rows) {
                      if (r.adapter) {
                        adapterUse.set(
                          productRef(r.adapter),
                          (adapterUse.get(productRef(r.adapter)) ?? 0) + r.v.line.qty,
                        );
                      }
                    }
                    const refOf = new Map(derivedLines.map((l) => [lineKey(l.view.line), l.view.line.ref]));
                    return groupAttached(
                      rows.map((r) => {
                        const share = shares.get(r.key) ?? [];
                        const adds = [
                          ...share.map((s) => refOf.get(s.key)!),
                          ...r.linked.map((l) => productRef(l.product)),
                          ...(r.adapter ? [productRef(r.adapter)] : []),
                        ];
                        const own = r.adapter ? productRef(r.adapter) : null;
                        const elsewhere = (ref: string) =>
                          (adapterUse.get(ref) ?? 0) - (own === ref ? r.v.line.qty : 0);
                        return { ...r, adds, share, elsewhere, needs };
                      }),
                    );
                  })().map(({ item: { v, d, drives, power, linked, share, elsewhere, needs }, for: owners }) => (
                    <LineRow
                      key={lineKey(v.line)}
                      view={v}
                      editable={!shared}
                      open={openRows.has(lineKey(v.line))}
                      onToggle={() => toggleRow(lineKey(v.line))}
                      onMove={(to) => moveRow(lineKey(v.line), to)}
                      attachedTo={owners}
                      onReplace={
                        replaceFinders({ view: v, derived: d }, derivedLines, hosting).length > 0
                          ? () => {
                              setFinding(false);
                              setFindingNvr(false);
                              setFindingInjector(false);
                              setFindingRoles(false);
                              setFindingWan(false);
                              setFindingDevice(null);
                              setReplacing({ plan: mine.activeId, key: lineKey(v.line) });
                            }
                          : undefined
                      }
                      replacement={replacementOf(v.line)}
                      drives={drives}
                      driveShare={share}
                      driveNeeds={needs}
                      adaptersElsewhere={elsewhere}
                      driveSizes={driveSizesOf(v, products)}
                      power={power}
                      linked={linked}
                      plugsInto={plugsIntoOf(lineKey(v.line))}
                    />
                  ))}
                  {HOSTED_ROLES.filter((r) => hosting[r]).map((role) => (
                    <HostedRow
                      key={role}
                      role={role}
                      editable={!shared}
                      open={openRows.has(role)}
                      onToggle={() => toggleRow(role)}
                    />
                  ))}
                  {devices.map((d) => (
                    <DeviceRow
                      key={d.id}
                      device={d}
                      editable={!shared}
                      open={openRows.has(deviceKey(d))}
                      onToggle={() => toggleRow(deviceKey(d))}
                      onEdit={() => setEditingDevice(d)}
                      onRemove={() => mine.removeDevice(d.id)}
                      plugsInto={plugsIntoOf(deviceKey(d))}
                    />
                  ))}
                </tbody>
              </table>
              <div className="mt-3 space-y-1 border-t border-line pt-3 text-right" aria-label="Totals">
                {totals.sums.map((s) => (
                  <div key={s.currency} className="text-lg font-semibold tabular-nums">
                    Total {formatPrice(s.cents, s.currency)}
                  </div>
                ))}
                {totals.unpriced > 0 && (
                  <div className="hint">
                    {totals.unpriced === 1 ? '1 line has' : `${totals.unpriced} lines have`} no price and isn't counted.
                  </div>
                )}
                {!shared && (
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 text-sm">
                    {clearControl}
                  </div>
                )}
              </div>
            </Card>
          );
          const checksCard = checks.length > 0 && (
            <Card className="mt-4" title="Does it add up?" titleClassName="text-lg">
              {answer && (
                <p
                  className={`mt-1 mb-2 text-4xl font-bold ${VERDICT_TONE[answer.tone]}`}
                  aria-label={`Answer: ${answer.word}`}
                >
                  {answer.word} <span aria-hidden>{answer.emoji}</span>
                </p>
              )}
              {groupChecks(checks).map((g) => (
                <section key={g.title ?? 'general'} className="mt-3 first:mt-0" aria-label={g.title ?? undefined}>
                  {g.title && <h3 className="eyebrow mt-3 mb-1 text-sm font-semibold">{g.title}</h3>}
                  <ul className="divide-y divide-line text-sm">
                    {g.checks.map((c) => (
                      <li
                        key={c.id}
                        className={`flex gap-2 py-1.5 ${hotNode?.checks.includes(c.id) ? 'bg-accent/10' : ''}`}
                        onMouseEnter={() => setHotCheck(c.id)}
                        onMouseLeave={() => setHotCheck(null)}
                        onFocus={() => setHotCheck(c.id)}
                        onBlur={() => setHotCheck(null)}
                      >
                        <span aria-hidden className={`w-4 shrink-0 text-center font-bold ${VERDICT[c.verdict].tone}`}>
                          {VERDICT[c.verdict].mark}
                        </span>
                        <div className="min-w-0 flex-1">
                          {c.detail ? (
                            <details>
                              <summary className="cursor-pointer">
                                <span className="font-medium">{c.label}: </span>
                                {c.text}
                              </summary>
                              <div className="mt-1 space-y-2 pl-5 text-muted">
                                {c.detail.map((blk) => (
                                  <div key={blk.title}>
                                    <div className="font-medium text-ink">{blk.title}</div>
                                    <ul className="list-disc pl-5">
                                      {blk.rows.map((r) => (
                                        <li key={typeof r === 'string' ? r : r.text}>
                                          {typeof r === 'string' ? r : r.text}
                                          {typeof r !== 'string' && (
                                            <ul className="list-disc pl-5">
                                              {r.items.map((i) => (
                                                <li key={i}>{i}</li>
                                              ))}
                                            </ul>
                                          )}
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                ))}
                              </div>
                            </details>
                          ) : c.tree ? (
                            <>
                              {c.tree.note && <p className="mb-1 text-muted">{c.tree.note}</p>}
                              {c.tree.sections.map((sec) => (
                                <div key={sec.heading} className="mb-2 last:mb-0">
                                  <span className="font-medium">{sec.heading}:</span>
                                  <TreeList nodes={sec.nodes} root />
                                </div>
                              ))}
                            </>
                          ) : c.stock ? (
                            <>
                              <span className="font-medium">{c.label}: </span>
                              {c.text}
                              <ul className="mt-1 list-disc space-y-1 pl-5">
                                {c.stock.items.map((v) => (
                                  <li key={lineKey(v.line)}>
                                    {v.buy > 1 && `${v.buy} × `}
                                    {v.product?.title ?? v.line.ref}
                                    <Badge tone={STATE[v.state].tone} className="ml-1.5">
                                      {STATE[v.state].label}
                                    </Badge>
                                    {v.variant?.restock_eta && (
                                      <span className="ml-1.5 text-xs text-muted">restock {v.variant.restock_eta}</span>
                                    )}
                                    {v.variant && availabilityNotes(v.variant).length > 0 && (
                                      <span className="ml-1.5 text-xs text-muted">
                                        {availabilityNotes(v.variant).join(' · ')}
                                      </span>
                                    )}
                                    {v.totalCents !== null && (
                                      <span className="ml-1.5 text-muted">{formatPrice(v.totalCents, v.currency)}</span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                              {c.stock.note && <p className="mt-1 text-muted">{c.stock.note}</p>}
                            </>
                          ) : c.groups ? (
                            <>
                              <span className="font-medium">{c.label}:</span>
                              <ul className="mt-1 list-disc space-y-1 pl-5">
                                {c.groups.map((g) => (
                                  <li key={g.text}>
                                    {g.text}
                                    {g.items && g.items.length > 0 && (
                                      <ListTag ordered={g.ordered}>
                                        {g.items.map((i, n) => (
                                          <li key={`${n}:${i}`}>{i}</li>
                                        ))}
                                      </ListTag>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </>
                          ) : (
                            <>
                              <span className="font-medium">{c.label}: </span>
                              {c.text}
                            </>
                          )}
                          {!shared && c.id === 'nvr' && (
                            <KeepDaysField keepDays={keepDays} onChange={mine.setKeepDays} />
                          )}
                          {!shared && c.id === 'role-gateway' && (
                            <div className="flex flex-wrap gap-x-6">
                              <InternetSpeedField key={mine.activeId} ispMbps={ispMbps} onChange={mine.setIspMbps} />
                              <InternetPortField ispPort={ispPort} onChange={mine.setIspPort} />
                            </div>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              <p className="mt-2 text-xs text-muted">
                Based on published specifications and any corrections/additions. Unknown stats are labeled as such, not
                guessed.
              </p>
              {!shared && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {deviceButtons}
                  {roleShortfall && findButton(`Find ${roleLabel}`, findingRoles, setFindingRoles)}
                  {nvrShortfall && findButton('Find an NVR', findingNvr, setFindingNvr)}
                  {/* Offered even when nothing is short, to leave ports free for devices not in the plan yet. */}
                  {findButton('Find a switch', finding, setFinding)}
                  {wanShortfall && findButton('Find a WAN switch', findingWan, setFindingWan)}
                  {injectorShortfall && findButton('Find a PoE injector', findingInjector, setFindingInjector)}
                  {racking && findButton('Find a rack', findingRack, setFindingRack)}
                </div>
              )}
            </Card>
          );
          const finders = (
            <div>
              {!shared && finding && (
                <SwitchFinder
                  plan={checkLines}
                  covered={!shortfall}
                  products={offered}
                  derived={derived ?? []}
                  powering={powering}
                  internet={internet}
                  onAdd={(added, replacing) => {
                    swapIn(added, replacing);
                    setFinding(false);
                  }}
                  onClose={() => setFinding(false)}
                />
              )}
              {replacingLine && (
                <div ref={replaceArea} key={replacing!.key} className="scroll-mt-16">
                  {replacingKinds.includes('switch') && (
                    <SwitchFinder
                      plan={checkLines}
                      replacing={replacingLine}
                      products={offered}
                      derived={derived ?? []}
                      powering={powering}
                      internet={internet}
                      onAdd={takeItsPlace}
                      onClose={stopReplacing}
                    />
                  )}
                  {replacingKinds.includes('wan') && (
                    <WanSwitchFinder
                      plan={checkLines}
                      replacing={replacingLine}
                      products={offered}
                      derived={derived ?? []}
                      ispMbps={ispMbps}
                      ispPort={ispPort}
                      onAdd={takeItsPlace}
                      onClose={stopReplacing}
                    />
                  )}
                  {replacingKinds.includes('injector') && (
                    <InjectorFinder
                      plan={checkLines}
                      replacing={replacingLine}
                      products={offered}
                      derived={derived ?? []}
                      powering={powering}
                      internet={internet}
                      onAdd={takeItsPlace}
                      onClose={stopReplacing}
                    />
                  )}
                  {replacingKinds.includes('role') && (
                    <RoleFinder
                      plan={checkLines}
                      replacing={replacingLine}
                      products={offered}
                      derived={derived ?? []}
                      hosting={hosting}
                      ispMbps={ispMbps}
                      ispPort={ispPort}
                      onHost={(role, only) => {
                        mine.host(role, 'self');
                        // Running the one thing it was wanted for yourself leaves nothing to buy in its place.
                        if (only) {
                          mine.remove(lineKey(replacingLine.view.line));
                          setReplacing(null);
                        }
                      }}
                      onAdd={takeItsPlace}
                      onClose={stopReplacing}
                    />
                  )}
                  {replacingKinds.includes('nvr') && (
                    <NvrFinder
                      plan={checkLines}
                      replacing={replacingLine}
                      products={offered}
                      derived={derived ?? []}
                      onAdd={takeItsPlace}
                      onClose={stopReplacing}
                    />
                  )}
                  {replacingKinds.includes('rack') && (
                    <RackFinder
                      plan={checkLines}
                      replacing={replacingLine}
                      products={offered}
                      derived={derived ?? []}
                      onAdd={takeItsPlace}
                      onClose={stopReplacing}
                    />
                  )}
                </div>
              )}
              {wanShortfall && !shared && findingWan && (
                <WanSwitchFinder
                  plan={checkLines}
                  products={offered}
                  derived={derived ?? []}
                  ispMbps={ispMbps}
                  ispPort={ispPort}
                  onAdd={(added, replacing) => {
                    swapIn(added, replacing);
                    setFindingWan(false);
                  }}
                  onClose={() => setFindingWan(false)}
                />
              )}
              {injectorShortfall && !shared && findingInjector && (
                <InjectorFinder
                  plan={checkLines}
                  products={offered}
                  derived={derived ?? []}
                  powering={powering}
                  internet={internet}
                  onAdd={(added, replacing) => {
                    swapIn(added, replacing);
                  }}
                  onClose={() => setFindingInjector(false)}
                />
              )}
              {roleShortfall && !shared && findingRoles && (
                <RoleFinder
                  plan={checkLines}
                  products={offered}
                  derived={derived ?? []}
                  hosting={hosting}
                  ispMbps={ispMbps}
                  ispPort={ispPort}
                  onHost={(role) => mine.host(role, 'self')}
                  onAdd={(added, replacing) => {
                    swapIn(added, replacing);
                  }}
                  onClose={() => setFindingRoles(false)}
                />
              )}
              {deviceFinder}
              {nvrShortfall && !shared && findingNvr && (
                <NvrFinder
                  plan={checkLines}
                  products={offered}
                  derived={derived ?? []}
                  onAdd={(added, replacing) => {
                    swapIn(added, replacing);
                  }}
                  onClose={() => setFindingNvr(false)}
                />
              )}
              {racking && !shared && findingRack && (
                <RackFinder
                  plan={checkLines}
                  products={offered}
                  derived={derived ?? []}
                  onAdd={(added, replacing) => {
                    swapIn(added, replacing);
                    setFindingRack(false);
                  }}
                  onClose={() => setFindingRack(false)}
                />
              )}
            </div>
          );
          const topologyCard = topology && (
            <TopologyGraph topology={topology} open={wide} hotCheck={hotCheck} onHot={setHotNode} />
          );
          return wide ? (
            <>
              {topologyCard}
              <div className="grid grid-cols-[minmax(0,5fr)_minmax(0,4fr)] items-start gap-x-6">
                <div>
                  {planCard}
                  {finders}
                </div>
                <div>{checksCard}</div>
              </div>
            </>
          ) : (
            <>
              {planCard}
              {topologyCard}
              {checksCard}
              {finders}
            </>
          );
        })()}
    </Page>
  );
}
