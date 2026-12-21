import type { PriceDrop, Product, Variant } from '../api/types';
import { totalCents } from './format';
import { defaultVariant } from './plan';

const DAY = 24 * 60 * 60_000;

/** How far back the news goes. */
export const NEWS_WINDOW = 7 * DAY;
/** The most the home page lists. */
export const MAX_WHATS_NEW = 8;

/** The kinds of news ("back" is any arrival in stock, a launch included), in the order they are offered as filters. */
export const NEWS_KINDS = ['new', 'back', 'sale', 'drop', 'preorder'] as const;
export type NewsKind = (typeof NEWS_KINDS)[number];

/** What each kind is called: as a filter, and as the badge on an item. */
export const KIND_LABELS: Record<NewsKind, { filter: string; badge: string }> = {
  new: { filter: 'New products', badge: 'New' },
  back: { filter: 'In stock', badge: 'Back in stock' },
  sale: { filter: 'Sales', badge: 'Sale' },
  drop: { filter: 'Price drops', badge: 'Price drop' },
  preorder: { filter: 'Pre-orders', badge: 'Pre-orders open' },
};

export interface NewsItem {
  product: Product;
  /** The variant it happened to; for a new product, the one whose price it shows. */
  variant: Variant;
  kind: NewsKind;
  /** When it happened. */
  at: string;
  /** For a sale or price drop, the prices before and after. */
  drop?: PriceDrop;
  /** Whether it still holds: still in stock, the price no higher, still taking pre-orders. A new product always is. */
  current: boolean;
  /** For an arrival in stock, whether the variant went on sale then rather than coming back. */
  launched?: boolean;
  /** When it stopped holding, if that is known (a restock's end). */
  endedAt?: string;
  /** Whether the product was found new within the window, whatever this item is. */
  productIsNew: boolean;
}

/** Products the store files as one (a collection's colours and lengths) share a key, so they count once. */
const keyOf = (p: Product) => (p.collection ? `${p.region}/${p.collection}/${p.group}` : `${p.region}//${p.slug}`);

/**
 * Everything that happened in the last week, the latest first: products found new to the store, restocks, sales and
 * price drops, and pre-orders opening. Each product (or store collection) has one item of each kind at most, its latest,
 * which says whether it still holds.
 */
export function news(products: readonly Product[], now: number): NewsItem[] {
  const recent = (iso: string | undefined): iso is string => {
    const at = iso ? Date.parse(iso) : NaN;
    return at > now - NEWS_WINDOW && at <= now;
  };
  const latest = new Map<string, NewsItem>();
  const offer = (item: NewsItem) => {
    const key = `${keyOf(item.product)}#${item.kind}`;
    const seen = latest.get(key);
    if (!seen || Date.parse(item.at) > Date.parse(seen.at)) {
      latest.set(key, item);
    }
  };
  for (const product of products) {
    const productIsNew = recent(product.new_at);
    const shown = defaultVariant(product);
    if (productIsNew && shown) {
      offer({ product, variant: shown, kind: 'new', at: product.new_at!, current: true, productIsNew });
    }
    for (const variant of product.variants) {
      const restock = variant.restocks?.at(-1);
      if (restock && recent(restock.at)) {
        offer({
          product,
          variant,
          kind: 'back',
          at: restock.at,
          current: !restock.ended_at && variant.status === 'Available',
          endedAt: restock.ended_at,
          launched: restock.launch,
          productIsNew,
        });
      }
      const drop = variant.price_drops?.at(-1);
      if (drop && recent(drop.at)) {
        const price = totalCents(variant);
        offer({
          product,
          variant,
          kind: drop.sale ? 'sale' : 'drop',
          at: drop.at,
          drop,
          current: price !== null && price <= drop.to_cents,
          productIsNew,
        });
      }
      const opened = variant.preorders_opened?.at(-1);
      if (recent(opened)) {
        offer({
          product,
          variant,
          kind: 'preorder',
          at: opened,
          current: variant.status === 'PreOrderRegister',
          productIsNew,
        });
      }
    }
  }
  return [...latest.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/**
 * For the home page: the latest news that still holds, one item per product (or store collection), its latest.
 */
export function whatsNew(products: readonly Product[], now: number, max = MAX_WHATS_NEW): NewsItem[] {
  const seen = new Set<string>();
  const out: NewsItem[] = [];
  for (const item of news(products, now)) {
    const key = keyOf(item.product);
    if (item.current && !seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out.slice(0, max);
}
