import { JustRestocked } from './JustRestocked';
import { ProductSearch, SearchIcon } from './NavSearch';
import { RadarLogo } from './RadarLogo';

/**
 * The front page: the name and one search box, which has the focus, so a first visit can start typing at once, and
 * under it what just came back into stock. The whole list of products is the catalog's, a click away in the
 * navigation bar. It has no Page frame: its title is the name over the box rather than a heading at the top.
 */
export default function HomePage() {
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
        />
      </div>
      <JustRestocked />
    </main>
  );
}
