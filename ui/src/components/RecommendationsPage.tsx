import { Link, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import Markdown from 'react-markdown';
import { useProducts } from '../api/queries';
import type { Product } from '../api/types';
import recommendations from '../data/recommendations.json';
import { usePlan } from '../hooks/usePlan';
import { useRegion } from '../hooks/useRegion';
import { cn } from '../lib/cn';
import { baseSku, counterpart } from '../lib/convertPlan';
import { formatPrice, totalCents } from '../lib/format';
import { defaultVariant, lineFor, lineKey } from '../lib/plan';
import { scenarioCode } from '../lib/powering';
import {
  LISTS,
  validateRecommendationsSearch,
  type ListId,
  type Recommendation,
  type Recommendations,
} from '../lib/recommendations';
import { regionName } from '../lib/region';
import { PageTitle } from './PageTitle';
import { PriceTag } from './PriceTag';
import { StatusBadge } from './StatusBadge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Notice } from './ui/Notice';

const SETS: Recommendations = recommendations;

/** The product a store sells under a US slug, if it has it. */
function find(slug: string, region: string, products: Product[]): Product | undefined {
  const here = products.find((p) => p.region === region && p.slug === slug);
  if (here) {
    return here;
  }
  const us = products.find((p) => p.region === 'us' && p.slug === slug);
  return us && counterpart(us, region, products);
}

/**
 * The product with only the variant asked for, preferring the one made for its region (Europe's store lists EU and UK
 * plugs); undefined when it has no such variant.
 */
function only(product: Product, sku: string): Product | undefined {
  const matches = product.variants.filter((v) => baseSku(v.sku).toLowerCase() === sku.toLowerCase());
  const local = matches.filter((v) => v.sku.toLowerCase().endsWith(`-${product.region}`));
  const variant = defaultVariant({ ...product, variants: local.length > 0 ? local : matches });
  return variant && { ...product, variants: [variant] };
}

/** What to call an item its region's store doesn't sell: the names another store has for it, the US one first. */
function elsewhere(slug: string, sku: string | undefined, products: Product[]): { title: string; variant?: string } {
  const listed = products
    .filter((p) => p.slug === slug)
    .sort((a, b) => Number(b.region === 'us') - Number(a.region === 'us'));
  const product = (sku ? listed.map((p) => only(p, sku)).find((p) => p !== undefined) : listed[0]) ?? listed[0];
  // The variant is named only when one was asked for; the SKU stands in where no store lists it.
  return {
    title: product?.title ?? slug,
    variant: sku && ((product && only(product, sku)?.variants[0]?.title) || sku),
  };
}

function RecommendationCard({
  recommendation,
  products,
  region,
}: {
  recommendation: Recommendation;
  products: Product[];
  region: string;
}) {
  const { add, power, name } = usePlan();
  // The region it was added in: choosing another store offers different products, which haven't been added.
  const [addedIn, setAddedIn] = useState('');
  const rows = recommendation.items.map((item) => {
    const found = find(item.slug, region, products);
    const product = found && item.variant ? only(found, item.variant) : found;
    const variant = product && defaultVariant(product);
    const { title, variant: variantName } = product
      ? { title: product.title, variant: variant?.title }
      : elsewhere(item.slug, item.variant, products);
    return { ...item, product, variant, title, variantName };
  });
  const priced = rows.flatMap((r) =>
    r.variant && totalCents(r.variant) !== null
      ? [{ cents: totalCents(r.variant)! * r.qty, currency: r.variant.currency }]
      : [],
  );
  const planned = rows.map((r) => ({ ...r, line: r.product ? lineFor(r.product, r.qty) : null }));
  const lines = planned.flatMap((r) => r.line ?? []);
  const left = rows.length - priced.length;
  const addAll = () => {
    lines.forEach(add);
    // A switch is said to run on an adapter only when the adapter went in the plan with it.
    for (const { powers, line } of planned) {
      const powered = line && powers && planned.find((r) => r.slug === powers.slug)?.line;
      if (powered) {
        power(lineKey(powered), scenarioCode(powers.input), null, 0);
      }
    }
    setAddedIn(region);
  };

  return (
    <Card title={recommendation.title} titleClassName="text-lg">
      {/* The styles put back what the page's reset takes from the elements Markdown makes. */}
      <div className="mt-2 space-y-2 [&_a]:text-accent [&_a]:underline [&_a]:underline-offset-2 [&_code]:font-mono [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5">
        <Markdown>{recommendation.text.join('\n\n')}</Markdown>
      </div>
      <table className="mt-3 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-line text-left text-muted">
            <th className="py-1.5 pr-2 font-normal">Qty</th>
            <th className="px-2 py-1.5 font-normal">Product</th>
            <th className="px-2 py-1.5 font-normal">Status</th>
            <th className="py-1.5 pl-2 text-right font-normal">Price each</th>
          </tr>
        </thead>
        <tbody>
          {/* A product can be listed twice, for two of its variants, and a store may sell neither: the position tells them apart. */}
          {rows.map((r, i) => (
            <tr key={`${r.slug}:${i}`} className="border-b border-line align-top">
              <td className="py-1.5 pr-2 tabular-nums">{r.qty} ×</td>
              <td className="px-2 py-1.5">
                {r.product ? (
                  <Link
                    to="/p/$region/$slug"
                    params={{ region: r.product.region, slug: r.product.slug }}
                    className="font-medium text-accent underline-offset-2 hover:underline"
                  >
                    {r.title}
                  </Link>
                ) : (
                  <span className="font-medium">{r.title}</span>
                )}
                {r.variantName && <span className="block text-muted">{r.variantName}</span>}
              </td>
              <td className="px-2 py-1.5">
                {r.variant ? (
                  <StatusBadge status={r.variant.status} />
                ) : (
                  <span className="text-muted">Not in the {regionName(region)} store</span>
                )}
              </td>
              <td className="py-1.5 pl-2 text-right">
                {r.variant ? <PriceTag variant={r.variant} /> : <span className="text-muted">n/a</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button onClick={addAll} disabled={lines.length === 0} title={`Adds to “${name}”`}>
            Add to Plan
          </Button>
          <span role="status" className="text-sm text-muted">
            {addedIn === region && (
              <>
                Added to “{name}”.{' '}
                <Link to="/plan" className="text-accent underline underline-offset-2">
                  View plan
                </Link>
              </>
            )}
          </span>
        </div>
        {priced.length > 0 && (
          <p className="text-right">
            <span className="text-muted">Total </span>
            <span className="text-lg font-semibold tabular-nums">
              {formatPrice(
                priced.reduce((n, p) => n + p.cents, 0),
                priced[0]!.currency,
              )}
            </span>
            {left > 0 && (
              <span className="block text-sm text-muted">
                without {left === 1 ? 'the product' : `the ${left} products`} with no price
              </span>
            )}
          </p>
        )}
      </div>
    </Card>
  );
}

/** Chooses which list is shown. They are links, so a list can be bookmarked or sent to someone. */
function ListSelector({ chosen }: { chosen: ListId }) {
  return (
    <nav
      aria-label="Recommendations for"
      className="mt-3 inline-flex overflow-hidden rounded-lg border border-line md:mt-1"
    >
      {LISTS.map((l) => (
        <Link
          key={l.id}
          to="/recommendations"
          search={validateRecommendationsSearch({ list: l.id })}
          // The router marks the current link; without this it would count the first list's, which names none, as current on the others too.
          activeOptions={{ includeSearch: true, explicitUndefined: true }}
          className={cn(
            'border-l border-line px-4 py-1 text-sm first:border-l-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
            l.id === chosen ? 'bg-accent font-medium text-on-accent' : 'bg-surface text-ink hover:bg-canvas',
          )}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}

export default function RecommendationsPage() {
  const { data, isPending, isError, refetch } = useProducts();
  const { region } = useRegion();
  const list = validateRecommendationsSearch(useSearch({ strict: false })).list ?? LISTS[0].id;
  return (
    <main className="max-w-3xl px-4 pt-6 pb-12 md:pt-3">
      <PageTitle>Recommendations</PageTitle>
      <ListSelector chosen={list} />
      {isPending && <p className="py-8 text-center text-muted">Loading…</p>}
      {isError && !data && (
        <Notice tone="bad" className="mt-4">
          Couldn't load products.{' '}
          <button className="cursor-pointer underline" onClick={() => refetch()}>
            Retry
          </button>
        </Notice>
      )}
      {data && (
        <div className="mt-3 flex flex-col gap-4">
          {SETS[list].map((r) => (
            <RecommendationCard key={r.title} recommendation={r} products={data.products} region={region} />
          ))}
        </div>
      )}
    </main>
  );
}
