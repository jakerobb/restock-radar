import { useMemo, useState } from 'react';
import { suggestionClasses, useCombobox } from '../hooks/useCombobox';
import { usePlan } from '../hooks/usePlan';
import type { CatalogRow } from '../lib/catalog';
import { matchesQuery, nameHasPhrase } from '../lib/filter';
import { linesFor, rackNeeds } from '../lib/rackFinder';
import { describeNeeds, readRackFields, RackFields, type RackFieldValues } from './RackFinder';
import { ProductSuggestion } from './ProductSuggestion';
import { TextInput } from './ui/TextInput';

/** The most matches listed; a longer list is a cue to type more. */
const MAX_RESULTS = 8;

export interface Held {
  slug: string;
  qty: number;
}

/**
 * What a rack must hold, for the product finder: products picked from those that go in a rack, equipment not sold here
 * by its size, and rack units to leave free. Says what that adds up to as it is filled in. Choosing a match (click, or
 * arrows and Enter) adds one of it, or one more.
 */
export function HoldsFields({
  gear,
  items,
  onItems,
  fields,
  onFields,
}: {
  gear: CatalogRow[];
  items: Held[];
  onItems: (next: Held[]) => void;
  fields: RackFieldValues;
  onFields: (next: RackFieldValues) => void;
}) {
  const [query, setQuery] = useState('');
  // The list goes away when the box is left or on Esc, and comes back on the way back in.
  const [open, setOpen] = useState(false);
  const { lines: planLines } = usePlan();
  const bySlug = useMemo(() => new Map(gear.map((r) => [r.product.slug, r])), [gear]);
  // What goes in a rack among the plan's lines, by slug: the plan may be from another region, whose slugs are the same.
  const fromPlan = useMemo(() => {
    const out = new Map<string, number>();
    for (const l of planLines) {
      const slug = l.ref.slice(l.ref.indexOf('/') + 1);
      if (bySlug.has(slug)) {
        out.set(slug, (out.get(slug) ?? 0) + l.qty);
      }
    }
    return [...out].map(([slug, qty]) => ({ slug, qty }));
  }, [planLines, bySlug]);
  const read = readRackFields(fields);
  const needs = useMemo(
    () => rackNeeds(linesFor(items, gear), typeof read === 'string' ? undefined : read.other),
    [items, gear, read],
  );

  // What goes in a rack matching the words typed, those whose name has the whole phrase first, then by name.
  const shown = useMemo(() => {
    if (query.trim() === '') {
      return [];
    }
    const named = (r: CatalogRow) => Number(nameHasPhrase(r.product, query));
    return gear
      .filter((r) => matchesQuery(r.product, query))
      .sort((a, b) => named(b) - named(a) || a.product.title.localeCompare(b.product.title))
      .slice(0, MAX_RESULTS);
  }, [gear, query]);
  const expanded = open && query.trim() !== '';

  const pick = (row: CatalogRow) => {
    setQuery('');
    const have = items.find((i) => i.slug === row.product.slug);
    onItems(
      have
        ? items.map((i) => (i === have ? { ...i, qty: i.qty + 1 } : i))
        : [...items, { slug: row.product.slug, qty: 1 }],
    );
  };
  const combo = useCombobox({ items: shown, open: expanded, onOpen: () => setOpen(true), onPick: pick });
  const setQty = (slug: string, text: string) => {
    const n = Number(text);
    if (Number.isInteger(n) && n >= 1) {
      onItems(items.map((i) => (i.slug === slug ? { ...i, qty: n } : i)));
    }
  };

  return (
    <div className="basis-full space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted">Equipment to go in it</span>
            <TextInput
              type="search"
              {...combo.inputProps}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                combo.setActive(0);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  // The first Esc closes the list only.
                  if (expanded) {
                    e.preventDefault();
                    e.stopPropagation();
                    setOpen(false);
                  }
                  return;
                }
                combo.inputProps.onKeyDown(e);
                // Enter picks a product (or, with none listed, does nothing) rather than adding the requirement.
                if (e.key === 'Enter') {
                  e.preventDefault();
                }
              }}
              placeholder="Search by name, SKU or slug"
            />
          </label>
          {expanded && (
            <div className="absolute inset-x-0 z-20 mt-1 max-h-96 overflow-y-auto rounded-lg border border-line bg-surface shadow-lg">
              {shown.length > 0 ? (
                <ul {...combo.listProps} aria-label="Matching products" className="divide-y divide-line">
                  {shown.map((r, i) => {
                    const count = items.find((x) => x.slug === r.product.slug)?.qty;
                    return (
                      <li
                        key={r.product.slug}
                        {...combo.optionProps(i)}
                        className={suggestionClasses(i === combo.current)}
                        // The box keeps the focus, so the list stays up for the next one.
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pick(r)}
                      >
                        <ProductSuggestion product={r.product} note={count ? `${count} added` : undefined} />
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p role="status" className="hint px-3 py-2">
                  No product that goes in a rack matches.
                </p>
              )}
            </div>
          )}
        </div>
        {fromPlan.length > 0 && (
          <button
            type="button"
            className="cursor-pointer pb-2 text-sm text-muted underline underline-offset-2 hover:text-ink"
            onClick={() => onItems(fromPlan)}
          >
            Use what's in my plan
          </button>
        )}
      </div>
      {items.length > 0 && (
        <ul className="space-y-1 text-sm" aria-label="Equipment to go in the rack">
          {items.map((i) => (
            <li key={i.slug} className="flex items-center gap-2">
              <TextInput
                inputMode="numeric"
                className="w-16 py-1"
                aria-label={`How many ${bySlug.get(i.slug)?.product.title ?? i.slug}`}
                value={String(i.qty)}
                onChange={(e) => setQty(i.slug, e.target.value)}
              />
              <span className="text-muted">×</span>
              <span>{bySlug.get(i.slug)?.product.title ?? i.slug}</span>
              <button
                type="button"
                aria-label={`Remove ${bySlug.get(i.slug)?.product.title ?? i.slug}`}
                onClick={() => onItems(items.filter((x) => x !== i))}
                className="cursor-pointer rounded-full px-2 text-muted hover:bg-line hover:text-ink"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <RackFields values={fields} onChange={onFields} />
      </div>
      {(needs.units > 0 || needs.unsized.length > 0) && (
        <p className="text-sm">{describeNeeds(needs, typeof read === 'string' ? 0 : read.free)}</p>
      )}
    </div>
  );
}
