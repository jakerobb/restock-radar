import { useMemo, useRef, useState } from 'react';
import type { Product } from '../api/types';
import { suggestionClasses, useCombobox } from '../hooks/useCombobox';
import { productRef } from '../lib/compare';
import { matchesQuery } from '../lib/filter';
import { lineFor, type PlanLine } from '../lib/plan';
import { PlanRegionNotice } from './PlanRegionNotice';
import { ProductSuggestion } from './ProductSuggestion';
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

/**
 * A quick search over the catalog; picking a result (click, or arrows and Enter) adds it to the plan. What was typed stays,
 * selected, so that typing starts another search and Enter adds another of the same.
 */
export function PlanSearch({
  products,
  inPlan,
  refs,
  onAdd,
}: {
  products: Product[];
  inPlan: (ref: string) => number;
  /** What the plan holds, "region/slug" each. */ refs: string[];
  onAdd: (line: PlanLine) => void;
}) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => searchProducts(products, query), [products, query]);
  const shown = matches.slice(0, MAX_RESULTS);

  const pick = (p: Product) => {
    const line = lineFor(p);
    if (!line) {
      return;
    }
    onAdd(line);
    if (document.activeElement === inputRef.current) {
      inputRef.current?.select();
    }
  };
  const combo = useCombobox({ items: shown, onPick: pick });

  return (
    <div className="flex h-full flex-col">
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
        }}
      />
      <p className="hint mt-2 min-h-5" role="status">
        {query.trim() && shown.length === 0 ? 'Nothing matches.' : 'Click a result, or use ↑ ↓ and Enter, to add it.'}
      </p>
      <ul
        {...combo.listProps}
        aria-label="Matching products"
        className="mt-1 min-h-40 flex-1 divide-y divide-line overflow-y-auto"
      >
        {shown.map((p, i) => {
          const count = inPlan(productRef(p));
          return (
            <li
              key={productRef(p)}
              {...combo.optionProps(i)}
              className={suggestionClasses(i === combo.current)}
              onMouseDown={(e) => e.preventDefault()} // leaves the focus in the box
              onClick={() => pick(p)}
            >
              <ProductSuggestion product={p} note={count > 0 ? `in plan (${count})` : undefined} />
            </li>
          );
        })}
      </ul>
      {matches.length > shown.length && (
        <p className="mt-2 text-xs text-muted">{matches.length - shown.length} more; type more to narrow it down.</p>
      )}
    </div>
  );
}
