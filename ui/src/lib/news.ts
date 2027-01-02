import type { PriceChange, Product, Variant } from '../api/types';
import { totalCents } from './format';
import { defaultVariant } from './plan';

const DAY = 24 * 60 * 60_000;

/** How far back the Events page goes. The server sends price changes and pre-order openings for as long (newsLookback). */
export const EVENTS_WINDOW = 30 * DAY;
/** How far back the home page's "What's new" goes. */
export const WHATS_NEW_WINDOW = 7 * DAY;
/** How long a product is marked new after it was found. */
const NEW_FOR = 7 * DAY;
/** The most the home page lists. */
export const MAX_WHATS_NEW = 8;

/** The kinds of news ("back" is any arrival in stock, a launch included), in the order they are offered as filters. */
export const NEWS_KINDS = ['new', 'back', 'sale', 'drop', 'increase', 'preorder'] as const;
export type NewsKind = (typeof NEWS_KINDS)[number];

/** What each kind is called: as a filter, and as the badge on an item. */
export const KIND_LABELS: Record<NewsKind, { filter: string; badge: string }> = {
  new: { filter: 'New products', badge: 'New' },
  back: { filter: 'In stock', badge: 'Back in stock' },
  sale: { filter: 'Sales', badge: 'Sale' },
  drop: { filter: 'Price drops', badge: 'Price drop' },
  increase: { filter: 'Price increases', badge: 'Price increase' },
  preorder: { filter: 'Pre-orders', badge: 'Pre-orders open' },
};

export interface NewsItem {
  product: Product;
  /** The variant it happened to; for a new product, the one whose price it shows. */
  variant: Variant;
  kind: NewsKind;
  /** When it happened. */
  at: string;
  /** For a sale, price drop or price increase, the prices before and after. */
  change?: PriceChange;
  /**
   * Whether it still holds: still in stock, the price no higher (for an increase, no lower), still taking pre-orders. A
   * new product always is.
   */
  current: boolean;
  /**
   * Whether nothing is left of it: sold out again, pre-orders closed, the price back to what it was or higher (for an
   * increase, or lower). A price change only partly undone is neither this nor current.
   */
  over: boolean;
  /** For an arrival in stock, whether the variant went on sale then rather than coming back. */
  launched?: boolean;
  /** When it stopped holding, if that is known (a restock's end). */
  endedAt?: string;
  /** What a restock ended in ("SoldOut", ...). */
  endedStatus?: string;
  /** Whether the product was found new within the last week, whatever this item is. */
  productIsNew: boolean;
}

/** Products the store files as one (a collection's colours and lengths) share a key, so they count once. */
const keyOf = (p: Product) => (p.collection ? `${p.region}/${p.collection}/${p.group}` : `${p.region}//${p.slug}`);

/**
 * Everything that happened in the last `window` ms, the latest first: products found new to the store, restocks, sales
 * and price changes, and pre-orders opening, each saying whether it still holds. When several variants of a product (or
 * products of a store collection) did the same thing at the same moment, as when one read of the store finds them all
 * back, that is one item, shown by one it still holds for if there is any.
 */
export function news(products: readonly Product[], now: number, window: number): NewsItem[] {
  const within = (iso: string | undefined, ms: number): iso is string => {
    const at = iso ? Date.parse(iso) : NaN;
    return at > now - ms && at <= now;
  };
  const items = new Map<string, NewsItem>();
  const holds = (item: NewsItem) => (item.current ? 2 : item.over ? 0 : 1);
  // An item that isn't current is over, unless it says otherwise.
  const offer = (offered: Omit<NewsItem, 'over'> & { over?: boolean }) => {
    const item: NewsItem = { ...offered, over: offered.over ?? !offered.current };
    const key = `${keyOf(item.product)}#${item.kind}#${Date.parse(item.at)}`;
    const had = items.get(key);
    if (within(item.at, window) && (!had || holds(item) > holds(had))) {
      items.set(key, item);
    }
  };
  for (const product of products) {
    const productIsNew = within(product.new_at, NEW_FOR);
    const shown = defaultVariant(product);
    if (product.new_at && shown) {
      offer({ product, variant: shown, kind: 'new', at: product.new_at, current: true, productIsNew });
    }
    for (const variant of product.variants) {
      for (const restock of variant.restocks ?? []) {
        offer({
          product,
          variant,
          kind: 'back',
          at: restock.at,
          current: restock === variant.restocks?.at(-1) && !restock.ended_at && variant.status === 'Available',
          endedAt: restock.ended_at,
          endedStatus: restock.ended_status,
          launched: restock.launch,
          productIsNew,
        });
      }
      const price = totalCents(variant);
      for (const drop of variant.price_drops ?? []) {
        offer({
          product,
          variant,
          kind: drop.sale ? 'sale' : 'drop',
          at: drop.at,
          change: drop,
          current: price !== null && price <= drop.to_cents,
          over: price === null || price >= drop.from_cents,
          productIsNew,
        });
      }
      for (const increase of variant.price_increases ?? []) {
        offer({
          product,
          variant,
          kind: 'increase',
          at: increase.at,
          change: increase,
          current: price !== null && price >= increase.to_cents,
          over: price === null || price <= increase.from_cents,
          productIsNew,
        });
      }
      for (const opened of variant.preorders_opened ?? []) {
        offer({
          product,
          variant,
          kind: 'preorder',
          at: opened,
          current: opened === variant.preorders_opened?.at(-1) && variant.status === 'PreOrderRegister',
          productIsNew,
        });
      }
    }
  }
  return [...items.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/**
 * For the home page: the week's news that still holds, the latest first, one item per product (or store collection).
 * Only the latest of each kind counts: a price that has gone back up since its last drop is no news, though it may
 * still be below what an earlier drop brought it to. Price increases are left to the Events page.
 */
export function whatsNew(products: readonly Product[], now: number, max = MAX_WHATS_NEW): NewsItem[] {
  const seenKinds = new Set<string>();
  const seen = new Set<string>();
  const out: NewsItem[] = [];
  for (const item of news(products, now, WHATS_NEW_WINDOW)) {
    if (item.kind === 'increase') {
      continue;
    }
    const key = keyOf(item.product);
    const kindKey = `${key}#${item.kind}`;
    if (seenKinds.has(kindKey)) {
      continue;
    }
    seenKinds.add(kindKey);
    if (item.current && !seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out.slice(0, max);
}
