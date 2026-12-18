import type { Product, Restock, Variant } from '../api/types';
import type { HistoryIndex } from '../lib/history';
import { summarizeVariants } from '../lib/status';
import { AddToPlan } from './AddToPlan';
import { HistoryLegend } from './HistoryLegend';
import { VariantHistoryChart } from './VariantHistoryChart';
import { VariantTable } from './VariantTable';
import { Badge } from './ui/Badge';
import { Card } from './ui/Card';

interface ProductCardProps {
  product: Product;
  /** Label the region, which is only worth saying when there's more than one. */
  showRegion: boolean;
  /** The price and stock history; the charts are left out until it's loaded. */
  history?: HistoryIndex;
  /** The card is on the product's own page, so a link to that page is no use. */
  onPage?: boolean;
  /** The region's recent restocks, for how long restocks there usually last. */
  regionRestocks?: readonly Restock[];
}

/** One product: its name and overall stock, with every variant beneath it. */
export function ProductCard({ product, showRegion, history, onPage = false, regionRestocks }: ProductCardProps) {
  const { label, tone } = summarizeVariants(product.variants);
  const pageOf = (slug: string) => `/p/${encodeURIComponent(product.region)}/${encodeURIComponent(slug)}`;
  // A merged group has no page of its own: each member has its own specification,
  // so its variants link to their member's page instead of the title.
  const merged = product.id.startsWith('collection:');
  const detailsHref = !onPage && !merged ? pageOf(product.slug) : undefined;
  const variantHref = !onPage && merged ? (v: Variant) => (v.slug ? pageOf(v.slug) : undefined) : undefined;
  return (
    <Card
      aria-label={product.title}
      title={
        <>
          {/* With no details page to go to, the title is plain text: the Store link is right there. */}
          {detailsHref ? (
            <a className="text-accent underline-offset-2 hover:underline" href={detailsHref}>
              {product.title}
            </a>
          ) : (
            product.title
          )}
          {/* With one variant its row says the same. */}
          {product.variants.length > 1 && <Badge tone={tone}>{label}</Badge>}
          {showRegion && <span className="text-sm font-normal text-muted">{product.region}</span>}
        </>
      }
      titleClassName="mb-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-lg"
      aside={
        <div className="flex items-baseline gap-3 text-sm">
          <AddToPlan product={product} />
          <a
            className="inline-flex items-center gap-1 text-accent underline-offset-2 hover:underline"
            href={product.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Store
            <ExternalLinkIcon />
          </a>
          {product.techspecs_url && (
            <a
              className="inline-flex items-center gap-1 text-accent underline-offset-2 hover:underline"
              href={product.techspecs_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              Tech specs
              <ExternalLinkIcon />
            </a>
          )}
        </div>
      }
    >
      {history && (
        <div className="mb-1">
          <HistoryLegend days={history.days} />
        </div>
      )}
      <VariantTable
        variants={product.variants}
        hrefFor={variantHref}
        regionRestocks={regionRestocks}
        chartFor={
          history && ((variant) => <VariantHistoryChart product={product} variant={variant} history={history} />)
        }
      />
    </Card>
  );
}

/** The square with an arrow leaving its upper-right corner: the link leaves this site. */
function ExternalLinkIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="size-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
    </svg>
  );
}
