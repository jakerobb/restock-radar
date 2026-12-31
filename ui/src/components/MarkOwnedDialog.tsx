import { useState } from 'react';
import { formatPrice } from '../lib/format';
import { lineKey, planTotals, type LineView } from '../lib/plan';
import { Dialog } from './Dialog';
import { OwnedSelect } from './OwnedSelect';
import { Button } from './ui/Button';

/** A checkbox for units that may all be owned, or only some of them. */
function OwnedBox({
  owned,
  of,
  onChange,
  autofocus,
}: {
  owned: number;
  of: number;
  onChange: (all: boolean) => void;
  autofocus?: boolean;
}) {
  const some = owned > 0 && owned < of;
  return (
    <input
      type="checkbox"
      ref={(el) => {
        if (el) {
          el.indeterminate = some;
        }
      }}
      checked={owned === of}
      onChange={() => onChange(owned < of)}
      data-autofocus={autofocus || undefined}
    />
  );
}

/** Says which of a plan's lines are already owned, all in one place. Nothing changes until it is saved. */
export function MarkOwnedDialog({
  views,
  onSave,
  onClose,
}: {
  views: LineView[];
  /** Takes how many are owned of each line that was changed, by its key. */
  onSave: (owned: Record<string, number>) => void;
  onClose: () => void;
}) {
  const [changed, setChanged] = useState<Record<string, number>>({});
  const rows = views.map((view) => {
    const { line, product, variant } = view;
    const key = lineKey(line);
    const owned = changed[key] ?? line.owned ?? 0;
    return { view, key, qty: line.qty, owned, title: product?.title ?? line.ref, detail: variant?.title || line.sku };
  });
  const units = rows.reduce((n, r) => n + r.qty, 0);
  const have = rows.reduce((n, r) => n + r.owned, 0);
  const toBuy = planTotals(
    rows
      .filter((r) => r.owned < r.qty)
      .map(({ view, qty, owned }) => ({
        ...view,
        totalCents: view.unitCents === null ? null : view.unitCents * (qty - owned),
      })),
  );
  const left = [
    ...toBuy.sums.map((s) => formatPrice(s.cents, s.currency)),
    ...(toBuy.unpriced > 0 ? [`${toBuy.unpriced} with no price`] : []),
  ].join(' + ');

  return (
    <Dialog title="Mark what you own" onClose={onClose}>
      <p className="text-sm">What you own still counts in the checks, but not in the total or the cart.</p>
      <div className="mt-3 rounded-lg border border-line text-sm">
        <label className="flex cursor-pointer items-center gap-3 border-b border-line px-3 py-2 font-medium">
          <OwnedBox
            owned={have}
            of={units}
            autofocus
            onChange={(all) => setChanged(Object.fromEntries(rows.map((r) => [r.key, all ? r.qty : 0])))}
          />
          Everything
        </label>
        <ul className="max-h-[min(24rem,45dvh)] divide-y divide-line overflow-y-auto">
          {rows.map((r) => {
            const set = (n: number) => setChanged((now) => ({ ...now, [r.key]: n }));
            return (
              <li key={r.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                {/* Wide enough for a name to read; on a narrow phone the count goes under it. */}
                <label className="flex min-w-0 flex-1 basis-32 cursor-pointer items-center gap-3">
                  <OwnedBox owned={r.owned} of={r.qty} onChange={(all) => set(all ? r.qty : 0)} />
                  <span className="min-w-0 break-words">
                    {r.title} {r.qty > 1 && <span className="whitespace-nowrap text-muted">× {r.qty} </span>}
                    <span className="text-xs text-muted">{r.detail}</span>
                  </span>
                </label>
                {r.qty > 1 && (
                  <OwnedSelect
                    name={`${r.title} ${r.detail}`}
                    qty={r.qty}
                    owned={r.owned}
                    onChange={set}
                    className="ml-auto shrink-0"
                  />
                )}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm" role="status">
          {left === '' ? 'Nothing left to buy' : `Left to buy: ${left}`}
        </span>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onSave(changed)}>Save</Button>
        </div>
      </div>
    </Dialog>
  );
}
