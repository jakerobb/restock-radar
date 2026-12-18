import { useId, useMemo, useState } from 'react';
import { usePlan } from '../hooks/usePlan';
import type { CatalogRow } from '../lib/catalog';
import { matchesQuery, nameHasPhrase } from '../lib/filter';
import { linesFor, rackNeeds } from '../lib/rackFinder';
import { describeNeeds, readRackFields, RackFields, type RackFieldValues } from './RackFinder';
import { Button } from './ui/Button';
import { TextInput } from './ui/TextInput';

export interface Held {
  slug: string;
  qty: number;
}

/**
 * What a rack must hold, for the product finder: products picked from those that go in a rack, equipment not sold here
 * by its size, and rack units to leave free. Says what that adds up to as it is filled in.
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
  const listId = useId();
  const [query, setQuery] = useState('');
  const [miss, setMiss] = useState<false | 'many' | 'none'>(false);
  const { lines: planLines } = usePlan();
  const bySlug = useMemo(() => new Map(gear.map((r) => [r.product.slug, r])), [gear]);
  const byTitle = useMemo(() => new Map(gear.map((r) => [r.product.title.toLowerCase(), r])), [gear]);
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

  const pick = () => {
    // The exact name, or the one product the words match (or, of those, the one whose name has them as typed).
    const matches = query.trim() === '' ? [] : gear.filter((r) => matchesQuery(r.product, query));
    const named = matches.filter((r) => nameHasPhrase(r.product, query));
    const row =
      byTitle.get(query.trim().toLowerCase()) ??
      (matches.length === 1 ? matches[0] : named.length === 1 ? named[0] : undefined);
    if (!row) {
      return setMiss(query.trim() !== '' ? (matches.length > 1 ? 'many' : 'none') : false);
    }
    setMiss(false);
    setQuery('');
    const have = items.find((i) => i.slug === row.product.slug);
    onItems(
      have
        ? items.map((i) => (i === have ? { ...i, qty: i.qty + 1 } : i))
        : [...items, { slug: row.product.slug, qty: 1 }],
    );
  };
  const setQty = (slug: string, text: string) => {
    const n = Number(text);
    if (Number.isInteger(n) && n >= 1) {
      onItems(items.map((i) => (i.slug === slug ? { ...i, qty: n } : i)));
    }
  };

  return (
    <div className="basis-full space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm sm:max-w-sm">
          <span className="text-muted">Equipment to go in it</span>
          <TextInput
            list={listId}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setMiss(false);
            }}
            onKeyDown={(e) => {
              // Enter picks the product rather than adding the requirement.
              if (e.key === 'Enter') {
                e.preventDefault();
                pick();
              }
            }}
            placeholder="Search for a product"
          />
          <datalist id={listId}>
            {gear.map((r) => (
              <option key={r.product.slug} value={r.product.title} />
            ))}
          </datalist>
        </label>
        <Button type="button" variant="secondary" onClick={pick}>
          Pick
        </Button>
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
      {miss && (
        <p className="text-sm text-bad">
          {miss === 'many'
            ? 'More than one product matches: pick one from the list.'
            : 'No product that goes in a rack matches. Pick one from the list.'}
        </p>
      )}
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
