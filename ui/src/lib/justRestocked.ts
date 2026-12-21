import type { Product, Variant } from '../api/types';

const DAY = 24 * 60 * 60_000;

/** How far back a restock counts as just now. */
export const RESTOCK_WINDOW = 7 * DAY;
/** The most listed. */
export const MAX_RESTOCKED = 8;

export interface RecentRestock {
  product: Product;
  /** The variant that came back in stock most recently. */
  variant: Variant;
  /** When it did. */
  at: string;
}

/**
 * The products that came back into stock in the last week and still are, the latest first. A variant counts while
 * the restock it is in hasn't ended; a product counts by its latest such variant. Products the store files as one
 * (a collection's colours and lengths) are listed once, by the member that came back last, so they can't fill it.
 */
export function justRestocked(products: readonly Product[], now: number, max = MAX_RESTOCKED): RecentRestock[] {
  const latest = new Map<string, RecentRestock>();
  for (const product of products) {
    for (const variant of product.variants) {
      const last = variant.restocks?.at(-1);
      if (variant.status !== 'Available' || !last || last.ended_at) {
        continue;
      }
      const at = Date.parse(last.at);
      if (!(at > now - RESTOCK_WINDOW && at <= now)) {
        continue;
      }
      const key = product.collection ? `${product.collection}/${product.group}` : `/${product.slug}`;
      const seen = latest.get(key);
      if (!seen || at > Date.parse(seen.at)) {
        latest.set(key, { product, variant, at: last.at });
      }
    }
  }
  return [...latest.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, max);
}
