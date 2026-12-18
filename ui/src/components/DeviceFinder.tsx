import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import type { Derived, Product } from '../api/types';
import { buildCatalog, type CatalogRow } from '../lib/catalog';
import { productRef } from '../lib/compare';
import {
  acceptsAp,
  acceptsCamera,
  CAMERA_FORM_CATEGORY,
  CAMERA_FORM_LABEL,
  findDevices,
  NO_AP_FILTERS,
  NO_CAMERA_FILTERS,
  type ApFilters,
  type CameraFilters,
  type CameraForm,
  type ListedDevice,
} from '../lib/deviceFinder';
import { formatPrice } from '../lib/format';
import { cameraClass, CLASS_LABEL } from '../lib/nvrChecks';
import { lineFor, MAX_QTY, type PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import type { Powering } from '../lib/powering';
import { formatSpeed } from '../lib/requirements';
import type { Hosting } from '../lib/roles';
import { PlanRegionNotice } from './PlanRegionNotice';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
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
  const sqft = metric(d, 'coverage_sqft');
  const fastest = Math.max(0, ...(d?.ports ?? []).filter((p) => p.role === 'data').map((p) => p.max_speed_mbps));
  return [
    gen !== null && `Wi-Fi ${gen}`,
    bands.length > 0 && `${bands.join('/')} GHz`,
    sqft !== null && `${sqft.toLocaleString()} ft²`,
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
  onAdd: (lines: PlanLine[]) => void;
}) {
  const title = o.row.product.title;
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-56 text-sm">
        {label && <div className="text-xs font-medium tracking-wide text-muted uppercase">{label}</div>}
        <div className="mt-0.5">
          {o.qty > 1 && `${o.qty} × `}
          <Link
            to="/p/$region/$slug"
            params={{ region: o.row.product.region, slug: o.row.product.slug }}
            className="text-accent underline-offset-2 hover:underline"
          >
            {title}
          </Link>
          <span className="ml-2 font-medium tabular-nums">
            {o.cents === null ? 'n/a' : formatPrice(o.cents, o.currency)}
          </span>
          <Badge tone={o.inStock ? 'ok' : 'bad'} className="ml-2">
            {o.inStock ? 'In stock' : 'Not in stock'}
          </Badge>
        </div>
        <div className="mt-0.5 text-muted">{kind === 'ap' ? apFacts(o.row) : cameraFacts(o.row)}</div>
        <div className={`mt-0.5 ${o.problems.length === 0 ? 'text-ok' : 'text-warn'}`}>
          {o.problems.length === 0
            ? 'The plan takes it as it is.'
            : `The plan would then fall short on: ${o.problems.map((c) => c.label).join(', ')}.`}
        </div>
      </div>
      <Button
        variant="secondary"
        className="shrink-0 py-1 text-sm"
        aria-label={`Add ${o.qty > 1 ? `${o.qty} × ` : ''}${title} to the plan`}
        onClick={() => {
          const line = lineFor(o.row.product, o.qty);
          if (line) {
            onAdd([line]);
          }
        }}
      >
        Add to plan
      </Button>
    </li>
  );
}

/** A whole number of devices from 1 to MAX_QTY; the box can be cleared and retyped in, and shows the real number once left. */
function CountInput({ value, label, onChange }: { value: number; label: string; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      min={1}
      max={MAX_QTY}
      className="w-16 rounded-lg border border-line bg-surface px-2 py-1 text-right text-ink"
      aria-label={label}
      value={draft ?? value}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && Number.isInteger(n) && n >= 1 && n <= MAX_QTY) {
          onChange(n);
        }
      }}
      onBlur={() => setDraft(null)}
    />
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
  onAdd,
  onClose,
}: {
  kind: DeviceKind;
  plan: DerivedLine[];
  products: Product[];
  derived: Derived[];
  hosting: Hosting;
  powering: Powering;
  onAdd: (lines: PlanLine[]) => void;
  onClose: () => void;
}) {
  const [qty, setQty] = useState(1);
  const [inStock, setInStock] = useState(false);
  const [ap, setAp] = useState<ApFilters>(NO_AP_FILTERS);
  const [cam, setCam] = useState<CameraFilters>(NO_CAMERA_FILTERS);
  const found = useMemo(() => {
    const byRef = new Map(products.map((p) => [productRef(p), p]));
    const accept = kind === 'ap' ? (r: CatalogRow) => acceptsAp(r, ap) : (r: CatalogRow) => acceptsCamera(r, cam);
    return findDevices(plan, buildCatalog(products, derived), byRef, { qty, inStock, accept, hosting, powering });
  }, [kind, plan, products, derived, qty, inStock, ap, cam, hosting, powering]);
  const noun = NOUN[kind];
  const filtering =
    inStock ||
    (kind === 'ap' ? ap.place !== 'any' || ap.minWifi > 0 || ap.sixGhz : cam.form !== 'any' || cam.minClass !== 'any');
  const extra = found.all.length - found.options.length;
  const heading = `${kind === 'ap' ? 'Access points' : 'Cameras'} to add`;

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
        Each is tried in the plan, as many as you ask for, and says whether the plan takes {qty === 1 ? 'it' : 'them'}{' '}
        as it is or what it would then fall short on
        {kind === 'ap'
          ? ' (PoE power or ports, a switch port, the Network controller’s capacity)'
          : ' (PoE power or ports, room on an NVR)'}
        . Coverage and placement aren’t worked out.
      </p>
      <fieldset className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <legend className="sr-only">Narrow the suggestions</legend>
        <label className="inline-flex items-center gap-1.5">
          <span className="text-muted">How many:</span>
          <CountInput value={qty} label={`How many ${noun.many}`} onChange={setQty} />
        </label>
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
      {found.options.length === 0 ? (
        <p className="mt-3 text-sm">
          No {noun.one} we track{filtering ? ' fits the filters' : ''}.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {found.options.map((o) => (
            <DeviceRow key={o.label} o={o} kind={kind} label={o.label} onAdd={onAdd} />
          ))}
        </ul>
      )}
      {extra > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-muted">
            {found.all.length} {noun.many} in all
          </summary>
          <ul className="mt-1 divide-y divide-line">
            {found.all.map((o) => (
              <DeviceRow key={`${o.row.product.region}/${o.row.product.slug}`} o={o} kind={kind} onAdd={onAdd} />
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
