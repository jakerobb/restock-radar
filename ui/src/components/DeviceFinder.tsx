import { useMemo, useState } from 'react';
import type { Derived, Product } from '../api/types';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { buildCatalog, type CatalogRow } from '../lib/catalog';
import { productRef } from '../lib/compare';
import {
  acceptsAp,
  acceptsCamera,
  areaLeft,
  CAMERA_FORM_CATEGORY,
  CAMERA_FORM_LABEL,
  coverageMetric,
  findDevices,
  MAX_FLOORS,
  NO_AP_FILTERS,
  NO_CAMERA_FILTERS,
  OVERLAP_FACTOR,
  sizeLeft,
  type ApFilters,
  type Area,
  type AreaLeft,
  type CameraFilters,
  type CameraForm,
  type ListedDevice,
} from '../lib/deviceFinder';
import { AREA_UNIT } from '../lib/devices';
import { cameraClass, CLASS_LABEL } from '../lib/nvrChecks';
import { lineFor, MAX_QTY, type PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import type { Internet } from '../lib/ispPort';
import type { Powering } from '../lib/powering';
import { formatSpeed } from '../lib/requirements';
import type { Hosting } from '../lib/roles';
import { FinderFact, FinderOption, MoreOptions, OptionList } from './Finder';
import { PlanRegionNotice } from './PlanRegionNotice';
import { Select } from './ui/Select';

export type DeviceKind = 'ap' | 'camera';

const NOUN: Record<DeviceKind, { one: string; many: string; a: string }> = {
  ap: { one: 'access point', many: 'access points', a: 'an access point' },
  camera: { one: 'camera', many: 'cameras', a: 'a camera' },
};

const metric = (d: Derived | null, n: string): number | null => {
  const v = d?.metrics.find((m) => m.name === n)?.value;
  return typeof v === 'number' && v > 0 ? v : null;
};

/** "PoE+", "AC", "USB": how it is powered, the lowest PoE class when PoE is one way. */
function powerOf(d: Derived | null): string | null {
  const sources = d?.power ?? [];
  const poe = sources.find((p) => p.kind === 'poe');
  if (poe) {
    return poe.poe_class || 'PoE';
  }
  const first = sources.find((p) => p.kind !== 'other');
  return first ? first.kind.toUpperCase().replace('_', ' ') : null;
}

function apFacts(row: CatalogRow): string {
  const d = row.derived;
  const gen = metric(d, 'wifi_generation');
  const bands = [...new Set((d?.radios ?? []).filter((r) => r.tech === 'wifi').map((r) => r.band.replace(' GHz', '')))];
  const areaMetric = coverageMetric(row.product.region);
  const covers = metric(d, areaMetric);
  const fastest = Math.max(0, ...(d?.ports ?? []).filter((p) => p.role === 'data').map((p) => p.max_speed_mbps));
  return [
    gen !== null && `Wi-Fi ${gen}`,
    bands.length > 0 && `${bands.join('/')} GHz`,
    covers !== null && `${covers.toLocaleString()} ${AREA_UNIT[areaMetric]}`,
    fastest > 0 && `${formatSpeed(fastest)} uplink`,
    powerOf(d),
  ]
    .filter(Boolean)
    .join(' · ');
}

function cameraFacts(row: CatalogRow): string {
  const d = row.derived;
  const mp = metric(d, 'camera_megapixels');
  const sensors = metric(d, 'camera_sensors');
  const form = (Object.keys(CAMERA_FORM_CATEGORY) as Exclude<CameraForm, 'any'>[]).find(
    (f) => CAMERA_FORM_CATEGORY[f] === row.product.category,
  );
  return [
    mp !== null &&
      `${CLASS_LABEL[cameraClass(mp)]} (${mp} MP${sensors !== null && sensors > 1 ? `, ${sensors} sensors` : ''})`,
    form && CAMERA_FORM_LABEL[form],
    powerOf(d),
  ]
    .filter(Boolean)
    .join(' · ');
}

function DeviceRow({
  o,
  kind,
  label,
  onAdd,
}: {
  o: ListedDevice;
  kind: DeviceKind;
  label?: string;
  onAdd: (line: PlanLine) => void;
}) {
  return (
    <FinderOption
      label={label}
      parts={[{ product: o.row.product, qty: o.qty }]}
      cents={o.cents}
      currency={o.currency}
      inStock={o.inStock}
      onAdd={() => {
        const line = lineFor(o.row.product, o.qty);
        if (line) {
          onAdd(line);
        }
      }}
    >
      <FinderFact>{kind === 'ap' ? apFacts(o.row) : cameraFacts(o.row)}</FinderFact>
      {o.coverageUnknown && (
        <FinderFact>
          The store doesn’t say what one covers, so {o.qty === 1 ? 'one may' : `${o.qty} may`} not be enough.
        </FinderFact>
      )}
      <FinderFact className={o.problems.length === 0 ? 'text-ok' : 'text-warn'}>
        {o.problems.length === 0
          ? 'The plan takes it as it is.'
          : `The plan would then fall short on: ${o.problems.map((c) => c.label).join(', ')}.`}
      </FinderFact>
    </FinderOption>
  );
}

/** A whole number from 1 to `max` (MAX_QTY for devices); the box can be cleared and retyped in, and shows the real number once left. */
function CountInput({
  value,
  label,
  max = MAX_QTY,
  autoFocus,
  onChange,
}: {
  value: number;
  label: string;
  max?: number;
  /** Whether a dialog it is in puts the focus here. */ autoFocus?: true;
  onChange: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      min={1}
      max={max}
      className="w-16 rounded-lg border border-line bg-surface px-2 py-1 text-right text-ink"
      aria-label={label}
      data-autofocus={autoFocus}
      value={draft ?? value}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && Number.isInteger(n) && n >= 1 && n <= max) {
          onChange(n);
        }
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

/** The area to cover, as typed; anything but a positive number is none. */
function areaOf(text: string, metricName: Area['metric']): Area | undefined {
  const size = Number(text);
  return Number.isFinite(size) && size > 0 ? { size, metric: metricName } : undefined;
}

const lineNames = (ls: DerivedLine[]): string =>
  ls
    .map(
      (l) =>
        `${l.view.line.qty > 1 ? `${l.view.line.qty} × ` : ''}${l.label ?? l.view.product?.title ?? l.view.line.ref}`,
    )
    .join(', ');

/** What the plan already has toward the area, and what that leaves. */
function PlanCoverage({ area }: { area: AreaLeft }) {
  const left = sizeLeft(area);
  return (
    <>
      {area.counted.length > 0 && (
        <p className="mt-3 text-sm">
          Counted from the plan: {lineNames(area.counted)}.{' '}
          {left === 0
            ? 'That covers the area already.'
            : `That leaves about ${Math.ceil(left).toLocaleString()} ${AREA_UNIT[area.metric]} to cover.`}
        </p>
      )}
      {area.unknown.length > 0 && (
        <p className="mt-3 text-sm">
          Not counted from the plan, as what one covers isn’t known: {lineNames(area.unknown)}.
        </p>
      )}
    </>
  );
}

const check = 'inline-flex cursor-pointer items-center gap-1.5';

/**
 * Access points or cameras to add to the plan: so many of each that passes the filters is tried in the plan, and each says whether the plan
 * takes it as it is or what it would then fall short on. Offered whatever the plan holds, since wanting one is no shortfall.
 */
export function DeviceFinder({
  kind,
  plan,
  products,
  derived,
  hosting,
  powering,
  keepDays,
  internet,
  onAdd,
}: {
  kind: DeviceKind;
  plan: DerivedLine[];
  products: Product[];
  derived: Derived[];
  hosting: Hosting;
  powering: Powering;
  /** How many days of footage the plan's NVRs are to keep, if it says. */
  keepDays?: number;
  /** The plan's internet connection, which takes a port of its gateway. */
  internet?: Internet;
  onAdd: (line: PlanLine) => void;
}) {
  const [qty, setQty] = useState(1);
  const [areaText, setAreaText] = useState('');
  const [floors, setFloors] = useState(1);
  const [inStock, setInStock] = useState(false);
  const [ap, setAp] = useState<ApFilters>(NO_AP_FILTERS);
  const [cam, setCam] = useState<CameraFilters>(NO_CAMERA_FILTERS);
  const areaMetric = coverageMetric(products[0]?.region ?? 'us');
  const area = useMemo(() => {
    const whole = kind === 'ap' ? areaOf(areaText, areaMetric) : undefined;
    return whole && areaLeft(plan, whole, floors, ap.place);
  }, [kind, plan, areaText, areaMetric, floors, ap.place]);
  const found = useMemo(() => {
    const byRef = new Map(products.map((p) => [productRef(p), p]));
    const accept = kind === 'ap' ? (r: CatalogRow) => acceptsAp(r, ap) : (r: CatalogRow) => acceptsCamera(r, cam);
    return findDevices(plan, buildCatalog(products, derived), byRef, {
      qty,
      area,
      inStock,
      accept,
      hosting,
      powering,
      keepDays,
      internet,
    });
  }, [kind, plan, products, derived, qty, area, inStock, ap, cam, hosting, powering, keepDays, internet]);
  // What is typed in first. Not on a touch screen, where the keyboard would come up over the suggestions.
  const autoFocus = useMediaQuery('(pointer: coarse)') ? undefined : true;
  const noun = NOUN[kind];
  const filtering =
    inStock ||
    (kind === 'ap' ? ap.place !== 'any' || ap.minWifi > 0 || ap.sixGhz : cam.form !== 'any' || cam.minClass !== 'any');
  const extra = found.all.length - found.options.length;
  const heading = `${kind === 'ap' ? 'Access points' : 'Cameras'} to add`;

  return (
    <section aria-label={heading}>
      <PlanRegionNotice refs={plan.map((l) => l.view.line.ref)} />
      <p className="hint">
        Each is tried in the plan, as many as you ask for, and says whether the plan takes{' '}
        {qty === 1 && !area ? 'it' : 'them'} as it is or what it would then fall short on
        {kind === 'ap'
          ? ' (PoE power or ports, a switch port, the Network controller’s capacity)'
          : ' (PoE power or ports, room on an NVR)'}
        .{' '}
        {kind === 'ap'
          ? 'Give an area to see how many of each it takes to cover it, with what the plan has.'
          : 'Coverage and placement aren’t worked out.'}
      </p>
      <fieldset className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <legend className="sr-only">Narrow the suggestions</legend>
        <label className="inline-flex items-center gap-1.5">
          <span className="text-muted">{area ? 'At least:' : 'How many:'}</span>
          <CountInput
            value={qty}
            label={`How many ${noun.many}`}
            autoFocus={kind === 'camera' ? autoFocus : undefined}
            onChange={setQty}
          />
        </label>
        {kind === 'ap' && (
          <label className="inline-flex items-center gap-1.5">
            <span className="text-muted">Area to cover:</span>
            <input
              type="number"
              min={1}
              step="any"
              placeholder="Any"
              data-autofocus={autoFocus}
              className="w-24 rounded-lg border border-line bg-surface px-2 py-1 text-right text-ink"
              aria-label={`Area to cover, in ${AREA_UNIT[areaMetric]}`}
              value={areaText}
              onChange={(e) => setAreaText(e.target.value)}
            />
            <span className="text-muted">{AREA_UNIT[areaMetric]}</span>
          </label>
        )}
        {area && (
          <label className="inline-flex items-center gap-1.5">
            <span className="text-muted">Floors:</span>
            <CountInput value={floors} label="Floors the area is spread over" max={MAX_FLOORS} onChange={setFloors} />
          </label>
        )}
        <label className={check}>
          <input type="checkbox" checked={inStock} onChange={(e) => setInStock(e.target.checked)} />
          In stock only
        </label>
        {kind === 'ap' ? (
          <>
            <label className="inline-flex items-center gap-1.5">
              <span className="text-muted">Where:</span>
              <Select
                className="py-1 text-sm"
                aria-label="Where it goes"
                value={ap.place}
                onChange={(e) => setAp({ ...ap, place: e.target.value as ApFilters['place'] })}
              >
                <option value="any">Anywhere</option>
                <option value="indoor">Indoors</option>
                <option value="wall">In-wall</option>
                <option value="outdoor">Outdoors</option>
              </Select>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="text-muted">Wi-Fi:</span>
              <Select
                className="py-1 text-sm"
                aria-label="Wi-Fi generation"
                value={ap.minWifi}
                onChange={(e) => setAp({ ...ap, minWifi: Number(e.target.value) })}
              >
                <option value={0}>Any</option>
                <option value={6}>Wi-Fi 6 or newer</option>
                <option value={7}>Wi-Fi 7</option>
              </Select>
            </label>
            <label className={check}>
              <input type="checkbox" checked={ap.sixGhz} onChange={(e) => setAp({ ...ap, sixGhz: e.target.checked })} />
              6 GHz radio
            </label>
          </>
        ) : (
          <>
            <label className="inline-flex items-center gap-1.5">
              <span className="text-muted">Kind:</span>
              <Select
                className="py-1 text-sm"
                aria-label="Kind of camera"
                value={cam.form}
                onChange={(e) => setCam({ ...cam, form: e.target.value as CameraForm })}
              >
                <option value="any">Any</option>
                {(Object.keys(CAMERA_FORM_LABEL) as Exclude<CameraForm, 'any'>[]).map((f) => (
                  <option key={f} value={f}>
                    {CAMERA_FORM_LABEL[f]}
                  </option>
                ))}
              </Select>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="text-muted">Resolution:</span>
              <Select
                className="py-1 text-sm"
                aria-label="Resolution"
                value={cam.minClass}
                onChange={(e) => setCam({ ...cam, minClass: e.target.value as CameraFilters['minClass'] })}
              >
                <option value="any">Any</option>
                <option value="2k">2K or more</option>
                <option value="4k">4K</option>
              </Select>
            </label>
          </>
        )}
        {filtering && (
          <button
            type="button"
            className="cursor-pointer text-muted underline underline-offset-2 hover:text-ink"
            onClick={() => {
              setInStock(false);
              setAp(NO_AP_FILTERS);
              setCam(NO_CAMERA_FILTERS);
            }}
          >
            Clear filters
          </button>
        )}
      </fieldset>
      {area && <PlanCoverage area={area} />}
      {area && (
        <p className="hint mt-3">
          How many it takes is a rough guide, from the coverage the store gives for one, less{' '}
          {Math.round((1 - OVERLAP_FACTOR) * 100)}% for overlap when a floor takes more than one. Walls and placement
          aren’t counted.
          {floors > 1 && ' The area is split evenly between the floors, each with access points of its own.'}
          {ap.place === 'any' && ' Outdoor access points are included: for inside a building, choose “Indoors”.'}
        </p>
      )}
      {found.options.length === 0 ? (
        <p className="mt-3 text-sm">
          {found.all.length > 0
            ? `The store doesn’t say what any ${noun.one}${filtering ? ' that fits the filters' : ''} covers.`
            : `No ${noun.one} we track${filtering ? ' fits the filters' : ''}${area ? `${filtering ? ' and' : ''} covers that with ${MAX_QTY} or fewer` : ''}.`}
        </p>
      ) : (
        <OptionList>
          {found.options.map((o) => (
            <DeviceRow key={o.label} o={o} kind={kind} label={o.label} onAdd={onAdd} />
          ))}
        </OptionList>
      )}
      {extra > 0 && (
        <MoreOptions
          summary={
            <>
              {found.all.length} {noun.many} in all
            </>
          }
        >
          {found.all.map((o) => (
            <DeviceRow key={`${o.row.product.region}/${o.row.product.slug}`} o={o} kind={kind} onAdd={onAdd} />
          ))}
        </MoreOptions>
      )}
    </section>
  );
}
