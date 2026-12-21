import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useDerived } from '../api/queries';
import type { Product } from '../api/types';
import { findAlternatives, type Alternative, type Difference } from '../lib/alternatives';
import { buildCatalog, summarizePrice } from '../lib/catalog';
import { formatPrice } from '../lib/format';
import { SaleBadge } from './SaleBadge';
import { Card } from './ui/Card';

/** How many are listed before asking for the rest. */
const SHOWN = 4;

const differs = (d: Difference) => `${d.label}: ${d.value}${d.than === null ? '' : `, not ${d.than}`}`;

function AlternativeRow({ alternative }: { alternative: Alternative }) {
  const { row, centsMore, differences } = alternative;
  const { product, price } = row;
  return (
    <li className="flex items-baseline justify-between gap-4 py-2">
      <div className="min-w-0">
        <Link
          to="/p/$region/$slug"
          params={{ region: product.region, slug: product.slug }}
          className="font-medium underline underline-offset-2"
        >
          {product.title}
        </Link>
        <p className="text-sm text-muted">
          {differences.length > 0 ? differences.map(differs).join(' · ') : 'No difference in the specs compared'}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5 tabular-nums">
        <span className="font-semibold">{formatPrice(price.cents, price.currency)}</span>
        {centsMore !== null && centsMore !== 0 && (
          <span className="text-xs text-muted">
            {formatPrice(Math.abs(centsMore), price.currency)} {centsMore < 0 ? 'less' : 'more'}
          </span>
        )}
        {price.variant && <SaleBadge variant={price.variant} />}
      </div>
    </li>
  );
}

/**
 * What could be bought now in place of the product: what costs less with similar specs, or, when it can't be bought,
 * anything similar in stock. Each says where its main numbers differ. Nothing is shown when there is none.
 */
export function Alternatives({ product, products }: { product: Product; products: Product[] }) {
  const { data: derived } = useDerived();
  const [all, setAll] = useState(false);
  const found = useMemo(() => {
    if (!derived) {
      return [];
    }
    const rows = buildCatalog(
      products.filter((p) => p.region === product.region),
      derived,
    );
    const row = rows.find((r) => r.product.slug === product.slug);
    return row ? findAlternatives(row, rows) : [];
  }, [derived, product, products]);
  if (found.length === 0) {
    return null;
  }
  const inStock = summarizePrice(product).stock === 'in';
  return (
    <Card title="Alternatives" titleClassName="mb-1 text-lg">
      <p className="hint">
        {inStock ? 'In stock for less, with similar specs.' : 'In stock now, with similar specs.'} Only the main specs
        are compared, so check the rest.
      </p>
      <ul className="divide-y divide-line">
        {(all ? found : found.slice(0, SHOWN)).map((a) => (
          <AlternativeRow key={a.row.product.slug} alternative={a} />
        ))}
      </ul>
      {!all && found.length > SHOWN && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="cursor-pointer text-sm text-accent underline-offset-2 hover:underline"
        >
          Show {found.length - SHOWN} more
        </button>
      )}
    </Card>
  );
}
