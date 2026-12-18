import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { Fragment, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useDerived, useProducts, useSpecsOf } from '../api/queries';
import type { Product } from '../api/types';
import { buildCatalog, stockInfo, type CatalogRow } from '../lib/catalog';
import { useComparison } from '../hooks/useComparison';
import { useRegion } from '../hooks/useRegion';
import { buildComparison, cleanRefs, MAX_COMPARE, productRef } from '../lib/compare';
import { cn } from '../lib/cn';
import { counterpart } from '../lib/convertPlan';
import { decodeComparison, encodeComparison } from '../lib/compareShare';
import { matchesQuery, nameHasPhrase, typeOf } from '../lib/filter';
import { regionName } from '../lib/region';
import { buildSpecSections, withSpecs } from '../lib/specCompare';
import { AddToPlan } from './AddToPlan';
import { PageTitle } from './PageTitle';
import { Flag } from './RegionPicker';
import { ShareLink } from './ShareLink';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Notice } from './ui/Notice';
import { TextInput } from './ui/TextInput';

/**
 * A comparison named in the URL as products, as links were once shared; it is shown like one shared by its slug.
 * The visitor's own comparison is kept in the browser, not the URL.
 */
export interface CompareSearch {
  /** Products as "region/slug". */
  p?: string[];
}

export function validateCompareSearch(raw: Record<string, unknown>): CompareSearch {
  const list = Array.isArray(raw.p) ? raw.p : raw.p === undefined ? [] : [raw.p];
  const refs = cleanRefs(list.filter((x): x is string => typeof x === 'string'));
  return { p: refs.length > 0 ? refs : undefined };
}

/** A search box that offers products to add, the first product's type first, then those named as typed. Pick one by click, or arrows and Enter. */
function AddProduct({
  catalog,
  chosen,
  count,
  onAdd,
}: {
  catalog: CatalogRow[];
  chosen: CatalogRow[];
  /** How many slots the comparison has, shown or not. */ count: number;
  onAdd: (ref: string) => void;
}) {
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const suggestions = useMemo(() => {
    if (text.trim() === '') {
      return [];
    }
    const taken = new Set(chosen.map((r) => productRef(r.product)));
    const type = chosen[0] ? typeOf(chosen[0].product) : '';
    return catalog
      .filter((r) => !taken.has(productRef(r.product)) && matchesQuery(r.product, text))
      .sort(
        (a, b) =>
          Number(typeOf(b.product) === type) - Number(typeOf(a.product) === type) ||
          Number(nameHasPhrase(b.product, text)) - Number(nameHasPhrase(a.product, text)) ||
          a.product.title.localeCompare(b.product.title),
      )
      .slice(0, 8);
  }, [catalog, chosen, text]);
  const full = count >= MAX_COMPARE;
  const listed = suggestions.length > 0;
  const current = Math.min(active, suggestions.length - 1);
  const optionId = (i: number) => `compare-add-option-${i}`;

  const add = (row: CatalogRow) => {
    onAdd(productRef(row.product));
    setText('');
    // Ready for the next one.
    input.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!listed) {
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((current + (e.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      add(suggestions[current]!);
    }
  };

  return (
    <div className="mt-4 min-w-0 grow-[100] basis-48 sm:max-w-sm">
      <TextInput
        ref={input}
        type="search"
        className="w-full"
        role="combobox"
        aria-expanded={listed}
        aria-controls={listed ? 'compare-add-results' : undefined}
        aria-activedescendant={listed ? optionId(current) : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        placeholder={full ? `Up to ${MAX_COMPARE} products` : 'Add a product by name'}
        aria-label="Add a product"
        disabled={full}
      />
      {listed && (
        <ul
          id="compare-add-results"
          role="listbox"
          className="mt-1 max-w-sm divide-y divide-line rounded-lg border border-line bg-surface text-sm"
          aria-label="Suggestions"
        >
          {suggestions.map((r, i) => (
            <li
              key={productRef(r.product)}
              id={optionId(i)}
              role="option"
              aria-selected={i === current}
              className={cn(
                'flex cursor-pointer items-baseline justify-between gap-3 px-3 py-1.5',
                i === current && 'bg-accent/10',
              )}
              // The box keeps the focus, so a phone's keyboard stays up for the next one.
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => i !== current && setActive(i)}
              onClick={() => add(r)}
            >
              <span>{r.product.title}</span>
              <span className="text-xs text-muted">{typeOf(r.product)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What a slot of the comparison shows: the product it names in the picked region, or why there is none. */
interface Slot {
  /** What the URL holds, which is where the slot comes from whichever region is picked. */
  ref: string;
  /** The product the slot names, when it is tracked. */
  source?: CatalogRow;
  /** The picked region's version of it. */
  shown?: CatalogRow;
}

/** The header of a slot with no product in the picked region: says so, and where it is sold. */
function UnavailableHeader({
  slot,
  region,
  regions,
  products,
  onRemove,
}: {
  slot: Slot;
  region: string;
  regions: string[];
  products: Product[];
  /** Absent on a shared comparison, which isn't edited. */ onRemove?: () => void;
}) {
  const source = slot.source!.product;
  const elsewhere = regions.flatMap((r) => {
    const p = r === source.region ? source : counterpart(source, r, products);
    return p ? [p] : [];
  });
  return (
    <th scope="col" className="min-w-44 px-3 py-3 text-left font-normal">
      <div className="font-semibold">{source.title}</div>
      <p className="mt-1 text-muted">Not available in {regionName(region)}.</p>
      {elsewhere.length > 0 && (
        <ul className="mt-1">
          {elsewhere.map((p) => (
            <li key={p.region}>
              <Link
                to="/p/$region/$slug"
                params={{ region: p.region, slug: p.slug }}
                className="inline-flex items-center gap-1.5 text-accent underline-offset-2 hover:underline"
              >
                <Flag region={p.region} />
                {regionName(p.region)}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${source.title}`}
          onClick={onRemove}
          className="mt-1 cursor-pointer text-xs text-muted underline underline-offset-2 hover:text-ink"
        >
          Remove
        </button>
      )}
    </th>
  );
}

/** Removes every product from the comparison, after asking, as clearing a plan does. */
function ClearComparison({ onClear }: { onClear: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <button
        type="button"
        className="mt-3 cursor-pointer text-sm text-muted underline underline-offset-2 hover:text-ink"
        onClick={() => setConfirming(true)}
      >
        Clear the comparison
      </button>
    );
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
      <span>Remove every product?</span>
      <Button variant="secondary" className="py-1 text-sm" onClick={onClear}>
        Yes, clear the comparison
      </Button>
      <button
        type="button"
        className="cursor-pointer underline underline-offset-2"
        onClick={() => setConfirming(false)}
      >
        Keep it
      </button>
    </div>
  );
}

export default function ComparePage() {
  const search = useSearch({ strict: false }) as CompareSearch;
  const { slug } = useParams({ strict: false }) as { slug?: string };
  const navigate = useNavigate();
  const { data: productData, isPending, isError } = useProducts();
  const { data: derived, isError: derivedError } = useDerived();
  const { region } = useRegion();
  const mine = useComparison();

  const shared = slug !== undefined || search.p !== undefined;
  // Numbers in a link mean something only next to the catalog, so a shared comparison waits for it.
  const decoded = useMemo(
    () => (slug === undefined || !productData ? undefined : decodeComparison(slug, productData.products)),
    [slug, productData],
  );
  const refs = useMemo(
    () => (slug !== undefined ? (decoded?.refs ?? []) : (search.p ?? mine.refs)),
    [slug, decoded, search.p, mine.refs],
  );
  const catalog = useMemo(
    () => buildCatalog(productData?.products ?? [], derived ?? []),
    [productData?.products, derived],
  );
  const byRef = useMemo(() => new Map(catalog.map((r) => [productRef(r.product), r])), [catalog]);
  // Each slot keeps the product it was made with; what it shows is that product's equivalent in the picked region.
  const slots = useMemo<Slot[]>(
    () =>
      refs.flatMap((ref) => {
        const source = byRef.get(ref);
        if (!source) {
          return [];
        }
        const shown =
          source.product.region === region
            ? source
            : byRef.get(
                productRef(
                  counterpart(source.product, region, productData?.products ?? []) ?? { region: '', slug: '' },
                ),
              );
        return [{ ref, source, shown }];
      }),
    [refs, byRef, region, productData?.products],
  );
  const rows = useMemo(() => slots.flatMap((s) => s.shown ?? []), [slots]);
  const missing = productData ? refs.filter((ref) => !byRef.has(ref)) : [];
  const specs = useSpecsOf(rows.map((r) => r.product));
  // The specifications go in once they have all been read, so the table doesn't grow column by column.
  const sections = useMemo(
    () => withSpecs(buildComparison(rows), specs.isPending ? [] : buildSpecSections(specs.specs)),
    [rows, specs],
  );

  const setRefs = mine.setRefs;
  const leaveShared = () => void navigate({ to: '/compare', replace: true });
  // The link holds what is shown: a product the catalog doesn't have is left out of it.
  const shareSlug = encodeComparison(refs, productData?.products ?? []);

  return (
    <main className="px-4 pt-6 pb-12 md:pt-3">
      <PageTitle>Compare</PageTitle>
      <p className="mt-1 text-sm text-muted">
        Products side by side. Corrections to the published specifications are included.
      </p>

      {isPending && <p className="py-8 text-center text-muted">Loading…</p>}
      {(isError || derivedError) && (
        <Notice tone="bad" className="mt-4">
          Couldn't load the catalog.
        </Notice>
      )}
      {missing.length > 0 && (
        <Notice tone="bad" className="mt-4">
          Not tracking {missing.map((m) => m).join(', ')}.{' '}
          {!shared && (
            <button
              type="button"
              className="cursor-pointer underline"
              onClick={() => setRefs(refs.filter((r) => !missing.includes(r)))}
            >
              Drop {missing.length === 1 ? 'it' : 'them'}
            </button>
          )}
        </Notice>
      )}

      {productData && (
        <>
          {shared && (slug === undefined || decoded) && (
            <Notice tone="ok" className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
              <span>
                This is a comparison someone shared with you. It isn’t yours.
                {!!decoded?.unknown &&
                  ` ${decoded.unknown === 1 ? '1 product in it isn’t' : `${decoded.unknown} products in it aren’t`} tracked here, so ${decoded.unknown === 1 ? 'it is' : 'they are'} left out.`}
              </span>
              {slots.length > 0 && (
                <Button
                  variant="secondary"
                  className="py-1 text-sm"
                  onClick={() => {
                    setRefs(slots.map((s) => s.ref));
                    leaveShared();
                  }}
                >
                  {mine.refs.length > 0 ? 'Replace my comparison with this one' : 'Save as my comparison'}
                </Button>
              )}
              <button
                type="button"
                className="cursor-pointer text-sm underline underline-offset-2"
                onClick={leaveShared}
              >
                Back to my comparison
              </button>
            </Notice>
          )}
          {slug !== undefined && decoded === null && (
            <Notice tone="bad" className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
              <span>That link doesn't hold a comparison; it may have been cut short.</span>
              <button
                type="button"
                className="cursor-pointer text-sm underline underline-offset-2"
                onClick={leaveShared}
              >
                Back to my comparison
              </button>
            </Notice>
          )}
          <div className="flex flex-wrap items-start gap-x-3">
            {!shared && (
              <AddProduct
                catalog={catalog.filter((r) => r.product.region === region)}
                chosen={rows}
                count={refs.length}
                onAdd={(ref) => setRefs([...refs, ref])}
              />
            )}
            {shareSlug !== '' && (
              <div className="mt-4 flex flex-1">
                <ShareLink what="comparison" url={`${window.location.origin}/compare/${shareSlug}`} />
              </div>
            )}
          </div>
          {!shared && slots.length < 2 && (
            <p className="py-6 text-muted">
              {slots.length === 0
                ? 'Choose at least two products to compare, here or from the '
                : 'Choose one more product, or pick several in the '}
              <Link to="/find" className="underline">
                finder
              </Link>
              .
            </p>
          )}
          {slots.length > 0 && (
            /* As wide as the products need, up to the window, and never narrower than a reading width where there is room. */
            <Card className="mt-4 w-fit max-w-full min-w-[min(100%,72rem)]" aria-label="Comparison">
              <label className="flex cursor-pointer items-center gap-1.5 border-b border-line px-3 py-2 text-sm">
                <input type="checkbox" checked={mine.diff} onChange={(e) => mine.setDiff(e.target.checked)} />
                Show only the differences
              </label>
              {/* The table scrolls in a box with no padding, which the pinned labels would stand in from, and
                  positioned, so its screen-reader text doesn't widen the page. */}
              <div className="relative overflow-x-auto">
                <table className="w-full min-w-max border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-line align-top">
                      {/* The labels stay put while the products scroll sideways past them. */}
                      <td className="sticky left-0 bg-surface" />
                      {slots.map((slot) => {
                        const r = slot.shown;
                        if (!r) {
                          return (
                            <UnavailableHeader
                              key={slot.ref}
                              slot={slot}
                              region={region}
                              regions={productData.regions}
                              products={productData.products}
                              onRemove={shared ? undefined : () => setRefs(refs.filter((x) => x !== slot.ref))}
                            />
                          );
                        }
                        const status = stockInfo(r.price.stock);
                        return (
                          <th
                            key={productRef(r.product)}
                            scope="col"
                            className="min-w-44 px-3 py-3 text-left font-normal"
                          >
                            <Link
                              to="/p/$region/$slug"
                              params={{ region: r.product.region, slug: r.product.slug }}
                              className="font-semibold text-accent underline-offset-2 hover:underline"
                            >
                              {r.product.title}
                            </Link>
                            <div className="mt-1">
                              <Badge tone={status.tone}>{status.label}</Badge>
                            </div>
                            <AddToPlan product={r.product} className="mt-1 mr-3" />
                            {!shared && (
                              <button
                                type="button"
                                aria-label={`Remove ${r.product.title}`}
                                onClick={() => setRefs(refs.filter((x) => x !== slot.ref))}
                                className="mt-1 cursor-pointer text-xs text-muted underline underline-offset-2 hover:text-ink"
                              >
                                Remove
                              </button>
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  {sections.map((s) => {
                    const lines = mine.diff ? s.lines.filter((l) => l.differs) : s.lines;
                    if (lines.length === 0) {
                      return null;
                    }
                    return (
                      <tbody key={s.title} aria-label={s.title}>
                        <tr>
                          <th
                            colSpan={slots.length + 1}
                            scope="colgroup"
                            className="bg-canvas px-3 py-1.5 text-left text-xs font-semibold tracking-wide text-muted uppercase"
                          >
                            <span className="sticky left-3">{s.title}</span>
                          </th>
                        </tr>
                        {lines.map((l, n) => (
                          <Fragment key={l.id}>
                            {l.group && l.group !== lines[n - 1]?.group && (
                              <tr className="border-b border-line">
                                <th
                                  colSpan={slots.length + 1}
                                  scope="colgroup"
                                  className="px-3 py-2 text-left font-medium"
                                >
                                  <span className="sticky left-3">{l.group}</span>
                                </th>
                              </tr>
                            )}
                            <tr className="border-b border-line align-top last:border-0">
                              <th
                                scope="row"
                                className={cn(
                                  'sticky left-0 bg-surface px-3 py-2 text-left font-normal text-muted',
                                  l.group && 'pl-6',
                                )}
                              >
                                <div className="max-w-24 sm:max-w-56">{l.label}</div>
                              </th>
                              {slots.map((slot) => {
                                const i = slot.shown ? rows.indexOf(slot.shown) : -1;
                                if (i < 0) {
                                  return (
                                    <td key={slot.ref} className="px-3 py-2 text-muted">
                                      –
                                    </td>
                                  );
                                }
                                const cell = l.cells[i];
                                return (
                                  <td
                                    key={slot.ref}
                                    className={cn('px-3 py-2', l.best[i] && 'font-semibold text-accent')}
                                  >
                                    {/* The table is as wide as its content, so long values need a width to wrap at. */}
                                    <div className="max-w-40 whitespace-pre-line sm:max-w-80">
                                      {cell === null ? (
                                        <span className="text-muted">?</span>
                                      ) : (
                                        cell?.map((t, j) => <div key={j}>{t}</div>)
                                      )}
                                      {l.best[i] && <span className="sr-only"> (best)</span>}
                                    </div>
                                  </td>
                                );
                              })}
                            </tr>
                          </Fragment>
                        ))}
                      </tbody>
                    );
                  })}
                </table>
              </div>
              {rows.length > 0 && specs.isPending && (
                <p className="border-t border-line px-3 py-2 text-sm text-muted">Loading specifications…</p>
              )}
              {specs.isError && (
                <p className="border-t border-line px-3 py-2 text-sm text-bad">Couldn't load every specification.</p>
              )}
            </Card>
          )}
          {!shared && refs.length > 0 && <ClearComparison onClear={() => setRefs([])} />}
        </>
      )}
    </main>
  );
}
