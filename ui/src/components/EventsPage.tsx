import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useMemo } from 'react';
import { useProducts } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { useRegion } from '../hooks/useRegion';
import { cn } from '../lib/cn';
import { typeOf } from '../lib/filter';
import { formatExact, formatPrice, totalCents } from '../lib/format';
import { EVENTS_WINDOW, KIND_LABELS, news, NEWS_KINDS, type NewsItem, type NewsKind } from '../lib/news';
import { inRegion } from '../lib/region';
import { statusInfo } from '../lib/status';
import { about } from '../lib/stockSummary';
import { NewsBadge, NewsPrice } from './NewsParts';
import { LoadState } from './ui/LoadState';
import { Page, PageMessage } from './ui/Page';

export interface EventsSearch {
  /** The kinds of event shown, comma-separated ("new,sale"); absent for all of them. */
  show?: string;
  /** Whether events that no longer hold are shown too. */
  over?: true;
}

/** The kinds a search shows: those it names that are known, or all when it names none. */
function shownKinds(search: EventsSearch): NewsKind[] {
  if (search.show === undefined) {
    return [...NEWS_KINDS];
  }
  const named = new Set(search.show.split(','));
  return NEWS_KINDS.filter((k) => named.has(k));
}

export function validateEventsSearch(raw: Record<string, unknown>): EventsSearch {
  const over: EventsSearch = raw.over === true ? { over: true } : {};
  if (typeof raw.show !== 'string') {
    return over;
  }
  return { ...showing(shownKinds({ show: raw.show })), ...over };
}

/** The search that shows these kinds. */
function showing(kinds: NewsKind[]): EventsSearch {
  return kinds.length === NEWS_KINDS.length ? {} : { show: NEWS_KINDS.filter((k) => kinds.includes(k)).join(',') };
}

/**
 * What has become of an item that no longer holds, or not fully: "Sold out after about 2 hours", "Price back up to $99",
 * "Now $89, still below $99", and for a price increase "Price back down to $89", "Now $95, still above $89".
 */
function since(item: NewsItem): string | null {
  if (item.current) {
    return null;
  }
  const { variant, change } = item;
  switch (item.kind) {
    case 'back':
      return item.endedAt
        ? `${statusInfo(item.endedStatus ?? variant.status).label} after ${about(Date.parse(item.endedAt) - Date.parse(item.at))}`
        : 'No longer in stock';
    case 'sale':
    case 'drop':
    case 'increase': {
      const price = formatPrice(totalCents(variant), variant.currency);
      const [back, still] = item.kind === 'increase' ? ['down', 'above'] : ['up', 'below'];
      return item.over || !change
        ? `Price back ${back} to ${price}`
        : `Now ${price}, still ${still} ${formatPrice(change.from_cents, variant.currency)}`;
    }
    case 'preorder':
      return variant.status === 'PreOrderRegister'
        ? 'Closed and opened again since'
        : `Now ${statusInfo(variant.status).label.toLowerCase()}`;
    default:
      return null;
  }
}

/** The day an event happened on, as a heading: "Today", "Yesterday", "Friday, Dec 18". */
function dayLabel(at: number, now: number): string {
  const day = (t: number) => new Date(t).toDateString();
  if (day(at) === day(now)) {
    return 'Today';
  }
  if (day(at) === day(now - 24 * 60 * 60_000)) {
    return 'Yesterday';
  }
  return new Date(at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

/**
 * The last 30 days' events in the picked region, newest first and by day, narrowed to the kinds chosen and, unless asked
 * for, without those that no longer hold.
 */
export default function EventsPage() {
  const products = useProducts();
  const { region } = useRegion();
  const now = useNow(60_000);
  const search = useSearch({ strict: false }) as EventsSearch;
  const navigate = useNavigate();
  const shown = shownKinds(search);

  const all = useMemo(
    () => news(inRegion(products.data?.products ?? [], region), now, EVENTS_WINDOW),
    [products.data, region, now],
  );
  const ofKinds = all.filter((i) => shown.includes(i.kind));
  const overCount = ofKinds.filter((i) => i.over).length;
  const listed = (i: NewsItem) => search.over || !i.over;
  const items = ofKinds.filter(listed);
  const counts = (kind: NewsKind) => all.filter((i) => i.kind === kind && listed(i)).length;
  const days: { label: string; items: NewsItem[] }[] = [];
  for (const item of items) {
    const label = dayLabel(Date.parse(item.at), now);
    if (days.at(-1)?.label !== label) {
      days.push({ label, items: [] });
    }
    days.at(-1)!.items.push(item);
  }

  // Replace, not push: each tweak of a filter isn't a page to go "back" to.
  const filter = (next: EventsSearch) => void navigate({ to: '/events', search: next, replace: true });
  const toggle = (kind: NewsKind) => {
    const next = shown.includes(kind) ? shown.filter((k) => k !== kind) : [...shown, kind];
    filter({ ...showing(next), ...(search.over && { over: true }) });
  };

  return (
    <Page title="Events" width="4xl">
      <p className="mt-1 text-sm text-muted md:mt-0">What happened in the last 30 days, newest first.</p>
      <div role="group" aria-label="Kinds of event" className="mt-4 flex flex-wrap gap-2">
        {NEWS_KINDS.map((kind) => {
          const on = shown.includes(kind);
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(kind)}
              className={cn(
                'focus-ring cursor-pointer rounded-full border px-3 py-1 text-sm',
                on ? 'border-accent bg-accent/10 text-ink' : 'border-line text-muted hover:text-ink',
              )}
            >
              {KIND_LABELS[kind].filter} <span className="text-muted">{counts(kind)}</span>
            </button>
          );
        })}
      </div>
      <label className="mt-3 flex w-fit cursor-pointer items-center gap-1.5 text-sm">
        <input
          type="checkbox"
          checked={search.over ?? false}
          onChange={(e) => filter({ ...showing(shown), ...(e.target.checked && { over: true }) })}
        />
        <span>
          Show events that no longer hold, like a restock that sold out <span className="text-muted">{overCount}</span>
        </span>
      </label>
      <LoadState queries={[products]} what="products" className="mt-4" />
      {products.data &&
        (days.length === 0 ? (
          <PageMessage>
            {shown.length === 0
              ? 'All event types are filtered out.'
              : all.length === 0
                ? 'Nothing happened in the last 30 days.'
                : overCount > 0
                  ? 'Nothing that matches your event filter still holds.'
                  : 'Nothing happened in the last 30 days that matches your event filter.'}
          </PageMessage>
        ) : (
          days.map((day) => (
            <section key={day.label} aria-label={day.label} className="mt-6">
              <h2 className="mb-2 text-sm font-semibold text-muted">{day.label}</h2>
              <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
                {day.items.map((item) => (
                  <EventRow
                    key={`${item.product.region}/${item.product.slug}/${item.variant.id}/${item.kind}/${item.at}`}
                    item={item}
                  />
                ))}
              </ul>
            </section>
          ))
        ))}
    </Page>
  );
}

function EventRow({ item }: { item: NewsItem }) {
  const { product, variant, kind, at, change, productIsNew } = item;
  const note = since(item);
  return (
    <li className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-sm', item.over && 'opacity-60')}>
      <time dateTime={at} title={formatExact(at)} className="w-16 shrink-0 text-xs text-muted tabular-nums">
        {new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
      </time>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <NewsBadge kind={kind} launched={item.launched} />
          {productIsNew && kind !== 'new' && <NewsBadge kind="new" />}
          <Link
            to="/p/$region/$slug"
            params={{ region: product.region, slug: product.slug }}
            className="font-medium hover:underline"
          >
            {product.title}
          </Link>
        </span>
        <span className="text-xs text-muted">
          {[
            typeOf(product),
            product.variants.length > 1 && variant.title,
            kind === 'new' && variant.status !== 'Available' && statusInfo(variant.status).label,
            change?.context,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <span className="flex flex-col items-end gap-0.5 text-right">
        <NewsPrice item={item} />
        {note && <span className="text-xs text-muted">{note}</span>}
      </span>
    </li>
  );
}
