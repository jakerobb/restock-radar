import type { ReactNode } from 'react';
import type { Restock, Variant } from '../api/types';
import { useNow } from '../hooks/useNow';
import { availabilityNotes, variantName } from '../lib/status';
import { stockSummary } from '../lib/stockSummary';
import { PriceTag } from './PriceTag';
import { RelativeTime } from './RelativeTime';
import { StatusBadge } from './StatusBadge';

interface VariantRowProps {
  variant: Variant;
  /** Whether the table has a column for the variant's name. */
  named?: boolean;
  /** The page the variant's name links to. */
  href?: string;
  /** Shown in a full-width row directly beneath this one. */
  chart?: ReactNode;
  /** The region's recent restocks, for how long restocks there usually last. */
  regionRestocks?: readonly Restock[];
}

export function VariantRow({ variant, chart, href, named = true, regionRestocks = [] }: VariantRowProps) {
  const { title, sku } = variantName(variant);
  const now = useNow();
  const notes = availabilityNotes(variant, now);
  // Worked out as of now, not when the data was read: on the published site that may be a while ago.
  const stock = stockSummary(now, Date.parse(variant.first_seen), variant.restocks ?? [], regionRestocks);
  return (
    <>
      <tr className="border-t border-line align-baseline">
        {named && (
          <td className="py-1.5 pr-2">
            {href ? (
              <a className="text-accent underline-offset-2 hover:underline" href={href}>
                {title}
              </a>
            ) : (
              title
            )}
            {sku && <div className="text-xs text-muted">{sku}</div>}
          </td>
        )}
        <td className="py-1.5 pr-2">
          <StatusBadge status={variant.status} />
          {variant.restock_eta && <span className="ml-1.5 text-xs text-muted">restock {variant.restock_eta}</span>}
          {notes.length > 0 && <div className="text-xs text-muted">{notes.join(' · ')}</div>}
        </td>
        <td className="py-1.5 text-right">
          <PriceTag variant={variant} />
        </td>
        <td className="hidden py-1.5 pl-2 text-right text-muted sm:table-cell">
          {variant.last_change && `${variant.last_change} `}
          <RelativeTime iso={variant.last_changed} />
          {variant.last_change_context && <div className="text-xs">{variant.last_change_context}</div>}
          {stock && <div className="text-xs">{stock}</div>}
        </td>
      </tr>
      {chart && (
        <tr>
          <td colSpan={named ? 4 : 3} className="pt-0.5 pb-2">
            {chart}
          </td>
        </tr>
      )}
    </>
  );
}
