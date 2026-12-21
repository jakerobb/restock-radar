import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useProducts } from './api/queries';
import { useHistoryDays } from './hooks/useHistoryDays';
import { useRegion } from './hooks/useRegion';
import { useSidebarOpen } from './hooks/useSidebarOpen';
import { useSort } from './hooks/useSort';
import { HistoryRangePicker } from './components/HistoryRangePicker';
import { ProductList } from './components/ProductList';
import { SearchBox } from './components/SearchBox';
import { SidebarTab } from './components/SidebarTab';
import { SortPicker } from './components/SortPicker';
import { SyncStatus } from './components/SyncStatus';
import { TagFilter } from './components/TagFilter';
import { TypeFilter } from './components/TypeFilter';
import { cn } from './lib/cn';
import { groupProducts } from './lib/group';
import { filterProducts, prefixCounts, tagCounts, typeCounts } from './lib/filter';
import { inRegion } from './lib/region';
import { Page } from './components/ui/Page';
import { LoadState } from './components/ui/LoadState';

export interface CatalogSearch {
  /** What is in the search box, so a link (such as the home page's "Advanced search") can bring words with it. */
  q?: string;
}

export function validateCatalogSearch(raw: Record<string, unknown>): CatalogSearch {
  const q = typeof raw.q === 'string' || typeof raw.q === 'number' ? String(raw.q) : '';
  return q.trim() === '' ? {} : { q };
}

export default function App() {
  const productsQuery = useProducts();
  const { data: allData } = productsQuery;
  const { region } = useRegion();
  const [historyDays, setHistoryDays] = useHistoryDays();
  const [sort, setSort] = useSort();
  const search = useSearch({ strict: false }) as CatalogSearch;
  const navigate = useNavigate();
  const query = search.q ?? '';
  // Replace, not push: each word typed isn't a page to go "back" to.
  const setQuery = (q: string) =>
    void navigate({ to: '/catalog', search: q.trim() === '' ? {} : { q }, replace: true });
  const [type, setType] = useState('');
  const [chosenTags, setChosenTags] = useState<string[]>([]);
  // Words brought in from elsewhere are in the column's search box, so it shows.
  const [sidebarOpen, toggleSidebar] = useSidebarOpen(query.trim() !== '');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [onSaleOnly, setOnSaleOnly] = useState(false);

  // The site shows one store at a time.
  const data = useMemo(
    () =>
      allData && {
        ...allData,
        regions: [region],
        products: inRegion(allData.products, region),
        pending: allData.pending.filter((p) => p.region === region),
      },
    [allData, region],
  );
  // Products the store files in one collection are a single product to it, so they are here too.
  const products = useMemo(() => groupProducts(data?.products ?? []), [data?.products]);
  const allTypes = useMemo(() => typeCounts(products), [products]);
  // A chosen type that no longer has any products (e.g. after a refetch) shouldn't hide everything.
  const activeType = allTypes.some((t) => t.type === type) ? type : '';
  // Tags carried by a single product are just clutter, so they're left out of the filter.
  const tags = useMemo(() => tagCounts(products).filter((t) => t.count > 1), [products]);
  // Likewise for tags: one the store dropped (a sale ending) mustn't keep filtering.
  const activeTags = useMemo(() => chosenTags.filter((t) => tags.some((c) => c.tag === t)), [chosenTags, tags]);
  const toggleTag = (tag: string) =>
    setChosenTags(activeTags.includes(tag) ? activeTags.filter((t) => t !== tag) : [...activeTags, tag]);
  const shown = useMemo(
    () => filterProducts(products, query, activeType, activeTags, inStockOnly, onSaleOnly),
    [products, query, activeType, activeTags, inStockOnly, onSaleOnly],
  );
  // Type counts reflect everything but the type itself, so the other types show what choosing them would give.
  const withoutType = useMemo(
    () => filterProducts(products, query, '', activeTags, inStockOnly, onSaleOnly),
    [products, query, activeTags, inStockOnly, onSaleOnly],
  );
  const types = useMemo(() => typeCounts(products, withoutType), [products, withoutType]);
  // Tag chip counts reflect the search and every other filter, not the whole catalog.
  const shownTags = useMemo(
    () => tagCounts(products, shown).filter((t) => tags.some((c) => c.tag === t.tag)),
    [products, shown, tags],
  );
  const groupTotals = useMemo(() => prefixCounts(shown), [shown]);

  return (
    // On wide screens the page itself never scrolls: the filter column and the results each scroll on their own.
    <Page title="Catalog" className="flex flex-col lg:h-[calc(100dvh-3.5rem)] lg:pb-4">
      {data && <TypeFilter types={types} selected={activeType} total={withoutType.length} onChange={setType} />}

      <div
        className={cn(
          'relative mt-3 lg:grid lg:min-h-0 lg:flex-1 lg:grid-rows-[minmax(0,1fr)] lg:gap-6',
          sidebarOpen ? 'lg:grid-cols-[18rem_minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,1fr)]',
        )}
      >
        <SidebarTab open={sidebarOpen} onToggle={toggleSidebar} />
        <aside
          aria-label="Search and filters"
          className={cn('lg:min-h-0', sidebarOpen ? 'lg:flex lg:flex-col lg:overflow-y-auto' : 'lg:hidden')}
        >
          <div className="flex">
            <SearchBox value={query} onChange={setQuery} />
          </div>
          <div className="mt-3 mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} />
              In stock only
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={onSaleOnly} onChange={(e) => setOnSaleOnly(e.target.checked)} />
              On sale only
            </label>
          </div>
          {data && (
            <TagFilter
              tags={shownTags}
              groupTotals={groupTotals}
              selected={activeTags}
              onToggle={toggleTag}
              onClear={() => setChosenTags([])}
            />
          )}
        </aside>

        {/* With the filters hidden, their tab is on the window's edge, and the results stand clear of it. */}
        <div className={cn('min-w-0 lg:min-h-0 lg:overflow-y-auto lg:pr-1', !sidebarOpen && 'lg:pl-3')}>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4">
            <div>{data && <SyncStatus lastSync={data.last_sync} productCount={products.length} />}</div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <SortPicker sort={sort} onChange={setSort} />
              <HistoryRangePicker days={historyDays} onChange={setHistoryDays} />
            </div>
          </div>

          <LoadState queries={[productsQuery]} what="products" />
          {data && (
            <ProductList
              data={data}
              products={shown}
              filtered={query.trim() !== '' || activeType !== '' || activeTags.length > 0 || inStockOnly || onSaleOnly}
              historyDays={historyDays}
              sort={sort}
            />
          )}
        </div>
      </div>
    </Page>
  );
}
