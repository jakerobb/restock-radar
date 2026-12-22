import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCan, useHistory, useProductSpecs, useProducts } from '../api/queries';
import { PUBLIC } from '../api/site';
import { AlertsButton } from './alerts/AlertsButton';
import { Alternatives } from './Alternatives';
import { CategoryPin } from './CategoryPin';
import type { Derived, Port, Product, SpecEntry, SpecOverride } from '../api/types';
import { isComparable } from '../lib/alternatives';
import { MAX_COMPARE, productRef } from '../lib/compare';
import { counterpart } from '../lib/convertPlan';
import { formatRelative } from '../lib/format';
import { useNow } from '../hooks/useNow';
import { indexHistory } from '../lib/history';
import { powerLabel } from '../lib/power';
import { REGIONS, regionName } from '../lib/region';
import { FLAG_METRICS, formatSpeed, metricInfo } from '../lib/requirements';
import { summarizeVariants } from '../lib/status';
import { useHistoryDays } from '../hooks/useHistoryDays';
import { useComparison } from '../hooks/useComparison';
import { useRegion } from '../hooks/useRegion';
import { ProductCard } from './ProductCard';
import { AddFact, EntryEditor, OverrideHistory, RemoveOverrideButton } from './OverrideEditor';
import { Flag } from './RegionPicker';
import { RegionBanner } from './RegionBanner';
import { RefreshButton } from './RefreshButton';
import { SpecsExpectation } from './SpecsExpectation';
import { HistoryRangePicker } from './HistoryRangePicker';
import { Badge } from './ui/Badge';
import { Card } from './ui/Card';
import { Notice } from './ui/Notice';
import { Page, PageMessage } from './ui/Page';

const ORIGIN_LABEL: Record<string, string> = { override: 'Overridden', added: 'Added' };

function portText(p: Port): string {
  const poe = p.poe_class
    ? ` · ${p.poe_class}${p.poe_direction ? ` ${p.poe_direction}` : ''}${p.poe_inferred ? ' (inferred)' : ''}${p.poe_watts ? `, ${p.poe_watts} W` : ''}`
    : '';
  const speeds = p.speeds_mbps.length > 1 ? ` (${p.speeds_mbps.map(formatSpeed).join(' / ')})` : '';
  return `${p.count} × ${p.label}${speeds}${poe}`;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="py-1.5">
      <dt className="hint">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function DerivedSummary({ d }: { d: Derived }) {
  const flagged = (changed: boolean) =>
    changed ? (
      <Badge tone="warn" className="ml-2">
        overridden
      </Badge>
    ) : null;
  const hasDims = d.known.dims && d.dims.max_mm > 0;
  // A fact the specs don't state gets no row, and with no rows there is no card.
  if (
    !d.known.ports &&
    !d.known.rack &&
    !hasDims &&
    [d.poe_budget, d.radios, d.power, d.metrics].every((l) => l.length === 0)
  ) {
    return null;
  }
  return (
    <Card title="At a glance" titleClassName="mb-1 text-lg">
      <dl className="divide-y divide-line">
        {d.known.ports && (
          <Fact label="Ports">
            {d.ports.length > 0 ? (
              <ul>
                {d.ports.map((p, i) => (
                  <li key={i}>{portText(p)}</li>
                ))}
              </ul>
            ) : (
              'none'
            )}
            {flagged(d.overridden.ports)}
          </Fact>
        )}
        {d.poe_budget.length > 0 && (
          <Fact label="PoE budget">
            <ul>
              {d.poe_budget.map((s, i) => (
                <li key={i} className={s.selected ? 'font-medium' : 'text-muted'}>
                  {s.watts} W{s.name ? ` — ${s.name}` : ''}
                  {s.selected && d.poe_budget.length > 1 && ' (used for sorting)'}
                </li>
              ))}
            </ul>
            {flagged(d.overridden.poe_budget)}
          </Fact>
        )}
        {d.radios.length > 0 && (
          <Fact label="Radios">
            <ul>
              {d.radios.map((r, i) => (
                <li key={i}>
                  {r.band}
                  {[
                    r.streams !== null && `${r.streams} streams`,
                    r.tx_power_dbm !== null && `${r.tx_power_dbm} dBm TX`,
                    r.antenna_gain_dbi !== null && `${r.antenna_gain_dbi} dBi`,
                  ]
                    .filter(Boolean)
                    .map((t) => ` · ${t}`)}
                </li>
              ))}
            </ul>
            {flagged(d.overridden.radios)}
          </Fact>
        )}
        {d.power.length > 0 && (
          <Fact label="Powered by">
            <ul>
              {d.power.map((p, i) => (
                <li key={i}>
                  <span className="font-medium">{powerLabel(p)}</span>
                  {p.detail !== powerLabel(p) && <span className="text-muted"> · {p.detail}</span>}
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {d.known.rack && (
          <Fact label="Rack">
            {d.rack.mountable ? `Rack-mount${d.rack.units ? `, ${d.rack.units}U` : ''}` : 'Not rack-mount'}
            {flagged(d.overridden.rack)}
          </Fact>
        )}
        {hasDims && (
          <Fact label="Dimensions">
            {`${d.dims.min_mm} × ${d.dims.mid_mm} × ${d.dims.max_mm} mm${d.dims.label ? ` (${d.dims.label})` : ''}`}
            {flagged(d.overridden.dims)}
          </Fact>
        )}
        {d.metrics.length > 0 && (
          <Fact label="Numbers">
            <ul>
              {d.metrics.map((m) => {
                const over = d.overridden.metrics.find((o) => o.name === m.name);
                return (
                  <li key={m.name}>
                    {FLAG_METRICS[m.name] ?? metricInfo(m.name)?.label ?? m.name}:{' '}
                    {FLAG_METRICS[m.name]
                      ? m.value > 0
                        ? 'yes'
                        : 'no'
                      : `${m.at_least ? '≥ ' : ''}${m.value}${m.unit ? ` ${m.unit}` : ''}`}
                    {over && (
                      <Badge tone="warn" className="ml-2">
                        overridden
                        {over.published
                          ? `, published ${over.published.value}${over.published.unit ? ` ${over.published.unit}` : ''}`
                          : ', not published'}
                      </Badge>
                    )}
                  </li>
                );
              })}
            </ul>
          </Fact>
        )}
      </dl>
    </Card>
  );
}

/** The effective specification, grouped by section, with overrides shown beside what the store published. */
function SpecTable({
  specs,
  region,
  slug,
  overrides,
  canEdit,
}: {
  specs: SpecEntry[];
  region: string;
  slug: string;
  overrides: SpecOverride[];
  canEdit: boolean;
}) {
  const sections = useMemo(() => {
    const out = new Map<string, SpecEntry[]>();
    // The grid overview repeats entries of the other sections.
    for (const s of specs.filter((e) => e.section_type !== 'Overview')) {
      out.set(s.section, [...(out.get(s.section) ?? []), s]);
    }
    return [...out];
  }, [specs]);
  if (sections.length === 0) {
    return <p className="text-muted">No specification has been collected for this product yet.</p>;
  }
  return (
    <div className="space-y-4">
      {sections.map(([section, entries]) => (
        <Card key={section} title={section} titleLevel={3} titleClassName="mb-1">
          <dl className="divide-y divide-line text-sm">
            {entries.map((e, i) =>
              e.kind === 'group' ? (
                <dt key={i} className="pt-2 pb-1 font-medium">
                  {e.label}
                </dt>
              ) : (
                <div
                  key={i}
                  className={`grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 py-1.5 ${e.parent_id ? 'pl-4' : ''}`}
                >
                  <dt className="text-muted">{e.label}</dt>
                  <dd className="whitespace-pre-line">
                    {e.kind === 'flag' ? (e.value === 'true' ? 'Yes' : 'No') : e.value}
                    {ORIGIN_LABEL[e.origin] && (
                      <Badge tone="warn" className="ml-2">
                        {ORIGIN_LABEL[e.origin]}
                        {e.stale ? ', published value changed' : ''}
                      </Badge>
                    )}
                    {e.published_value !== undefined && (
                      <span className="mt-0.5 block text-xs text-muted">Published: {e.published_value}</span>
                    )}
                    {e.note && <span className="mt-0.5 block text-xs text-muted">{e.note}</span>}
                    {canEdit && (
                      <EntryEditor
                        region={region}
                        slug={slug}
                        entry={e}
                        group={entries.find((g) => g.kind === 'group' && g.feature_id === e.parent_id)?.label ?? ''}
                        override={overrides.find((o) => o.id === e.override_id)}
                      />
                    )}
                  </dd>
                </div>
              ),
            )}
          </dl>
        </Card>
      ))}
    </div>
  );
}

/** The stores that sell a product, each with its listing there. */
function listings(product: Product, products: Product[], regions: string[]): Product[] {
  return regions.flatMap((r) => (r === product.region ? product : (counterpart(product, r, products) ?? [])));
}

/**
 * The listing to show for a product the picked store doesn't sell: that of the first store that does,
 * in the order REGIONS names them, so it doesn't matter which store's page the visitor came from.
 */
function standIn(product: Product, products: Product[], regions: string[]): Product {
  const order = Object.keys(REGIONS);
  const rank = (p: Product) => (order.includes(p.region) ? order.indexOf(p.region) : order.length);
  return listings(product, products, regions).sort((a, b) => rank(a) - rank(b))[0] ?? product;
}

/** Links to the stores that do sell a product the picked one doesn't, each as good as picking it from the dropdown. */
function AvailableRegions({
  product,
  products,
  regions,
  onChoose,
}: {
  product: Product;
  products: Product[];
  regions: string[];
  onChoose: (region: string) => void;
}) {
  return (
    <>
      {' '}
      It is available in the following regions:
      <ul className="mt-2 space-y-1">
        {listings(product, products, regions).map((p) => {
          const { label, tone } = summarizeVariants(p.variants);
          return (
            <li key={p.region} className="flex flex-wrap items-center gap-2">
              <Link
                to="/p/$region/$slug"
                params={{ region: p.region, slug: p.slug }}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                    return;
                  }
                  e.preventDefault();
                  onChoose(p.region);
                }}
                className="inline-flex items-center gap-2 underline"
              >
                <Flag region={p.region} />
                {regionName(p.region)}
              </Link>
              {p.region === product.region && <span>(shown below)</span>}
              {/* Ringed, as a warning badge is the same yellow as the banner. */}
              <Badge tone={tone} className="ring-1 ring-current/30">
                {label}
              </Badge>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** Says the product shown is from another store than the one picked, and links to the picked store's version when there is one. */
function ProductRegionBanner({
  product,
  chosen,
  products,
  regions,
  onChoose,
}: {
  product: Product;
  chosen: string;
  products: Product[];
  regions: string[];
  onChoose: (region: string) => void;
}) {
  const there = counterpart(product, chosen, products);
  return (
    <RegionBanner
      actions={
        there && (
          <Link
            to="/p/$region/$slug"
            params={{ region: there.region, slug: there.slug }}
            className="inline-flex items-center rounded-lg bg-accent px-3 py-1 text-sm font-medium text-on-accent hover:opacity-90"
          >
            View in {regionName(chosen)}
          </Link>
        )
      }
    >
      This is the {regionName(product.region)} store's listing, but your region is set to {regionName(chosen)}.
      {!there && (
        <>
          {` It is not available in ${regionName(chosen)}.`}
          <AvailableRegions product={product} products={products} regions={regions} onChoose={onChoose} />
        </>
      )}
    </RegionBanner>
  );
}

/** Adds the product to the comparison being put together, beside what is already there, and goes to it. */
function CompareWith({ product, products }: { product: Product; products: Product[] }) {
  const { refs, setRefs } = useComparison();
  const ref = productRef(product);
  // A slot made in another region already shows this product here.
  const there = refs.some((r) => {
    const source = products.find((p) => productRef(p) === r);
    return r === ref || (source !== undefined && counterpart(source, product.region, products) === product);
  });
  const full = !there && refs.length >= MAX_COMPARE;
  return (
    <Link
      to="/compare"
      onClick={() => !there && !full && setRefs([...refs, ref])}
      className="text-sm text-muted underline underline-offset-2 hover:text-ink"
    >
      {full ? `Comparison is full (${MAX_COMPARE})` : 'Compare with…'}
    </Link>
  );
}

export default function ProductPage() {
  const { region, slug } = useParams({ strict: false }) as { region: string; slug: string };
  const { data: productData, isPending } = useProducts();
  const specs = useProductSpecs(region, slug);
  const [days, setDays] = useHistoryDays();
  const history = useHistory(days);

  const product: Product | undefined = productData?.products.find((p) => p.region === region && p.slug === slug);
  const now = useNow();
  const index = useMemo(() => (history.data ? indexHistory(history.data, now) : undefined), [history.data, now]);
  const canEdit = useCan('overrides:write');
  const canRefresh = useCan('products:refresh');
  const { region: chosen, setRegion } = useRegion();
  const navigate = useNavigate();
  const lastChosen = useRef<string | undefined>(undefined);
  // The product whose Correct buttons are showing, so that moving to another one hides them.
  const [correctingProduct, setCorrectingProduct] = useState<string>();
  const correcting = canEdit && correctingProduct === `${region}/${slug}`;

  // Changing the store region jumps to the same product there, if it's sold there.
  useEffect(() => {
    if (!productData) {
      return;
    }
    const before = lastChosen.current;
    lastChosen.current = chosen;
    if (before === undefined || before === chosen || chosen === region) {
      return;
    }
    const here = productData.products.find((p) => p.region === region && p.slug === slug);
    const there = here
      ? counterpart(here, chosen, productData.products)
      : productData.products.find((p) => p.region === chosen && p.slug === slug);
    if (there) {
      void navigate({ to: '/p/$region/$slug', params: { region: chosen, slug: there.slug } });
    }
  }, [chosen, productData, region, slug, navigate]);

  // When the picked store doesn't sell it, moves to the one listing that stands in for it.
  useEffect(() => {
    if (!productData || !product || chosen === product.region || counterpart(product, chosen, productData.products)) {
      return;
    }
    const shown = standIn(product, productData.products, productData.regions);
    if (shown.region !== product.region) {
      void navigate({ to: '/p/$region/$slug', params: { region: shown.region, slug: shown.slug }, replace: true });
    }
  }, [chosen, product, productData, navigate]);

  if (isPending || (specs.isPending && !product)) {
    return (
      <Page title="Product" width="4xl">
        <PageMessage>Loading…</PageMessage>
      </Page>
    );
  }
  if (!product && specs.isError) {
    return (
      <Page title="Product" width="4xl">
        <Notice tone="bad" className="mt-4">
          We aren't tracking a product called{' '}
          <code>
            {region}/{slug}
          </code>
          .{' '}
          <Link to="/find" className="underline">
            Find one
          </Link>
        </Notice>
      </Page>
    );
  }

  const title = product?.title ?? specs.data?.title ?? slug;
  return (
    <Page title={title} showTitle>
      {product && productData && chosen !== region && (
        <ProductRegionBanner
          product={product}
          chosen={chosen}
          products={productData.products}
          regions={productData.regions}
          onChoose={setRegion}
        />
      )}
      <div className="mt-4 space-y-5">
        {product && (
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="flex flex-wrap items-center gap-3">
                {PUBLIC && <AlertsButton product={product} />}
                {canRefresh && <RefreshButton region={region} slug={slug} />}
                <CompareWith product={product} products={productData?.products ?? []} />
              </div>
              <HistoryRangePicker days={days} onChange={setDays} />
            </div>
            <ProductCard
              product={product}
              showRegion={(productData?.regions.length ?? 0) > 1}
              history={index}
              regionRestocks={productData?.region_restocks?.[region]}
              onPage
            />
            <div className="mt-2 space-y-1">
              <SpecsExpectation region={region} slug={slug} />
              <CategoryPin region={region} category={product.category} />
            </div>
          </div>
        )}
        {/* The card above takes the width there is; what is read below it keeps to a reading width. */}
        <div className="max-w-4xl space-y-5">
          {specs.data?.derived && <DerivedSummary d={specs.data.derived} />}
          {product && productData && isComparable(product, specs.data?.derived) && (
            <Alternatives key={`${region}/${slug}`} product={product} products={productData.products} />
          )}
          {specs.data && specs.data.overrides.length > 0 && (
            <Card title="Corrections to the published specification" titleClassName="mb-1 text-lg">
              <ul className="mt-1 space-y-2 text-sm">
                {specs.data.overrides.map((o) => (
                  <li key={o.id}>
                    <strong>{o.label}</strong>: {o.action === 'hide' ? 'hidden' : o.value}
                    {o.stale && (
                      <Badge tone="warn" className="ml-2">
                        published value changed
                      </Badge>
                    )}
                    {canEdit && <RemoveOverrideButton region={region} slug={slug} id={o.id} label={o.label} />}
                    {(o.reason || o.source_url) && (
                      <span className="block text-muted">
                        {o.reason}
                        {o.source_url && (
                          <>
                            {' '}
                            <a
                              href={o.source_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-accent underline"
                            >
                              source
                            </a>
                          </>
                        )}
                      </span>
                    )}
                    {canEdit && o.updated_by && o.updated_at && (
                      <span className="block text-xs text-muted">
                        {o.created_by && o.created_by !== o.updated_by
                          ? `Made by ${o.created_by}, last changed by ${o.updated_by}`
                          : `By ${o.updated_by}`}
                        , {formatRelative(o.updated_at)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <section aria-label="Specification">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h2 className="text-lg font-semibold">Specification</h2>
              {canEdit && specs.data && (
                <button
                  type="button"
                  onClick={() => setCorrectingProduct(correcting ? undefined : `${region}/${slug}`)}
                  className="cursor-pointer text-sm text-accent underline-offset-2 hover:underline"
                >
                  {correcting ? 'Done making corrections' : 'Make corrections'}
                </button>
              )}
            </div>
            {specs.isError ? (
              <Notice tone="bad">Couldn't load the specification.</Notice>
            ) : (
              <SpecTable
                specs={specs.data?.specs ?? []}
                region={region}
                slug={slug}
                overrides={specs.data?.overrides ?? []}
                canEdit={correcting}
              />
            )}
          </section>
          {correcting && specs.data && (
            <AddFact
              region={region}
              slug={slug}
              sections={[
                ...new Set(specs.data.specs.filter((e) => e.section_type !== 'Overview').map((e) => e.section)),
              ]}
            />
          )}
          {canEdit && <OverrideHistory region={region} slug={slug} />}
        </div>
      </div>
    </Page>
  );
}
