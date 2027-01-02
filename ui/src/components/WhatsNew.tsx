import { Link } from '@tanstack/react-router';
import { useMemo } from 'react';
import { useProducts } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { useRegion } from '../hooks/useRegion';
import { typeOf } from '../lib/filter';
import { whatsNew } from '../lib/news';
import { inRegion } from '../lib/region';
import { statusInfo } from '../lib/status';
import { NewsBadge, NewsPrice, newsVerb } from './NewsParts';
import { RelativeTime } from './RelativeTime';

/**
 * The picked region's latest news that still holds, each a link to its product's page: products found new to the
 * store, launches, restocks, sales and price drops, and pre-orders opening, of the last week. A launch or restock is plain; the rest say
 * what they are. A link goes to the Events page, which has all of the last 30 days' news. Nothing at all when there is none,
 * or before the products have loaded.
 */
export function WhatsNew() {
  const { data } = useProducts();
  const { region } = useRegion();
  const now = useNow(60_000);
  const items = useMemo(() => whatsNew(inRegion(data?.products ?? [], region), now), [data?.products, region, now]);
  if (items.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="whats-new" className="mt-14 w-full max-w-5xl">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="whats-new" className="text-lg font-semibold">
          What's new
        </h2>
        <Link to="/events" className="text-sm text-muted underline-offset-2 hover:text-ink hover:underline">
          See all
        </Link>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((item) => {
          const { product, variant, kind, at, change, productIsNew } = item;
          return (
            <li key={`${product.region}/${product.slug}`}>
              <Link
                to="/p/$region/$slug"
                params={{ region: product.region, slug: product.slug }}
                className="focus-ring flex h-full flex-col gap-1 rounded-xl border border-line bg-surface p-3 hover:border-accent"
              >
                <span className="flex items-start justify-between gap-2">
                  <span className="line-clamp-2 font-medium">{product.title}</span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {productIsNew && kind !== 'new' && <NewsBadge kind="new" />}
                    {kind !== 'back' && <NewsBadge kind={kind} />}
                  </span>
                </span>
                <span className="text-xs text-muted">
                  {[
                    typeOf(product),
                    product.variants.length > 1 && variant.title,
                    variant.status !== 'Available' && kind !== 'preorder' && statusInfo(variant.status).label,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {change?.context && <span className="text-xs text-ok">{change.context}</span>}
                <span className="mt-auto flex items-baseline justify-between gap-2 pt-1">
                  <NewsPrice item={item} />
                  <span className={kind === 'back' ? 'shrink-0 text-xs text-ok' : 'shrink-0 text-xs text-muted'}>
                    {newsVerb(item)} <RelativeTime iso={at} />
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
