import { useMemo } from 'react';
import type { Product, ProductsResponse } from '../api/types';
import { useHistory } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { indexHistory } from '../lib/history';
import { sortProducts, type SortKey } from '../lib/sort';
import { PendingList } from './PendingList';
import { ProductCard } from './ProductCard';
import { PageMessage } from './ui/Page';

interface ProductListProps {
  data: ProductsResponse;
  /** The products to show: `data.products` after any search and filter. */
  products: Product[];
  /** Whether a search or filter is narrowing the list. */
  filtered: boolean;
  historyDays: number;
  sort: SortKey;
}

export function ProductList({ data, products: shown, filtered, historyDays, sort }: ProductListProps) {
  const { data: historyData } = useHistory(historyDays);
  const now = useNow();
  const history = useMemo(() => historyData && indexHistory(historyData, now), [historyData, now]);
  const products = useMemo(() => sortProducts(shown, sort), [shown, sort]);
  const showRegion = data.regions.length > 1;
  if (data.products.length === 0 && data.pending.length === 0) {
    return <PageMessage>No products tracked yet.</PageMessage>;
  }
  if (filtered && products.length === 0) {
    return <PageMessage>No products match your search.</PageMessage>;
  }
  return (
    <div className="flex flex-col gap-3">
      {products.map((product) => (
        <ProductCard
          key={`${product.region}/${product.id}`}
          product={product}
          showRegion={showRegion}
          history={history}
          regionRestocks={data.region_restocks?.[product.region]}
        />
      ))}
      {!filtered && <PendingList items={data.pending} />}
    </div>
  );
}
