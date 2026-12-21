import { formatPrice, totalCents } from '../lib/format';
import { KIND_LABELS, type NewsItem, type NewsKind } from '../lib/news';
import { Badge } from './ui/Badge';
import type { Tone } from './ui/tone';

const TONES: Record<NewsKind, Tone> = { new: 'info', back: 'ok', sale: 'bad', drop: 'warn', preorder: 'neutral' };

/** The pill naming a kind of news; `launched` is for an arrival in stock that was the first. */
export function NewsBadge({ kind, launched, className }: { kind: NewsKind; launched?: boolean; className?: string }) {
  return (
    <Badge tone={TONES[kind]} className={className}>
      {launched ? 'Launched' : KIND_LABELS[kind].badge}
    </Badge>
  );
}

const NEWS_VERBS: Record<NewsKind, string> = {
  new: 'Listed',
  back: 'Back',
  sale: 'Dropped',
  drop: 'Dropped',
  preorder: 'Opened',
};

/** What happened, as a word to put before when: "Listed 3 hours ago", "Launched 1 hour ago", "Back 2 days ago". */
export const newsVerb = (item: NewsItem) => (item.launched ? 'Launched' : NEWS_VERBS[item.kind]);

/** The price an item shows: for a sale or price drop, the new one with the old struck through and how much less it is. */
export function NewsPrice({ item }: { item: NewsItem }) {
  const { variant, drop } = item;
  if (!drop) {
    return <span className="font-semibold tabular-nums">{formatPrice(totalCents(variant), variant.currency)}</span>;
  }
  const off = Math.round((100 * (drop.from_cents - drop.to_cents)) / drop.from_cents);
  return (
    <span className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
      <span className="font-semibold">{formatPrice(drop.to_cents, variant.currency)}</span>
      <s className="text-xs text-muted">{formatPrice(drop.from_cents, variant.currency)}</s>
      {off > 0 && <span className="text-xs font-semibold text-ok">−{off}%</span>}
    </span>
  );
}
