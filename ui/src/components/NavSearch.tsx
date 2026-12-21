import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useProducts } from '../api/queries';
import type { Product } from '../api/types';
import { suggestionClasses, useCombobox } from '../hooks/useCombobox';
import { useRegion } from '../hooks/useRegion';
import { cn } from '../lib/cn';
import { productRef } from '../lib/compare';
import { matchesQuery, nameHasPhrase } from '../lib/filter';
import { inRegion } from '../lib/region';
import { ProductSuggestion } from './ProductSuggestion';
import { TextInput } from './ui/TextInput';

/** The most results listed; a longer list is a cue to type more. */
const MAX_RESULTS = 8;

/** Products matching the words typed, those whose name has the whole phrase first, then by name. */
function suggest(products: Product[], query: string): Product[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [];
  }
  const named = (p: Product) => Number(nameHasPhrase(p, q));
  return products
    .filter((p) => matchesQuery(p, q))
    .sort((a, b) => named(b) - named(a) || a.title.localeCompare(b.title))
    .slice(0, MAX_RESULTS);
}

/**
 * A search box over the picked region's products, with the matches listed under it. Choosing one (click, or arrows and
 * Enter) goes to its page. `className` places the box and `listClassName` the list; `inputClassName` sizes the box.
 */
export function ProductSearch({
  className,
  inputClassName = 'py-1! text-base lg:text-sm',
  listClassName,
  placeholder = 'Search products',
  autoFocus,
  onChosen,
  onQueryChange,
  listFooter,
}: {
  className?: string;
  inputClassName?: string;
  listClassName: string;
  placeholder?: string;
  autoFocus?: boolean;
  onChosen?: () => void;
  /** Told what is in the box whenever it changes. */
  onQueryChange?: (query: string) => void;
  /** Goes at the foot of the open list, under the matches: somewhere else to look, given the words typed. */
  listFooter?: (query: string) => ReactNode;
}) {
  const { data } = useProducts();
  const { region } = useRegion();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQueryState] = useState('');
  const setQuery = (q: string) => {
    setQueryState(q);
    onQueryChange?.(q);
  };
  // The list goes away when the box is left or on Esc, and comes back on the way back in.
  const [open, setOpen] = useState(false);
  const products = useMemo(() => inRegion(data?.products ?? [], region), [data?.products, region]);
  const shown = useMemo(() => suggest(products, query), [products, query]);
  const expanded = open && query.trim() !== '' && data !== undefined;

  const done = () => {
    setQuery('');
    setOpen(false);
    // The page chosen is what's wanted now, so keys scroll it and a phone's keyboard goes away.
    input.current?.blur();
    onChosen?.();
  };
  const combo = useCombobox({
    items: shown,
    open: expanded,
    onOpen: () => setOpen(true),
    onPick: (p) => {
      done();
      void navigate({ to: '/p/$region/$slug', params: { region: p.region, slug: p.slug } });
    },
  });
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (!expanded) {
        return;
      }
      // The first Esc closes the list only.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      return;
    }
    combo.inputProps.onKeyDown(e);
  };

  return (
    <div className={className}>
      <TextInput
        ref={input}
        type="search"
        className={cn('w-full', inputClassName)}
        {...combo.inputProps}
        aria-label="Search products"
        placeholder={placeholder}
        autoFocus={autoFocus}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          combo.setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {expanded && (
        <div className={listClassName}>
          {shown.length > 0 ? (
            <ul {...combo.listProps} aria-label="Matching products" className="divide-y divide-line">
              {shown.map((p, i) => (
                <li key={productRef(p)} role="presentation">
                  <Link
                    to="/p/$region/$slug"
                    params={{ region: p.region, slug: p.slug }}
                    {...combo.optionProps(i)}
                    tabIndex={-1}
                    className={suggestionClasses(i === combo.current)}
                    // The box keeps the focus, so leaving it doesn't take the list away before the click lands.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={done}
                  >
                    <ProductSuggestion product={p} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status" className="hint px-3 py-2">
              Nothing matches.
            </p>
          )}
          {listFooter && (
            // As with the matches, the box keeps the focus, so the list is still there when the click lands.
            <div onMouseDown={(e) => e.preventDefault()}>{listFooter(query.trim())}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** A magnifying glass. */
export function SearchIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className={className}
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </svg>
  );
}

/** The nav bar's product search where there is room for a box in the bar. */
export function NavSearchBox() {
  return (
    <ProductSearch
      className="relative hidden max-w-64 min-w-0 flex-1 xl:block"
      listClassName="absolute right-0 z-20 mt-1 w-104 overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
    />
  );
}

/**
 * The nav bar's product search where there isn't room for a box: a magnifying glass that opens one under the bar.
 */
export function NavSearchButton() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  // Going to another page by any other way closes the box too.
  const [openedAt, setOpenedAt] = useState(pathname);
  if (openedAt !== pathname) {
    setOpenedAt(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) {
      return;
    }
    const away = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') {
        return;
      }
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div ref={root} className="shrink-0 xl:hidden">
      <button
        ref={button}
        type="button"
        aria-label="Search"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className="focus-ring-flush flex h-7.5 cursor-pointer items-center rounded-lg border border-line bg-surface px-2.5 text-ink"
      >
        <SearchIcon className="size-4" />
      </button>
      {open && (
        // Placed against the bar, so it is as wide as the window.
        <div id={panelId} className="absolute inset-x-0 top-full border-b border-line bg-surface px-4 py-2 shadow-lg">
          <ProductSearch
            autoFocus
            onChosen={() => setOpen(false)}
            listClassName="mt-2 max-h-[60dvh] overflow-y-auto rounded-lg border border-line"
          />
        </div>
      )}
    </div>
  );
}
