import type { Variant } from '../api/types';
import { onSale } from '../lib/format';
import { Badge } from './ui/Badge';

/** Marks a variant's price as a sale price, for places without room for the regular price; nothing when it isn't one. */
export function SaleBadge({ variant }: { variant: Pick<Variant, 'price_cents' | 'regular_price_cents'> }) {
  // Not red, which beside a price means it can't be bought.
  return onSale(variant) ? <Badge tone="warn">On sale</Badge> : null;
}
