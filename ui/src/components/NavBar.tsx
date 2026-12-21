import { Link, useRouterState } from '@tanstack/react-router';
import { type RefObject, useEffect, useId, useRef, useState } from 'react';
import { useMe } from '../api/queries';
import { previewPR, PUBLIC } from '../api/site';
import { useComparison } from '../hooks/useComparison';
import { usePlan } from '../hooks/usePlan';
import { cn } from '../lib/cn';
import { NavSearchBox, NavSearchButton } from './NavSearch';
import { RegionPicker } from './RegionPicker';

/** The site's top-level pages, in the order they are listed. A new page goes here. Alerts are the public site's only. */
const ALL_PAGES = [
  { to: '/', label: 'Home' },
  { to: '/catalog', label: 'Catalog', under: '/p' },
  { to: '/compare', label: 'Compare' },
  { to: '/find', label: 'Finder' },
  { to: '/plan', label: 'Plan' },
  { to: '/alerts', label: 'Alerts' },
  { to: '/events', label: 'Events' },
  { to: '/recommendations', label: 'Recommendations' },
  { to: '/status', label: 'Status' },
  { to: '/about', label: 'About' },
] as const;
const PAGES = ALL_PAGES.filter((p) => PUBLIC || p.to !== '/alerts');

/** Whether a menu item is the page being shown ('page'), has it under it (true), or neither. */
function current(pathname: string, page: (typeof PAGES)[number]): 'page' | true | undefined {
  if (pathname === page.to) {
    return 'page';
  }
  const under = 'under' in page ? page.under : page.to;
  return pathname.startsWith(`${under}/`) ? true : undefined;
}

/**
 * Closes a pop-up menu on a click outside `within`, or on Escape, which puts the focus back on `button`.
 */
function useDismiss(
  open: boolean,
  setOpen: (open: boolean) => void,
  within: RefObject<HTMLElement | null>,
  button: RefObject<HTMLButtonElement | null>,
) {
  useEffect(() => {
    if (!open) {
      return;
    }
    const away = (e: MouseEvent) => {
      if (within.current && !within.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const escape = (e: KeyboardEvent) => {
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
  }, [open, setOpen, within, button]);
}

/** A PR preview's badge, said in place of the logo and name, so a preview can't be mistaken for the real site. */
function PRBadge({ pr }: { pr: string }) {
  return <span className="rounded-md bg-warn-soft px-2 py-0.5 text-warn ring-1 ring-warn">PR #{pr}</span>;
}

/**
 * A PR preview's badge on the home page, where a link home would go nowhere: it opens a menu instead, to the other of
 * the preview's two sites (see docs/pr-previews.md) and to the PR itself.
 */
function PreviewMenu({ pr }: { pr: string }) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  useDismiss(open, setOpen, menu, button);

  const other = PUBLIC
    ? { href: `https://pr${pr}-restock-radar.jakerobb.org/`, label: 'Switch to the private site' }
    : { href: `https://pr${pr}-restock-radar-dev.jakerobb.org/`, label: 'Switch to the public site' };
  const item = 'px-3 py-2 font-normal hover:bg-line/40';

  return (
    <div ref={menu} className="relative shrink-0 text-base font-bold whitespace-nowrap sm:text-lg">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen(!open)}
        className="focus-ring-flush flex cursor-pointer items-center"
      >
        <PRBadge pr={pr} />
      </button>
      {open && (
        <nav
          id={menuId}
          aria-label="Preview"
          className="absolute left-0 z-40 mt-1 flex min-w-56 flex-col rounded-lg border border-line bg-surface py-1 text-sm shadow-lg"
        >
          <a href={other.href} className={item}>
            {other.label}
          </a>
          <a href={`https://github.com/jakerobb/restock-radar/pull/${pr}`} className={item}>
            Back to PR #{pr} on GitHub
          </a>
        </nav>
      )}
    </div>
  );
}

/**
 * The bar across the top of every page. The pages are listed in it where there is room, and in a ☰ menu where there
 * isn't. It spans the window whatever the width of the page below, so nothing in it moves from one page to another.
 */
export function NavBar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const pr = previewPR();
  const me = useMe().data;
  const planned = usePlan().lines.reduce((n, l) => n + l.qty, 0);
  const counts: Partial<Record<(typeof PAGES)[number]['to'], number>> = {
    '/compare': useComparison().refs.length,
    '/plan': planned,
  };
  const signedIn = me?.authenticated && (
    <>
      Signed in as <strong className="font-medium text-ink">{me.name || me.user}</strong>
    </>
  );
  const label = (page: (typeof PAGES)[number]) => (counts[page.to] ? `${page.label} (${counts[page.to]})` : page.label);

  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useDismiss(open, setOpen, menu, button);

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-surface px-4 lg:gap-6">
      {pr && pathname === '/' ? (
        <PreviewMenu pr={pr} />
      ) : (
        <Link
          to="/"
          activeProps={{ 'aria-current': undefined }}
          className="flex shrink-0 items-center gap-1.5 text-base font-bold whitespace-nowrap sm:gap-2 sm:text-lg"
        >
          {pr ? (
            <PRBadge pr={pr} />
          ) : (
            <>
              {/* The favicon is the logo, so there is one drawing of it. */}
              <img src="/favicon.svg" alt="" className="size-6 sm:size-7" />
              {/* The logo stands alone where the name would crowd out the pages. */}
              <span className="md:max-lg:sr-only">Restock Radar</span>
            </>
          )}
        </Link>
      )}
      <nav aria-label="Pages" className="hidden self-stretch md:flex">
        {PAGES.map((page) => {
          const here = current(pathname, page);
          return (
            <Link
              key={page.to}
              to={page.to}
              activeProps={{ 'aria-current': here }}
              aria-current={here}
              className={cn(
                // The weight is the same either way: bolding the current one would shift the ones after it.
                'focus-ring-inset flex items-center border-y-3 border-transparent px-2.5 text-sm font-medium whitespace-nowrap 2xl:px-4',
                here ? 'border-b-accent bg-accent/10 text-accent' : 'text-muted hover:bg-line/40 hover:text-ink',
              )}
            >
              {label(page)}
            </Link>
          );
        })}
      </nav>
      <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2">
        {signedIn && <span className="hint hidden truncate 2xl:inline">{signedIn}</span>}
        {/* The home page is a search box of its own. */}
        {pathname !== '/' && <NavSearchBox />}
        <RegionPicker />
        {pathname !== '/' && <NavSearchButton />}
        <div ref={menu} className="relative shrink-0 md:hidden">
          <button
            ref={button}
            type="button"
            aria-label="Menu"
            aria-expanded={open}
            aria-controls={menuId}
            onClick={() => setOpen(!open)}
            className="focus-ring-flush cursor-pointer rounded-lg border border-line bg-surface px-3 py-1 text-sm text-ink"
          >
            <span aria-hidden>☰</span>
          </button>
          {open && (
            <nav
              id={menuId}
              aria-label="Menu"
              onClick={(e) => (e.target as Element).closest('a') && setOpen(false)}
              className="absolute right-0 z-20 mt-1 flex min-w-48 flex-col rounded-lg border border-line bg-surface py-1 shadow-lg"
            >
              {PAGES.map((page) => {
                const here = current(pathname, page);
                return (
                  <Link
                    key={page.to}
                    to={page.to}
                    activeProps={{ 'aria-current': here }}
                    aria-current={here}
                    className={cn(
                      'border-l-3 px-3 py-2',
                      here ? 'border-accent bg-accent/10 font-semibold text-accent' : 'border-transparent',
                    )}
                  >
                    {label(page)}
                  </Link>
                );
              })}
              {signedIn && <p className="hint mt-1 border-t border-line px-3 pt-2 pb-1">{signedIn}</p>}
            </nav>
          )}
        </div>
      </div>
    </header>
  );
}
