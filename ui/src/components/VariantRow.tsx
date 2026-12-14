import type { ReactNode } from 'react'
import type { Variant } from '../api/types'
import { variantName } from '../lib/status'
import { PriceTag } from './PriceTag'
import { RelativeTime } from './RelativeTime'
import { StatusBadge } from './StatusBadge'

interface VariantRowProps {
  variant: Variant
  /** Whether the table has a column for the variant's name. */
  named?: boolean
  /** The page the variant's name links to. */
  href?: string
  /** Shown in a full-width row directly beneath this one. */
  chart?: ReactNode
}

export function VariantRow({ variant, chart, href, named = true }: VariantRowProps) {
  const { title, sku } = variantName(variant)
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
        </td>
        <td className="py-1.5 text-right">
          <PriceTag variant={variant} />
        </td>
        <td className="hidden py-1.5 pl-2 text-right text-muted sm:table-cell">
          {variant.last_change && `${variant.last_change} `}
          <RelativeTime iso={variant.last_changed} />
          {variant.last_change_context && <div className="text-xs">{variant.last_change_context}</div>}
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
  )
}
