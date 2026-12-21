import { Link } from '@tanstack/react-router';
import { useMemo } from 'react';
import { useProducts } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { useRegion } from '../hooks/useRegion';
import { typeOf } from '../lib/filter';
import { formatPrice, totalCents } from '../lib/format';
import { newAndRestocked } from '../lib/newAndRestocked';
import { inRegion } from '../lib/region';
import { statusInfo } from '../lib/status';
import { RelativeTime } from './RelativeTime';
import { Badge } from './ui/Badge';

/**
 * The picked region's products found new to the store or back in stock in the last week, the latest first, each a link
 * to its page. A new one is marked so, and says its stock when it isn't in stock. Nothing at all when there are none,
 * or before the products have loaded.
 */
export function NewAndRestocked() {
  const { data } = useProducts();
  const { region } = useRegion();
  const now = useNow(60_000);
  const entries = useMemo(
    () => newAndRestocked(inRegion(data?.products ?? [], region), now),
    [data?.products, region, now],
  );
  if (entries.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="new-and-restocked" className="mt-14 w-full max-w-5xl">
      <h2 id="new-and-restocked" className="mb-3 text-lg font-semibold">
        New and Just Restocked
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {entries.map(({ product, variant, at, kind, isNew }) => (
          <li key={`${product.region}/${product.slug}`}>
            <Link
              to="/p/$region/$slug"
              params={{ region: product.region, slug: product.slug }}
              className="focus-ring flex h-full flex-col gap-1 rounded-xl border border-line bg-surface p-3 hover:border-accent"
            >
              <span className="flex items-start justify-between gap-2">
                <span className="line-clamp-2 font-medium">{product.title}</span>
                {isNew && (
                  <Badge tone="info" className="shrink-0">
                    New
                  </Badge>
                )}
              </span>
              <span className="text-xs text-muted">
                {[
                  typeOf(product),
                  product.variants.length > 1 && variant.title,
                  variant.status !== 'Available' && statusInfo(variant.status).label,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <span className="mt-auto flex items-baseline justify-between gap-2 pt-1">
                <span className="font-semibold tabular-nums">{formatPrice(totalCents(variant), variant.currency)}</span>
                <span className={kind === 'new' ? 'text-xs text-info' : 'text-xs text-ok'}>
                  {kind === 'new' ? 'Listed' : 'Back'} <RelativeTime iso={at} />
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
