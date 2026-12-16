import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useCan, useDerived, usePinCategory, useSetSpecsNotExpected, useSpecsGaps, useStatus } from '../api/queries'
import { PUBLIC } from '../api/site'
import type { Presence, StatusCategory, StatusRegion, StatusResponse } from '../api/types'
import { baseSlug } from '../lib/convertPlan'
import { cn } from '../lib/cn'
import { formatExact } from '../lib/format'
import { regionName } from '../lib/region'
import { statusInfo } from '../lib/status'
import { AddProductDialog } from './AddProductDialog'
import { PageTitle } from './PageTitle'
import { RelativeTime } from './RelativeTime'
import { SpecOverridesTab } from './SpecOverridesTab'
import { Card } from './ui/Card'
import { Notice } from './ui/Notice'

const nf = new Intl.NumberFormat()

/** "physical-security-nvr" -> "physical security nvr". */
const categoryName = (id: string) => id.replaceAll('-', ' ')

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB']
  let value = n
  let i = -1
  do {
    value /= 1024
    i++
  } while (value >= 1024 && i < units.length - 1)
  return `${value.toFixed(1)} ${units[i]}`
}

function Stat({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{children}</dd>
      {hint && <dd className="text-xs text-muted">{hint}</dd>}
    </div>
  )
}

function Time({ iso }: { iso: string | null }) {
  if (!iso) return <span className="text-muted">never</span>
  return (
    <>
      <time dateTime={iso}>{formatExact(iso)}</time>
      <span className="block text-sm font-normal text-muted">
        <RelativeTime iso={iso} />
      </span>
    </>
  )
}

/** "5 minutes", "1 hour": how often something is read. */
export function every(seconds: number): string {
  if (seconds % 3600 === 0) return seconds === 3600 ? '1 hour' : `${seconds / 3600} hours`
  if (seconds % 60 === 0) return seconds === 60 ? '1 minute' : `${seconds / 60} minutes`
  return `${seconds} seconds`
}

/** What each region holds and how fresh it is, judged against how often that region is read. */
function RegionsCard({ regions }: { regions: StatusRegion[] }) {
  const sum = (pick: (r: StatusRegion) => number) => regions.reduce((n, r) => n + pick(r), 0)
  // The newest of the newest checks, and the stalest of the stalest; null when no region has been checked.
  const extreme = (pick: (r: StatusRegion) => string | null, newest: boolean): string | null =>
    regions.map(pick).filter((t): t is string => t !== null).sort((a, b) => Date.parse(newest ? b : a) - Date.parse(newest ? a : b))[0] ?? null
  const lastCheck = extreme((r) => r.last_check, true)
  const oldestCheck = extreme((r) => r.oldest_check, false)
  const overdue = sum((r) => r.overdue_variants)
  return (
    <Card aria-label="Regions" className="overflow-x-auto sm:col-span-2">
      <h2 className="font-semibold">Regions</h2>
      <table className="mt-2 w-full min-w-max border-collapse text-sm">
        <thead>
          <tr className="border-b border-line text-left text-muted">
            <th className="py-1.5 pr-3 font-normal">Region</th>
            <th className="px-3 py-1.5 text-right font-normal">Products</th>
            <th className="px-3 py-1.5 text-right font-normal">Variants</th>
            <th className="px-3 py-1.5 text-right font-normal">In stock</th>
            <th className="px-3 py-1.5 text-right font-normal">Categories</th>
            <th className="px-3 py-1.5 font-normal">Read every</th>
            <th className="px-3 py-1.5 font-normal">Newest check</th>
            <th className="py-1.5 pl-3 font-normal">Stalest check</th>
          </tr>
        </thead>
        <tbody>
          {regions.map((r) => (
            <tr key={r.region} className="border-b border-line align-top">
              <th scope="row" className="py-1.5 pr-3 text-left font-medium">
                {regionName(r.region)}
              </th>
              <td className="px-3 py-1.5 text-right tabular-nums">{nf.format(r.products)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{nf.format(r.variants)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{nf.format(r.in_stock)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{nf.format(r.categories)}</td>
              <td className="px-3 py-1.5 whitespace-nowrap">{every(r.read_every_seconds)}</td>
              <td className="px-3 py-1.5 whitespace-nowrap">{r.last_check ? <RelativeTime iso={r.last_check} /> : <span className="text-muted">never</span>}</td>
              <td className="py-1.5 pl-3 whitespace-nowrap">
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
            <th scope="row" className="py-1.5 pr-3 text-left">
              Total
            </th>
            <td className="px-3 py-1.5 text-right tabular-nums">{nf.format(sum((r) => r.products))}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{nf.format(sum((r) => r.variants))}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{nf.format(sum((r) => r.in_stock))}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{nf.format(sum((r) => r.categories))}</td>
            <td className="px-3 py-1.5" />
            <td className="px-3 py-1.5 font-normal whitespace-nowrap">{lastCheck ? <RelativeTime iso={lastCheck} /> : <span className="text-muted">never</span>}</td>
            <td className="py-1.5 pl-3 font-normal whitespace-nowrap">
              {oldestCheck ? <RelativeTime iso={oldestCheck} /> : <span className="text-muted">never</span>}
              {overdue > 0 && <span className="block font-semibold text-bad">{nf.format(overdue)} overdue</span>}
            </td>
          </tr>
        </tfoot>
      </table>
      <p className="mt-2 text-xs text-muted">A variant is overdue when it has gone unchecked for three of its region's read intervals. A product the store has dropped from a region can stay overdue for good.</p>
    </Card>
  )
}

/** A with/without split as a bar, so coverage reads at a glance. */
function PresenceCard({ title, data, withLabel, withoutLabel, notCheckedLabel }: {
  title: string
  data: Presence
  withLabel: string
  withoutLabel: string
  notCheckedLabel: string
}) {
  const total = data.with + data.without
  const pct = total === 0 ? 0 : Math.round((data.with / total) * 100)
  return (
    <Card aria-label={title}>
      <h2 className="font-semibold">{title}</h2>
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
        <Stat label={withoutLabel} hint={data.not_checked > 0 ? `${nf.format(data.not_checked)} ${notCheckedLabel}` : undefined}>
          {nf.format(data.without)}
        </Stat>
      </dl>
    </Card>
  )
}

/** A row of toggle buttons choosing which region's products a list shows, or all of them. */
function RegionFilter({ regions, total, region, onChange }: { regions: { id: string; count: number }[]; total: number; region: string | null; onChange: (region: string | null) => void }) {
  const options = [{ id: null, label: 'All regions', count: total }, ...regions.map((r) => ({ id: r.id, label: regionName(r.id), count: r.count }))]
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
              'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
              o.id === region ? 'bg-accent font-medium text-on-accent' : 'bg-surface text-ink hover:bg-canvas',
            )}
          >
            {o.label} <span className={o.id === region ? '' : 'text-muted'}>{nf.format(o.count)}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * The products the store has been read for that have no usable tech specs (the store published none, or nothing the
 * checks can read), those marked as having none to expect listed after the rest. Across all regions a product is one
 * row naming its regions; a region picked shows only what that region's store has. Those are either products that
 * have none (a cable) or ones whose specs are still to come (newly announced), which is why an editor decides which.
 * Marking one marks it in every region.
 */
function NoSpecsCard() {
  const { data } = useSpecsGaps()
  const canEdit = useCan('overrides:write')
  const { mark, unmark } = useSetSpecsNotExpected()
  const [picked, setPicked] = useState<string | null>(null)
  if (!data) return null
  const read = data.products.filter((g) => g.fetched_at !== null)
  const perRegion = new Map<string, number>()
  for (const g of read) perRegion.set(g.region, (perRegion.get(g.region) ?? 0) + 1)
  const regions = [...perRegion].map(([id, count]) => ({ id, count })).sort((a, b) => regionName(a.id).localeCompare(regionName(b.id)))
  // A region that has dropped out of the list falls back to all of them.
  const region = picked !== null && perRegion.has(picked) ? picked : null
  const rows = new Map<string, { slug: string; title: string; regions: { region: string; slug: string }[]; notExpected: boolean; published: boolean }>()
  for (const g of read) {
    if (region !== null && g.region !== region) continue
    const key = baseSlug(g.slug)
    const row = rows.get(key) ?? { slug: key, title: g.title, regions: [], notExpected: g.not_expected, published: g.published }
    row.regions.push({ region: g.region, slug: g.slug })
    rows.set(key, row)
  }
  const list = [...rows.values()]
  if (read.length === 0) return <p className="py-4 text-muted">No products are missing tech specs.</p>
  const open = list.filter((r) => !r.notExpected)
  const notExpected = list.filter((r) => r.notExpected)
  const error = mark.error ?? unmark.error
  const item = (r: (typeof list)[number]) => (
    <li key={r.slug} className="flex items-center justify-between gap-x-3 border-b border-line py-1.5">
      <span className="min-w-0">
        <Link to="/p/$region/$slug" params={r.regions[0]!} className="underline underline-offset-2">
          {r.title}
        </Link>{' '}
        <span className="text-sm text-muted">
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
  )
  return (
    <Card aria-label="Products with no tech specs">
      <h2 className="font-semibold">Products with no usable tech specs</h2>
      {regions.length > 1 && <RegionFilter regions={regions} total={new Set(read.map((g) => baseSlug(g.slug))).size} region={region} onChange={setPicked} />}
      <p className="mt-2 text-sm text-muted">
        {region !== null && `In ${regionName(region)}, `}
        {nf.format(open.length)} of {nf.format(list.length)} {list.length === 1 ? 'product is' : 'products are'} not marked as having none to expect. Plans holding an unmarked one are called unsure.
      </p>
      {error && <p role="alert" className="mt-1 text-sm text-bad">{error.message}</p>}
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
  )
}

/**
 * What the parsers noticed in the products' tech specs and couldn't read, or read in two ways that disagree (an
 * injector whose name and output rating give different PoE classes). Nothing is lost when one appears: the product
 * is derived from whatever could be read. They are here for whoever keeps the parsers and the overrides.
 */
function IssuesCard() {
  const { data } = useDerived()
  const rows = (data ?? []).filter((d) => d.issues.length > 0).sort((a, b) => a.title.localeCompare(b.title) || a.region.localeCompare(b.region))
  if (rows.length === 0) return <p className="py-4 text-muted">No parser issues.</p>
  const total = rows.reduce((n, d) => n + d.issues.length, 0)
  return (
    <Card aria-label="Spec issues">
      <h2 className="font-semibold">Specs the parsers couldn't read or had doubts about</h2>
      <p className="mt-1 text-sm text-muted">
        {nf.format(total)} {total === 1 ? 'issue' : 'issues'} in {nf.format(rows.length)} {rows.length === 1 ? 'product' : 'products'}. The checks use what could be read; a correction or a parser fix clears one.
      </p>
      <ul className="mt-2">
        {rows.map((d) => (
          <li key={`${d.region}/${d.slug}`} className="border-b border-line py-1.5">
            <Link to="/p/$region/$slug" params={{ region: d.region, slug: d.slug }} className="underline underline-offset-2">
              {d.title}
            </Link>{' '}
            <span className="text-sm text-muted">{regionName(d.region)}</span>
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
  )
}

const ALL_TABS = [
  { id: 'stats', label: 'Stats' },
  { id: 'no-specs', label: 'Products without tech specs' },
  { id: 'issues', label: 'Parser issues' },
  { id: 'overrides', label: 'Spec overrides' },
] as const
type TabId = (typeof ALL_TABS)[number]['id']

/** The public site leaves out the overrides: their notes and sources are private, and nothing can be changed there. */
const TABS = PUBLIC ? ALL_TABS.filter((t) => t.id !== 'overrides') : ALL_TABS

function StatusContent({ s }: { s: StatusResponse }) {
  const [tab, setTab] = useState<TabId>('stats')
  const move = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null
    if (next === null) return
    e.preventDefault()
    const t = TABS[(next + TABS.length) % TABS.length]!
    setTab(t.id)
    document.getElementById(`status-tab-${t.id}`)?.focus()
  }
  return (
    <>
      <div role="tablist" aria-label="Status sections" className="mt-4 flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--color-line)]">
        {TABS.map((t, i) => (
          <button
            key={t.id}
            id={`status-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-controls={`status-panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => move(e, i)}
            className={`shrink-0 cursor-pointer whitespace-nowrap border-b-2 px-3 py-2 ${tab === t.id ? 'border-current font-semibold' : 'border-transparent text-muted'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`status-panel-${tab}`} aria-labelledby={`status-tab-${tab}`} className="mt-4">
        {tab === 'stats' && <StatsTab s={s} />}
        {tab === 'no-specs' && <NoSpecsCard />}
        {tab === 'issues' && <IssuesCard />}
        {tab === 'overrides' && <SpecOverridesTab />}
      </div>
    </>
  )
}

function StatsTab({ s }: { s: StatusResponse }) {
  const canAdd = useCan('watchlist:write')
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const regions = Object.entries(s.regions).sort(([a], [b]) => a.localeCompare(b))
  const multiRegion = regions.length > 1 || new Set(s.categories.map((c) => c.region)).size > 1
  const variantStatuses = Object.entries(s.variants_by_status).sort(([, a], [, b]) => b - a)

  return (
    <div className="grid gap-4 sm:grid-cols-2">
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

      <PresenceCard title="Tech specs collected" data={s.specs} withLabel="With specs" withoutLabel="Without specs" notCheckedLabel="not fetched yet" />
      <PresenceCard
        title="techspecs.ui.com page"
        data={s.techspecs_url}
        withLabel="With URL"
        withoutLabel="Without URL"
        notCheckedLabel="not checked yet"
      />

      <Card aria-label="Stock">
        <h2 className="font-semibold">Variants by stock status</h2>
        <ul className="mt-2">
          {variantStatuses.map(([status, n]) => (
            <li key={status} className="flex justify-between border-b border-line py-1.5">
              <span>{statusInfo(status).label}</span>
              <span className="font-semibold tabular-nums">{nf.format(n)}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card aria-label="Freshness">
        <h2 className="font-semibold">Freshness</h2>
        <dl className="mt-2 grid grid-cols-2 gap-3">
          <Stat label="Stalest variant check">
            <Time iso={s.oldest_check} />
          </Stat>
          <Stat label="Product pages unread" hint="Not yet read from their own page">
            {nf.format(s.never_detailed)}
          </Stat>
        </dl>
      </Card>

      <Card aria-label="Activity">
        <h2 className="font-semibold">Activity</h2>
        <dl className="mt-2 grid grid-cols-2 gap-3">
          <Stat label="Changes, 24 hours">{nf.format(s.events_24h)}</Stat>
          <Stat label="Changes, 7 days">{nf.format(s.events_7d)}</Stat>
          <Stat label="Notifications pending">{nf.format(s.pending_events)}</Stat>
          <Stat label="Notifications failed">{nf.format(s.failed_events)}</Stat>
        </dl>
        <p className="mt-2 text-sm text-muted">Latest change: {s.latest_event ? <RelativeTime iso={s.latest_event} /> : 'none yet'}</p>
      </Card>

      <Card aria-label="Catalogue">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold">Catalogue</h2>
          {canAdd && <AddProductDialog regions={s.by_region.map((r) => r.region)} />}
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-3">
          <Stat label="Watched from config">{nf.format(s.watched_from_config)}</Stat>
          <Stat label="Watched from the UI">{nf.format(s.watched_from_ui)}</Stat>
          <Stat label="Waiting for first check">{nf.format(s.pending_items)}</Stat>
          {s.db_bytes !== null && <Stat label="Database size">{formatBytes(s.db_bytes)}</Stat>}
        </dl>
        {regions.length > 0 && (
          <p className="mt-2 text-sm text-muted">
            Regions: {regions.map(([id, n]) => `${id} (${nf.format(n)})`).join(', ')}
          </p>
        )}
      </Card>

      <CategoriesCard categories={s.categories} uncategorized={s.uncategorized} multiRegion={multiRegion} />
    </div>
  )
}

/**
 * The categories whose product lists have been read, each with how many products it holds; a region picked shows
 * only that region's. Pinning one has the server read its page every minute between cycles, as it does the pages of
 * products likely to restock soon, for demand those rules can't see coming.
 */
function CategoriesCard({ categories: all, uncategorized, multiRegion }: { categories: StatusCategory[]; uncategorized: number; multiRegion: boolean }) {
  const canPin = useCan('categories:pin')
  const pin = usePinCategory()
  const [picked, setPicked] = useState<string | null>(null)
  const perRegion = new Map<string, number>()
  for (const c of all) perRegion.set(c.region, (perRegion.get(c.region) ?? 0) + 1)
  const regions = [...perRegion].map(([id, count]) => ({ id, count })).sort((a, b) => regionName(a.id).localeCompare(regionName(b.id)))
  // A region that has dropped out of the list falls back to all of them.
  const region = picked !== null && perRegion.has(picked) ? picked : null
  const categories = region === null ? all : all.filter((c) => c.region === region)
  // Which region a category is in only needs saying when more than one is shown.
  const showRegion = multiRegion && region === null
  const pinned = categories.filter((c) => c.pinned)
  return (
    <Card aria-label="Categories" className="sm:col-span-2">
      <h2 className="font-semibold">
        Enrolled categories <span className="font-normal text-muted">({categories.length})</span>
      </h2>
      {regions.length > 1 && <RegionFilter regions={regions} total={all.length} region={region} onChange={setPicked} />}
      {(canPin || pinned.length > 0) && (
        <p className="mt-1 text-sm text-muted">
          A pinned category's page is read every minute between cycles, as are the pages of products that sold out within a day or whose restock date has come.
          {pinned.length > 0 && ` Pinned: ${pinned.map((c) => categoryName(c.id) + (showRegion ? ` (${c.region})` : '')).join(', ')}.`}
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
            <li key={`${c.region}/${c.id}`} className="flex break-inside-avoid items-center justify-between gap-3 border-b border-line py-1.5">
              <span>
                {categoryName(c.id)}
                {showRegion && <span className="text-muted"> · {c.region}</span>}
                {c.pinned && !canPin && <span className="text-sm text-muted"> · pinned</span>}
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
        <p className="mt-2 text-sm text-muted">
          {nf.format(uncategorized)} {uncategorized === 1 ? 'product has' : 'products have'} no known category yet.
        </p>
      )}
    </Card>
  )
}

export default function StatusPage() {
  const { data, isPending, isError, refetch } = useStatus()
  return (
    <main className="max-w-6xl px-4 pt-6 pb-12 md:pt-3">
      <PageTitle>Status</PageTitle>
      {isPending && <p className="py-8 text-center text-muted">Loading…</p>}
      {isError && !data && (
        <Notice tone="bad" className="mt-4">
          Couldn't load the status.{' '}
          <button className="cursor-pointer underline" onClick={() => refetch()}>
            Retry
          </button>
        </Notice>
      )}
      {data && <StatusContent s={data} />}
    </main>
  )
}
