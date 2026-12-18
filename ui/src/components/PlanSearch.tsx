import { useMemo, useRef, useState } from 'react';
import type { Product } from '../api/types';
import { suggestionClasses, useCombobox } from '../hooks/useCombobox';
import { productRef } from '../lib/compare';
import { matchesQuery, typeOf } from '../lib/filter';
import { formatPrice } from '../lib/format';
import { defaultVariant, lineFor, type PlanLine } from '../lib/plan';
import { Dialog } from './Dialog';
import { PlanRegionNotice } from './PlanRegionNotice';
import { Badge } from './ui/Badge';
import { TextInput } from './ui/TextInput';

/** The most results listed; a longer list is a cue to type more. */
const MAX_RESULTS = 30;

/** Products matching the words typed, those whose name has the whole phrase first, then those in stock. */
export function searchProducts(products: Product[], query: string): Product[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [];
  }
  const rank = (p: Product) =>
    (p.title.toLowerCase().includes(q) ? 0 : 2) + (p.variants.some((v) => v.status === 'Available') ? 0 : 1);
  return products
    .filter((p) => matchesQuery(p, q))
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
    .map((x) => x.p);
}

/** A quick search over the catalog; picking a result (click, or arrows and Enter) adds it to the plan. Esc closes it. */
export function PlanSearch({
  products,
  inPlan,
  refs,
  onAdd,
  onClose,
}: {
  products: Product[];
  inPlan: (ref: string) => number;
  /** What the plan holds, "region/slug" each. */ refs: string[];
  onAdd: (line: PlanLine) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [added, setAdded] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => searchProducts(products, query), [products, query]);
  const shown = matches.slice(0, MAX_RESULTS);

  const pick = (p: Product) => {
    const line = lineFor(p);
    if (!line) {
      return;
    }
    onAdd(line);
    setAdded(p.title);
  };
  const combo = useCombobox({ items: shown, onPick: pick });

  return (
    <Dialog title="Add a product" onClose={onClose}>
      <PlanRegionNotice refs={refs} onSwitched={() => inputRef.current?.focus()} />
      <TextInput
        ref={inputRef}
        data-autofocus
        className="w-full"
        {...combo.inputProps}
        aria-label="Search products to add"
        placeholder="Name, SKU, category…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          combo.setActive(0);
          setAdded(null);
        }}
      />
      <p className="mt-2 min-h-5 text-sm text-muted" role="status">
        {added
          ? `Added ${added}.`
          : query.trim() && shown.length === 0
            ? 'Nothing matches.'
            : 'Click a result, or use ↑ ↓ and Enter, to add it.'}
      </p>
      <ul
        {...combo.listProps}
        aria-label="Matching products"
        className="mt-1 max-h-80 divide-y divide-line overflow-y-auto"
      >
        {shown.map((p, i) => {
          const line = lineFor(p);
          const count = inPlan(productRef(p));
          const inStock = p.variants.some((v) => v.status === 'Available');
          return (
            <li
              key={productRef(p)}
              {...combo.optionProps(i)}
              className={suggestionClasses(i === combo.current)}
              onClick={() => pick(p)}
            >
              <span className="min-w-0">
                <span className="block truncate">{p.title}</span>
                <span className="block text-xs text-muted">
                  {typeOf(p)}
                  {count > 0 && ` · in plan (${count})`}
                </span>
              </span>
              <span className="flex shrink-0 items-baseline gap-2">
                {line?.addedCents != null && (
                  <span className="tabular-nums">
                    {formatPrice(line.addedCents, defaultVariant(p)?.currency ?? 'USD')}
                  </span>
                )}
                <Badge tone={inStock ? 'ok' : 'bad'}>{inStock ? 'In stock' : 'Not in stock'}</Badge>
              </span>
            </li>
          );
        })}
      </ul>
      {matches.length > shown.length && (
        <p className="mt-2 text-xs text-muted">{matches.length - shown.length} more; type more to narrow it down.</p>
      )}
    </Dialog>
  );
}
