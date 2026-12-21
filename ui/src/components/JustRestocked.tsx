import { Link } from '@tanstack/react-router';
import { useMemo } from 'react';
import { useProducts } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { useRegion } from '../hooks/useRegion';
import { typeOf } from '../lib/filter';
import { formatPrice, totalCents } from '../lib/format';
import { justRestocked } from '../lib/justRestocked';
import { inRegion } from '../lib/region';
import { RelativeTime } from './RelativeTime';

/**
 * The picked region's products that came back into stock in the last week and still are, the latest first, each a link
 * to its page. Nothing at all when there are none, or before the products have loaded.
 */
export function JustRestocked() {
  const { data } = useProducts();
  const { region } = useRegion();
  const now = useNow(60_000);
  const restocked = useMemo(
    () => justRestocked(inRegion(data?.products ?? [], region), now),
    [data?.products, region, now],
  );
  if (restocked.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="just-restocked" className="mt-14 w-full max-w-5xl">
      <h2 id="just-restocked" className="mb-3 text-lg font-semibold">
        Just restocked
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {restocked.map(({ product, variant, at }) => (
          <li key={`${product.region}/${product.slug}`}>
            <Link
              to="/p/$region/$slug"
              params={{ region: product.region, slug: product.slug }}
              className="focus-ring flex h-full flex-col gap-1 rounded-xl border border-line bg-surface p-3 hover:border-accent"
            >
              <span className="line-clamp-2 font-medium">{product.title}</span>
              <span className="text-xs text-muted">
                {[typeOf(product), product.variants.length > 1 && variant.title].filter(Boolean).join(' · ')}
              </span>
              <span className="mt-auto flex items-baseline justify-between gap-2 pt-1">
                <span className="font-semibold tabular-nums">{formatPrice(totalCents(variant), variant.currency)}</span>
                <span className="text-xs text-ok">
                  Back <RelativeTime iso={at} />
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
