import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useProducts } from '../api/queries';
import type { Product } from '../api/types';
import { useRegion } from '../hooks/useRegion';
import { cn } from '../lib/cn';
import { productRef } from '../lib/compare';
import { matchesQuery, nameHasPhrase, typeOf } from '../lib/filter';
import { inRegion } from '../lib/region';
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
 * Enter) goes to its page. `className` places the list.
 */
function ProductSearch({
  className,
  listClassName,
  autoFocus,
  onChosen,
}: {
  className?: string;
  listClassName: string;
  autoFocus?: boolean;
  onChosen?: () => void;
}) {
  const { data } = useProducts();
  const { region } = useRegion();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // The list goes away when the box is left or on Esc, and comes back on the way back in.
  const [open, setOpen] = useState(false);
  const listId = useId();
  const products = useMemo(() => inRegion(data?.products ?? [], region), [data?.products, region]);
  const shown = useMemo(() => suggest(products, query), [products, query]);
  const expanded = open && query.trim() !== '' && data !== undefined;
  const listed = expanded && shown.length > 0;
  const current = Math.min(active, shown.length - 1);
  const optionId = (i: number) => `${listId}-${i}`;

  const done = () => {
    setQuery('');
    setOpen(false);
    // The page chosen is what's wanted now, so keys scroll it and a phone's keyboard goes away.
    input.current?.blur();
    onChosen?.();
  };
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
    if (shown.length === 0) {
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!expanded) {
        return setOpen(true);
      }
      setActive((current + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length);
    } else if (e.key === 'Enter' && expanded) {
      e.preventDefault();
      const p = shown[current]!;
      done();
      void navigate({ to: '/p/$region/$slug', params: { region: p.region, slug: p.slug } });
    }
  };

  return (
    <div className={className}>
      <TextInput
        ref={input}
        type="search"
        className="w-full py-1! text-base lg:text-sm"
        role="combobox"
        aria-label="Search products"
        aria-expanded={listed}
        aria-controls={listed ? listId : undefined}
        aria-activedescendant={listed ? optionId(current) : undefined}
        aria-autocomplete="list"
        placeholder="Search products"
        autoComplete="off"
        autoFocus={autoFocus}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {expanded && (
        <div className={listClassName}>
          {shown.length > 0 ? (
            <ul id={listId} role="listbox" aria-label="Matching products" className="divide-y divide-line">
              {shown.map((p, i) => (
                <li key={productRef(p)} role="presentation">
                  <Link
                    to="/p/$region/$slug"
                    params={{ region: p.region, slug: p.slug }}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === current}
                    tabIndex={-1}
                    className={cn(
                      'flex items-baseline justify-between gap-3 px-3 py-2 text-sm',
                      i === current && 'bg-accent/10',
                    )}
                    // The box keeps the focus, so leaving it doesn't take the list away before the click lands.
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => i !== current && setActive(i)}
                    onClick={done}
                  >
                    <span className="min-w-0">{p.title}</span>
                    <span className="shrink-0 text-xs text-muted">{typeOf(p)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status" className="px-3 py-2 text-sm text-muted">
              Nothing matches.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** The nav bar's product search where there is room for a box in the bar. */
export function NavSearchBox() {
  return (
    <ProductSearch
      className="relative hidden max-w-64 min-w-0 flex-1 lg:block"
      listClassName="absolute right-0 z-20 mt-1 w-80 overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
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
    <div ref={root} className="shrink-0 lg:hidden">
      <button
        ref={button}
        type="button"
        aria-label="Search"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className="flex h-7.5 cursor-pointer items-center rounded-lg border border-line bg-surface px-2.5 text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className="size-4"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-4-4" />
        </svg>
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
