import { useMemo, useState } from 'react';
import type { Product } from '../api/types';
import { convertPlan } from '../lib/convertPlan';
import { encodePlan, type PlanLine } from '../lib/plan';
import { regionName } from '../lib/region';
import type { PlanDevice } from '../lib/devices';
import type { IspPort } from '../lib/ispPort';
import type { Plugs } from '../lib/plugs';
import type { Powering } from '../lib/powering';
import type { Hosting } from '../lib/roles';
import { Dialog } from './Dialog';
import { Button } from './ui/Button';
import { Notice } from './ui/Notice';
import { Select } from './ui/Select';

const WHY = {
  untracked: "isn't tracked here",
  'not-sold': 'is not sold there',
  'no-variant': 'is sold there, but not in this variant',
} as const;

/** A bulleted list that scrolls past ten lines (text-sm lines are 1.25rem tall). */
const LIST = 'mt-1 max-h-[12.5rem] list-disc overflow-y-auto pl-5';

export interface ConvertPlanProps {
  /** The plan's name, which the converted plan keeps. */
  name: string;
  lines: PlanLine[];
  hosting: Hosting;
  powering: Powering;
  /** The devices described in the plan, which go with it unchanged: they belong to no store. */
  devices?: readonly PlanDevice[];
  /** How many days of footage the plan's NVRs are to keep, which it keeps. */
  keepDays?: number;
  /** The speed of the plan's internet connection in Mbps, which it keeps. */
  ispMbps?: number;
  /** The kind of port it comes in on, which it keeps too. */
  ispPort?: IspPort;
  /** What the plan's devices are said to plug into, which it keeps where both carry over. */
  plugs?: Plugs;
  /** Every tracked product, in every region. */
  products: Product[];
  regions: string[];
  /** The region to offer first. */
  suggested: string;
}

/** Whether there is anything to convert, and another region to convert it to. */
export const canConvert = ({ regions, lines }: Pick<ConvertPlanProps, 'regions' | 'lines'>): boolean =>
  regions.length > 1 && lines.length > 0;

/** A button that offers to convert the plan; nothing when it can't be. */
export function ConvertPlan({
  cta = false,
  ...plan
}: ConvertPlanProps & {
  /** Draws the button as the call to action, and says where to, as it is the fix for a warning. */
  cta?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!canConvert(plan)) {
    return null;
  }
  return (
    <>
      <Button variant={cta ? 'primary' : 'secondary'} className="py-1 text-sm" onClick={() => setOpen(true)}>
        {cta ? `Convert plan to ${regionName(plan.suggested)}` : 'Convert to another region'}
      </Button>
      {open && <ConvertPlanDialog {...plan} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Makes the plan again from another store's products, opened as a new plan (in a new tab) so the two can be compared. */
export function ConvertPlanDialog({
  name,
  lines,
  hosting,
  powering,
  devices = [],
  keepDays,
  ispMbps,
  ispPort,
  plugs,
  products,
  regions,
  suggested,
  onClose,
}: ConvertPlanProps & { onClose: () => void }) {
  const [target, setTarget] = useState(suggested);
  const conversion = useMemo(
    () => convertPlan(lines, powering, products, target, plugs),
    [lines, powering, products, target, plugs],
  );
  const slug =
    conversion.lines.length > 0
      ? encodePlan(
          conversion.lines,
          products,
          hosting,
          conversion.powering,
          name,
          devices,
          keepDays,
          ispMbps,
          ispPort,
          conversion.plugs,
        )
      : '';
  const counterparts = conversion.outcomes.filter((o) => o.result === 'counterpart');
  const left = conversion.outcomes.filter((o) => o.result === 'left');
  return (
    <Dialog title="Convert this plan" size="wide" onClose={onClose}>
      <label className="flex items-center gap-2 text-sm">
        <span className="text-muted">Region:</span>
        <Select value={target} onChange={(e) => setTarget(e.target.value)} className="py-1" data-autofocus>
          {regions.map((r) => (
            <option key={r} value={r}>
              {regionName(r)}
            </option>
          ))}
        </Select>
      </label>
      <p className="mt-3 text-sm">
        {conversion.lines.length === 0
          ? `Nothing in this plan is sold in ${regionName(target)}.`
          : `${conversion.lines.length} of ${lines.length} ${lines.length === 1 ? 'line carries' : 'lines carry'} over to ${regionName(target)}, at that store's prices and in its currency.`}
      </p>
      {counterparts.length > 0 && (
        <div className="hint mt-2">
          Sold there under another SKU:
          <ul className={LIST}>
            {counterparts.map((o) => (
              <li key={`${o.line.ref}:${o.line.sku}`}>
                <span className="font-semibold text-ink">{o.title}</span>
                <span className="ml-1.5 inline-block text-[0.9em] text-muted">
                  {o.line.sku} &rarr; {o.to?.sku}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {left.length > 0 && (
        <Notice tone="bad" className="mt-3 text-sm">
          Left out:
          <ul className={LIST}>
            {left.map((o) => (
              <li key={`${o.line.ref}:${o.line.sku}`}>
                {o.title} {o.why ? WHY[o.why] : ''}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {slug !== '' ? (
          <a
            href={`/plan/${slug}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:opacity-90"
          >
            Open the converted plan in a new tab
          </a>
        ) : null}
        <span className="hint">
          Your plan isn't changed. The new one opens as a shared plan, which you can keep from there.
        </span>
      </div>
    </Dialog>
  );
}
