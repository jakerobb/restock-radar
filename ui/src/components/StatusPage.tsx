import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useCan, useDerived, usePinCategory, useSetSpecsNotExpected, useSpecsGaps, useStatus } from '../api/queries';
import { PUBLIC } from '../api/site';
import type { Presence, StatusCategory, StatusRegion, StatusResponse, StatusWatches } from '../api/types';
import { baseSlug } from '../lib/convertPlan';
import { cn } from '../lib/cn';
import { formatBytes, formatExact } from '../lib/format';
import { regionName } from '../lib/region';
import { statusInfo } from '../lib/status';
import { AddProductDialog } from './AddProductDialog';
import { RelativeTime } from './RelativeTime';
import { SpecOverridesTab } from './SpecOverridesTab';
import { ToolsTab } from './ToolsTab';
import { Card } from './ui/Card';
import { Tabs } from './ui/Tabs';
import { Page } from './ui/Page';
import { LoadState } from './ui/LoadState';

const nf = new Intl.NumberFormat();

/** "physical-security-nvr" -> "physical security nvr". */
const categoryName = (id: string) => id.replaceAll('-', ' ');

function Stat({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div>
      <dt className="hint">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{children}</dd>
      {hint && <dd className="text-xs text-muted">{hint}</dd>}
    </div>
  );
}

function Time({ iso }: { iso: string | null }) {
  if (!iso) {
    return <span className="text-muted">never</span>;
  }
  return (
    <>
      <time dateTime={iso}>{formatExact(iso)}</time>
      <span className="hint block font-normal">
        <RelativeTime iso={iso} />
      </span>
    </>
  );
}

/** "5 minutes", "1 hour": how often something is read. */
export function every(seconds: number): string {
  if (seconds % 3600 === 0) {
    return seconds === 3600 ? '1 hour' : `${seconds / 3600} hours`;
  }
  if (seconds % 60 === 0) {
    return seconds === 60 ? '1 minute' : `${seconds / 60} minutes`;
  }
  return `${seconds} seconds`;
}

/** What each region holds and how fresh it is, judged against how often that region is read. */
function RegionsCard({ regions }: { regions: StatusRegion[] }) {
  const sum = (pick: (r: StatusRegion) => number) => regions.reduce((n, r) => n + pick(r), 0);
  // The newest of the newest checks, and the stalest of the stalest; null when no region has been checked.
  const extreme = (pick: (r: StatusRegion) => string | null, newest: boolean): string | null =>
    regions
      .map(pick)
      .filter((t): t is string => t !== null)
      .sort((a, b) => Date.parse(newest ? b : a) - Date.parse(newest ? a : b))[0] ?? null;
  const lastCheck = extreme((r) => r.last_check, true);
  const oldestCheck = extreme((r) => r.oldest_check, false);
  const overdue = sum((r) => r.overdue_variants);
  return (
    <Card title="Regions" className="overflow-x-auto sm:col-span-2">
      <table className="data-table flush mt-2 min-w-max">
        <thead>
          <tr>
            <th>Region</th>
            <th className="text-right">Products</th>
            <th className="text-right">Variants</th>
            <th className="text-right">In stock</th>
            <th className="text-right">Categories</th>
            <th>Read every</th>
            <th>Newest check</th>
            <th>Stalest check</th>
          </tr>
        </thead>
        <tbody>
          {regions.map((r) => (
            <tr key={r.region} className="border-b border-line align-top">
              <th scope="row" className="text-left font-medium">
                {regionName(r.region)}
              </th>
              <td className="num">{nf.format(r.products)}</td>
              <td className="num">{nf.format(r.variants)}</td>
              <td className="num">{nf.format(r.in_stock)}</td>
              <td className="num">{nf.format(r.categories)}</td>
              <td className="whitespace-nowrap">{every(r.read_every_seconds)}</td>
              <td className="whitespace-nowrap">
                {r.last_check ? <RelativeTime iso={r.last_check} /> : <span className="text-muted">never</span>}
              </td>
              <td className="whitespace-nowrap">
                {r.oldest_check ? <RelativeTime iso={r.oldest_check} /> : <span className="text-muted">never</span>}
                {r.overdue_variants > 0 && (
                  <span className="block text-bad">
                    {nf.format(r.overdue_variants)} overdue (over {every(r.overdue_after_seconds)})
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-line align-top font-semibold">
            <th scope="row" className="text-left">
              Total
            </th>
            <td className="num">{nf.format(sum((r) => r.products))}</td>
            <td className="num">{nf.format(sum((r) => r.variants))}</td>
            <td className="num">{nf.format(sum((r) => r.in_stock))}</td>
            <td className="num">{nf.format(sum((r) => r.categories))}</td>
            <td />
            <td className="font-normal whitespace-nowrap">
              {lastCheck ? <RelativeTime iso={lastCheck} /> : <span className="text-muted">never</span>}
            </td>
            <td className="font-normal whitespace-nowrap">
              {oldestCheck ? <RelativeTime iso={oldestCheck} /> : <span className="text-muted">never</span>}
              {overdue > 0 && <span className="block font-semibold text-bad">{nf.format(overdue)} overdue</span>}
            </td>
          </tr>
        </tfoot>
      </table>
      <p className="mt-2 text-xs text-muted">
        A variant is overdue when it has gone unchecked for three of its region's read intervals. A product the store
        has dropped from a region can stay overdue for good.
      </p>
    </Card>
  );
}

/** How many watches public subscribers have, and how many are new, by region with the most watched first. */
function WatchesCard({ watches }: { watches: StatusWatches }) {
  const rows = watches.by_region
    .map((r) => ({ ...r, name: r.region === null ? 'Any or several' : regionName(r.region) }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return (
    <Card title="Watches">
      <dl className="mt-2 grid grid-cols-2 gap-3">
        <Stat label="Total">{nf.format(watches.total)}</Stat>
        <Stat label="New, 24 hours">{nf.format(watches.new_24h)}</Stat>
      </dl>
      {rows.length > 0 && (
        <table className="data-table flush mt-3">
          <thead>
            <tr>
              <th>Region</th>
              <th className="text-right">Watches</th>
              <th className="text-right">New, 24 hours</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.region ?? ''} className="border-b border-line">
                <th scope="row" className="text-left font-medium">
                  {r.name}
                </th>
                <td className="num">{nf.format(r.total)}</td>
                <td className="num">{nf.format(r.new_24h)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-2 text-xs text-muted">
        Product alerts, watched plans and new-product alerts, paused ones included.
      </p>
    </Card>
  );
}

/** A with/without split as a bar, so coverage reads at a glance. */
function PresenceCard({
  title,
  data,
  withLabel,
  withoutLabel,
  notCheckedLabel,
}: {
  title: string;
  data: Presence;
  withLabel: string;
  withoutLabel: string;
  notCheckedLabel: string;
}) {
  const total = data.with + data.without;
  const pct = total === 0 ? 0 : Math.round((data.with / total) * 100);
  return (
    <Card title={title}>
      <div
        className="my-3 h-2 overflow-hidden rounded-full bg-line"
        role="meter"
        aria-label={`${title}: ${pct}% ${withLabel}`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={data.with}
      >
        <div className="h-full bg-current" style={{ width: `${pct}%` }} />
      </div>
      <dl className="grid grid-cols-2 gap-3">
        <Stat label={withLabel}>{nf.format(data.with)}</Stat>
        <Stat
          label={withoutLabel}
          hint={data.not_checked > 0 ? `${nf.format(data.not_checked)} ${notCheckedLabel}` : undefined}
        >
          {nf.format(data.without)}
        </Stat>
      </dl>
    </Card>
  );
}

/** A row of toggle buttons choosing which region's products a list shows, or all of them. */
function RegionFilter({
  regions,
  total,
  region,
  onChange,
}: {
  regions: { id: string; count: number }[];
  total: number;
  region: string | null;
  onChange: (region: string | null) => void;
}) {
  const options = [
    { id: null, label: 'All regions', count: total },
    ...regions.map((r) => ({ id: r.id, label: regionName(r.id), count: r.count })),
  ];
  return (
    <div role="group" aria-label="Region" className="mt-3 flex items-center gap-2 text-sm">
      <span className="text-muted">Region:</span>
      <div className="inline-flex max-w-full overflow-x-auto rounded-lg border border-line">
        {options.map((o) => (
          <button
            key={o.id ?? 'all'}
            type="button"
            aria-pressed={o.id === region}
            onClick={() => onChange(o.id)}
            className={cn(
              'shrink-0 cursor-pointer whitespace-nowrap border-l border-line px-3 py-1 first:border-l-0',
              'focus-ring-inset',
              o.id === region ? 'bg-accent font-medium text-on-accent' : 'bg-surface text-ink hover:bg-canvas',
            )}
          >
            {o.label} <span className={o.id === region ? '' : 'text-muted'}>{nf.format(o.count)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The products the store has been read for that have no usable tech specs (the store published none, or nothing the
 * checks can read), those marked as having none to expect listed after the rest. Across all regions a product is one
 * row naming its regions; a region picked shows only what that region's store has. Those are either products that
 * have none (a cable) or ones whose specs are still to come (newly announced), which is why an editor decides which.
 * Marking one marks it in every region.
 */
function NoSpecsCard() {
  const { data } = useSpecsGaps();
  const canEdit = useCan('overrides:write');
  const { mark, unmark } = useSetSpecsNotExpected();
  const [picked, setPicked] = useState<string | null>(null);
  if (!data) {
    return null;
  }
  const read = data.products.filter((g) => g.fetched_at !== null);
  const perRegion = new Map<string, number>();
  for (const g of read) {
    perRegion.set(g.region, (perRegion.get(g.region) ?? 0) + 1);
  }
  const regions = [...perRegion]
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => regionName(a.id).localeCompare(regionName(b.id)));
  // A region that has dropped out of the list falls back to all of them.
  const region = picked !== null && perRegion.has(picked) ? picked : null;
  const rows = new Map<
    string,
    {
      slug: string;
      title: string;
      regions: { region: string; slug: string }[];
      notExpected: boolean;
      published: boolean;
    }
  >();
  for (const g of read) {
    if (region !== null && g.region !== region) {
      continue;
    }
    const key = baseSlug(g.slug);
    const row = rows.get(key) ?? {
      slug: key,
      title: g.title,
      regions: [],
      notExpected: g.not_expected,
      published: g.published,
    };
    row.regions.push({ region: g.region, slug: g.slug });
    rows.set(key, row);
  }
  const list = [...rows.values()];
  if (read.length === 0) {
    return <p className="py-4 text-muted">No products are missing tech specs.</p>;
  }
  const open = list.filter((r) => !r.notExpected);
  const notExpected = list.filter((r) => r.notExpected);
  const error = mark.error ?? unmark.error;
  const item = (r: (typeof list)[number]) => (
    <li key={r.slug} className="flex items-center justify-between gap-x-3 border-b border-line py-1.5">
      <span className="min-w-0">
        <Link to="/p/$region/$slug" params={r.regions[0]!} className="underline underline-offset-2">
          {r.title}
        </Link>{' '}
        <span className="hint">
          {region === null && `${r.regions.map((x) => regionName(x.region)).join(', ')} · `}
          {r.published ? 'specs published, nothing usable' : 'none published'}
        </span>
      </span>
      {canEdit && (
        <button
          type="button"
          className="shrink-0 cursor-pointer whitespace-nowrap text-sm underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={mark.isPending || unmark.isPending}
          onClick={() => (r.notExpected ? unmark.mutate(r.slug) : mark.mutate({ slug: r.slug }))}
        >
          {r.notExpected ? 'Expect specs again' : 'None expected'}
        </button>
      )}
    </li>
  );
  return (
    <Card title="Products with no usable tech specs">
      {regions.length > 1 && (
        <RegionFilter
          regions={regions}
          total={new Set(read.map((g) => baseSlug(g.slug))).size}
          region={region}
          onChange={setPicked}
        />
      )}
      <p className="hint mt-2">
        {region !== null && `In ${regionName(region)}, `}
        {open.length === 0 ? (
          <>{region === null ? 'All' : 'all'} are marked as ‘none expected’; nothing to see here.</>
        ) : (
          <>
            {nf.format(open.length)} of {nf.format(list.length)} {list.length === 1 ? 'product is' : 'products are'}{' '}
            still expected to get specs. Plans holding one of those are called unsure.
          </>
        )}
      </p>
      {error && (
        <p role="alert" className="mt-1 text-sm text-bad">
          {error.message}
        </p>
      )}
      {open.length > 0 && (
        <ul className="mt-2" aria-label="Specs expected">
          {open.map(item)}
        </ul>
      )}
      {notExpected.length > 0 && (
        <>
          <h3 className="mt-4 font-semibold">None expected</h3>
          <ul className="mt-1" aria-label="None expected">
            {notExpected.map(item)}
          </ul>
        </>
      )}
    </Card>
  );
}

/**
 * What the parsers noticed in the products' tech specs and couldn't read, or read in two ways that disagree (an
 * injector whose name and output rating give different PoE classes). Nothing is lost when one appears: the product
 * is derived from whatever could be read. They are here for whoever keeps the parsers and the overrides.
 */
function IssuesCard() {
  const { data } = useDerived();
  const rows = (data ?? [])
    .filter((d) => d.issues.length > 0)
    .sort((a, b) => a.title.localeCompare(b.title) || a.region.localeCompare(b.region));
  if (rows.length === 0) {
    return <p className="py-4 text-muted">No parser issues.</p>;
  }
  const total = rows.reduce((n, d) => n + d.issues.length, 0);
  return (
    <Card title="Specs the parsers couldn't read or had doubts about">
      <p className="hint mt-1">
        {nf.format(total)} {total === 1 ? 'issue' : 'issues'} in {nf.format(rows.length)}{' '}
        {rows.length === 1 ? 'product' : 'products'}. The checks use what could be read; a correction or a parser fix
        clears one.
      </p>
      <ul className="mt-2">
        {rows.map((d) => (
          <li key={`${d.region}/${d.slug}`} className="border-b border-line py-1.5">
            <Link
              to="/p/$region/$slug"
              params={{ region: d.region, slug: d.slug }}
              className="underline underline-offset-2"
            >
              {d.title}
            </Link>{' '}
            <span className="hint">{regionName(d.region)}</span>
            <ul className="mt-0.5 text-sm">
              {d.issues.map((i, k) => (
                <li key={k}>
                  <span className="text-muted">{i.area}</span>
                  {i.label && <span className="text-muted"> · {i.label}</span>}: {i.problem}
                  {i.value && <span className="text-muted"> (“{i.value}”)</span>}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const ALL_TABS = [
  { id: 'stats', label: 'Stats' },
  { id: 'no-specs', label: 'Products without tech specs' },
  { id: 'issues', label: 'Parser issues' },
  { id: 'overrides', label: 'Spec overrides' },
  { id: 'tools', label: 'Tools' },
] as const;
type TabId = (typeof ALL_TABS)[number]['id'];

/** The public site leaves out the overrides: their notes and sources are private, and nothing can be changed there. */
const TABS = PUBLIC ? ALL_TABS.filter((t) => t.id !== 'overrides') : ALL_TABS;

function StatusContent({ s }: { s: StatusResponse }) {
  const [tab, setTab] = useState<TabId>('stats');
  // Everything on the Tools tab needs a permission, so it's there only for those who have it.
  const canBackUp = useCan('backups:write');
  const tabs = canBackUp ? TABS : TABS.filter((t) => t.id !== 'tools');
  return (
    <Tabs label="Status sections" tabs={tabs} selected={tab} onSelect={setTab} className="mt-4" panelClassName="mt-4">
      {tab === 'stats' && <StatsTab s={s} />}
      {tab === 'no-specs' && <NoSpecsCard />}
      {tab === 'issues' && <IssuesCard />}
      {tab === 'overrides' && <SpecOverridesTab />}
      {tab === 'tools' && canBackUp && <ToolsTab />}
    </Tabs>
  );
}

function StatsTab({ s }: { s: StatusResponse }) {
  const canAdd = useCan('watchlist:write');
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const regions = Object.entries(s.regions).sort(([a], [b]) => a.localeCompare(b));
  const multiRegion = regions.length > 1 || new Set(s.categories.map((c) => c.region)).size > 1;
  const variantStatuses = Object.entries(s.variants_by_status).sort(([, a], [, b]) => b - a);

  return (
    // grid-cols-1 keeps a phone's one column to the screen's width; without it, the widest card sets it.
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Card aria-label="Overview" className="sm:col-span-2">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Tracked products">{nf.format(s.products)}</Stat>
          <Stat label="Variants">{nf.format(s.variants)}</Stat>
          <Stat label="Last synced" hint={tz ? `Shown in ${tz}` : undefined}>
            <Time iso={s.last_sync} />
          </Stat>
          <Stat label="Last poll pass" hint="Since the server started">
            <Time iso={s.last_poll} />
          </Stat>
        </dl>
      </Card>

      {s.by_region.length > 1 && <RegionsCard regions={s.by_region} />}

      <PresenceCard
        title="Tech specs collected"
        data={s.specs}
        withLabel="With specs"
        withoutLabel="Without specs"
        notCheckedLabel="not fetched yet"
      />
      <PresenceCard
        title="techspecs.ui.com page"
        data={s.techspecs_url}
        withLabel="With URL"
        withoutLabel="Without URL"
        notCheckedLabel="not checked yet"
      />

      <Card title="Variants by stock status">
        <ul className="mt-2">
          {variantStatuses.map(([status, n]) => (
            <li key={status} className="flex justify-between border-b border-line py-1.5">
              <span>{statusInfo(status).label}</span>
              <span className="font-semibold tabular-nums">{nf.format(n)}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Freshness">
        <dl className="mt-2 grid grid-cols-2 gap-3">
          <Stat label="Stalest variant check">
            <Time iso={s.oldest_check} />
          </Stat>
          <Stat label="Product pages unread" hint="Not yet read from their own page">
            {nf.format(s.never_detailed)}
          </Stat>
        </dl>
      </Card>

      <Card title="Activity">
        <dl className="mt-2 grid grid-cols-2 gap-3">
          <Stat label="Changes, 24 hours">{nf.format(s.events_24h)}</Stat>
          <Stat label="Changes, 7 days">{nf.format(s.events_7d)}</Stat>
          <Stat label="Waiting for push matching">{nf.format(s.pending_events)}</Stat>
        </dl>
        <p className="hint mt-2">
          Latest change: {s.latest_event ? <RelativeTime iso={s.latest_event} /> : 'none yet'}
        </p>
      </Card>

      {s.watches && <WatchesCard watches={s.watches} />}

      <Card title="Catalog" aside={canAdd && <AddProductDialog regions={s.by_region.map((r) => r.region)} />}>
        <dl className="mt-2 grid grid-cols-2 gap-3">
          <Stat label="Watched from config">{nf.format(s.watched_from_config)}</Stat>
          <Stat label="Watched from the UI">{nf.format(s.watched_from_ui)}</Stat>
          <Stat label="Waiting for first check">{nf.format(s.pending_items)}</Stat>
          {s.db_bytes !== null && <Stat label="Database size">{formatBytes(s.db_bytes)}</Stat>}
        </dl>
        {regions.length > 0 && (
          <p className="hint mt-2">Regions: {regions.map(([id, n]) => `${id} (${nf.format(n)})`).join(', ')}</p>
        )}
      </Card>

      <CategoriesCard categories={s.categories} uncategorized={s.uncategorized} multiRegion={multiRegion} />
    </div>
  );
}

/**
 * The categories whose product lists have been read, each with how many products it holds; a region picked shows
 * only that region's. Pinning one has the server read its page every minute between cycles, as it does the pages of
 * products likely to restock soon, for demand those rules can't see coming.
 */
function CategoriesCard({
  categories: all,
  uncategorized,
  multiRegion,
}: {
  categories: StatusCategory[];
  uncategorized: number;
  multiRegion: boolean;
}) {
  const canPin = useCan('categories:pin');
  const pin = usePinCategory();
  const [picked, setPicked] = useState<string | null>(null);
  const perRegion = new Map<string, number>();
  for (const c of all) {
    perRegion.set(c.region, (perRegion.get(c.region) ?? 0) + 1);
  }
  const regions = [...perRegion]
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => regionName(a.id).localeCompare(regionName(b.id)));
  // A region that has dropped out of the list falls back to all of them.
  const region = picked !== null && perRegion.has(picked) ? picked : null;
  const categories = region === null ? all : all.filter((c) => c.region === region);
  // Which region a category is in only needs saying when more than one is shown.
  const showRegion = multiRegion && region === null;
  const pinned = categories.filter((c) => c.pinned);
  return (
    <Card
      aria-label="Categories"
      className="sm:col-span-2"
      title={
        <>
          Enrolled categories <span className="font-normal text-muted">({categories.length})</span>
        </>
      }
    >
      {regions.length > 1 && <RegionFilter regions={regions} total={all.length} region={region} onChange={setPicked} />}
      {(canPin || pinned.length > 0) && (
        <p className="hint mt-1">
          A pinned category's page is read every minute between cycles, as are the pages of products that sold out
          within a day or whose restock date has come.
          {pinned.length > 0 &&
            ` Pinned: ${pinned.map((c) => categoryName(c.id) + (showRegion ? ` (${c.region})` : '')).join(', ')}.`}
        </p>
      )}
      {pin.error && (
        <p role="alert" className="mt-1 text-sm text-bad">
          {pin.error.message}
        </p>
      )}
      {categories.length === 0 ? (
        <p className="mt-2 text-muted">No categories enrolled yet.</p>
      ) : (
        <ul className="mt-2 columns-1 gap-8 sm:columns-2">
          {categories.map((c) => (
            <li
              key={`${c.region}/${c.id}`}
              className="flex break-inside-avoid items-center justify-between gap-3 border-b border-line py-1.5"
            >
              <span>
                {categoryName(c.id)}
                {showRegion && <span className="text-muted"> · {c.region}</span>}
                {c.pinned && !canPin && <span className="hint"> · pinned</span>}
              </span>
              <span className="flex items-center gap-3">
                {canPin && (
                  <button
                    type="button"
                    aria-pressed={c.pinned}
                    aria-label={`${c.pinned ? 'Unpin' : 'Pin'} ${categoryName(c.id)}${showRegion ? ` in ${c.region}` : ''}`}
                    className={cn(
                      'cursor-pointer text-sm underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
                      c.pinned ? 'font-semibold' : 'text-muted',
                    )}
                    disabled={pin.isPending}
                    onClick={() => pin.mutate({ region: c.region, id: c.id, pinned: !c.pinned })}
                  >
                    {c.pinned ? 'Pinned' : 'Pin'}
                  </button>
                )}
                <span className="font-semibold tabular-nums">{nf.format(c.products)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {uncategorized > 0 && (
        <p className="hint mt-2">
          {nf.format(uncategorized)} {uncategorized === 1 ? 'product has' : 'products have'} no known category yet.
        </p>
      )}
    </Card>
  );
}

export default function StatusPage() {
  const status = useStatus();
  const { data } = status;
  return (
    <Page title="Status" width="6xl">
      <LoadState queries={[status]} what="the status" className="mt-4" />
      {data && <StatusContent s={data} />}
    </Page>
  );
}
