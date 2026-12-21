import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { NewAndRestocked } from './NewAndRestocked';
import { ProductSearch, SearchIcon } from './NavSearch';
import { RadarLogo } from './RadarLogo';

/**
 * The front page: the name and one search box, which has the focus, so a first visit can start typing at once, and
 * under it what is new to the store or just came back into stock. The whole list of products is the catalog's, a click away in the
 * navigation bar or by "Advanced search" under the box, which takes what has been typed with it. It has no Page frame: its title is the name over the box rather than a heading at the top.
 */
/** To the catalog, its search holding `words`. */
function AdvancedSearch({
  words,
  className,
  tabIndex,
  children,
}: {
  words: string;
  className: string;
  tabIndex?: number;
  children: ReactNode;
}) {
  return (
    <Link to="/catalog" search={words ? { q: words } : {}} className={className} tabIndex={tabIndex}>
      {children}
    </Link>
  );
}

export default function HomePage() {
  const [query, setQuery] = useState('');
  const words = query.trim();
  return (
    <main className="flex flex-col items-center px-4 pt-[16dvh] pb-12">
      <RadarLogo className="size-14 sm:size-16" />
      <h1 className="mt-3 text-3xl font-bold sm:text-4xl">Restock Radar</h1>
      <div className="relative mt-8 w-full max-w-xl">
        {/* Over the box, which is drawn after it; the list opens below, so the middle of this is the box's. */}
        <SearchIcon className="pointer-events-none absolute top-1/2 left-4 z-10 size-5 -translate-y-1/2 text-muted" />
        <ProductSearch
          autoFocus
          className="relative"
          inputClassName="rounded-full! py-3! pr-5! pl-12! text-base shadow-sm sm:text-lg"
          placeholder="Search by name, SKU or slug"
          listClassName="absolute inset-x-0 z-20 mt-2 max-h-[60dvh] overflow-y-auto rounded-2xl border border-line bg-surface shadow-lg"
          onQueryChange={setQuery}
          // The open list covers the link under the box, so it has one of its own. Like the matches, it is for the
          // mouse: Tab leaves the box, which closes the list, so landing on this would take the focus away with it.
          listFooter={(q) => (
            <AdvancedSearch
              words={q}
              tabIndex={-1}
              className="block border-t border-line px-3 py-2 text-right text-sm text-muted hover:bg-accent/10 hover:text-ink"
            >
              Advanced search for “{q}”
            </AdvancedSearch>
          )}
        />
      </div>
      <div className="mt-2 flex w-full max-w-xl justify-end px-5 text-sm">
        <AdvancedSearch words={words} className="text-muted underline-offset-2 hover:text-ink hover:underline">
          Advanced search
        </AdvancedSearch>
      </div>
      <NewAndRestocked />
    </main>
  );
}
