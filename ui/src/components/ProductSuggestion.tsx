import type { Product } from '../api/types';
import { typeOf } from '../lib/filter';
import { formatPrice, totalCents } from '../lib/format';
import { defaultVariant } from '../lib/plan';
import { Badge } from './ui/Badge';

/**
 * A product as every search box's list of matches shows it: its name, its type (and `note`, such as how many a plan
 * has), the price of its cheapest variant in stock (else its cheapest), and whether any variant is in stock. It goes
 * inside an option drawn with `suggestionClasses`, which lays its two halves out across the row.
 */
export function ProductSuggestion({ product, note }: { product: Product; note?: string }) {
  const variant = defaultVariant(product);
  const cents = variant ? totalCents(variant) : null;
  const inStock = product.variants.some((v) => v.status === 'Available');
  return (
    <>
      <span className="min-w-0">
        <span className="line-clamp-2">{product.title}</span>
        <span className="block text-xs text-muted">{[typeOf(product), note].filter(Boolean).join(' · ')}</span>
      </span>
      <span className="flex shrink-0 items-baseline gap-2">
        {cents !== null && <span className="tabular-nums">{formatPrice(cents, variant!.currency)}</span>}
        <Badge tone={inStock ? 'ok' : 'bad'}>{inStock ? 'In stock' : 'Not in stock'}</Badge>
      </span>
    </>
  );
}
