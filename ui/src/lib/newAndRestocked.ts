import type { Product, Variant } from '../api/types';
import { defaultVariant } from './plan';

const DAY = 24 * 60 * 60_000;

/** How far back being found new, or coming back into stock, counts as just now. */
export const RECENT_WINDOW = 7 * DAY;
/** The most listed. */
export const MAX_LISTED = 8;

export interface RecentEntry {
  product: Product;
  /** For a restock, the variant that came back most recently; for a new product, the one whose price it shows. */
  variant: Variant;
  /** When it happened. */
  at: string;
  /** What happened at `at`: found new to the store, or back in stock. */
  kind: 'new' | 'back';
  /** Whether the product was found new within the window, even if what happened last is a restock. */
  isNew: boolean;
}

/**
 * Products found new to the store (`new_at`) or back in stock in the last week, the latest first, each at whichever of
 * the two happened last. A new product is listed whether it is in stock or not; a restock only while it lasts: a
 * variant counts while the restock it is in hasn't ended. Products the store files as one (a collection's colours and
 * lengths) are listed once, by the member with the latest news, so they can't fill it.
 */
export function newAndRestocked(products: readonly Product[], now: number, max = MAX_LISTED): RecentEntry[] {
  const recent = (iso: string | undefined) => {
    const at = iso ? Date.parse(iso) : NaN;
    return at > now - RECENT_WINDOW && at <= now;
  };
  const latest = new Map<string, RecentEntry>();
  for (const product of products) {
    const isNew = recent(product.new_at);
    const candidates: RecentEntry[] = [];
    const shown = defaultVariant(product);
    if (isNew && shown) {
      candidates.push({ product, variant: shown, at: product.new_at!, kind: 'new', isNew });
    }
    for (const variant of product.variants) {
      const last = variant.restocks?.at(-1);
      if (variant.status === 'Available' && last && !last.ended_at && recent(last.at)) {
        candidates.push({ product, variant, at: last.at, kind: 'back', isNew });
      }
    }
    const key = product.collection ? `${product.collection}/${product.group}` : `/${product.slug}`;
    for (const entry of candidates) {
      const seen = latest.get(key);
      if (!seen || Date.parse(entry.at) > Date.parse(seen.at)) {
        latest.set(key, entry);
      }
    }
  }
  return [...latest.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, max);
}
