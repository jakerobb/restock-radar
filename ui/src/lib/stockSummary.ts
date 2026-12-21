import type { Restock } from '../api/types';

// What a variant's row says of its stock, worked out as of now: the TypeScript
// copy of the server's StockSummary (src/internal/store/restocks.go), which
// says the same of an event as of when it happened. Both run the cases in
// src/internal/store/testdata/stock_summary.json, so change them together.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How far back restocks are counted ("4 times in the last 30 days"). */
const RESTOCK_LOOKBACK = 30 * DAY;
/** How far back a variant's, and a region's, restocks that ended count towards how long one usually lasts. */
const VARIANT_RESTOCK_LOOKBACK = 90 * DAY;
const REGION_RESTOCK_LOOKBACK = 30 * DAY;
/** How many restocks that takes. */
const MIN_RESTOCKS = 3;
/** How many of a variant's latest restocks that ended are looked at. */
const RECENT_RESTOCKS = 10;
/** A restock that ended within this sold out quickly. */
const QUICK_SELLOUT = 30 * MINUTE;

/**
 * Says, as of `now`, how a variant's restocks have gone: a sentence or two, or '' when there's nothing worth
 * saying. `restocks` are the variant's, oldest first and none beginning after now; `region` are those of every
 * variant in its region (at least those of the last 30 days); `firstSeen` is when the variant was first tracked.
 */
export function stockSummary(
  now: number,
  firstSeen: number,
  restocks: readonly Restock[],
  region: readonly Restock[],
): string {
  const last = restocks.at(-1);
  if (!last) {
    return '';
  }
  const lastAt = Date.parse(last.at);
  const parts: string[] = [];
  if (last.ended_at) {
    const lasted = about(Date.parse(last.ended_at) - lastAt);
    if (last.inferred) {
      parts.push('Back in stock and sold out again between checks.');
    } else if (last.ended_status === 'SoldOut') {
      parts.push(`Sold out after ${lasted}.`);
    } else {
      parts.push(`In stock for ${lasted}.`);
    }
  }
  let day = 0;
  let month = 0;
  for (const r of restocks) {
    const at = Date.parse(r.at);
    if (!r.launch && at > now - RESTOCK_LOOKBACK) {
      month++;
      if (at > now - DAY) {
        day++;
      }
    }
  }
  if (day > 1) {
    parts.push(`Back in stock ${day} times in the last 24 hours.`);
  } else if (month > 1) {
    parts.push(`Back in stock ${month} times in the last 30 days.`);
  }
  // Said only of a restock as it happens: later, it is no longer news.
  else if (!last.ended_at && !last.launch && lastAt === now && now - firstSeen >= RESTOCK_LOOKBACK) {
    parts.push('First restock in 30 days.');
  }
  if (last.ended_at) {
    return parts.join(' ');
  }

  let d = restockDurations(restocks, now - VARIANT_RESTOCK_LOOKBACK);
  if (d.length >= MIN_RESTOCKS) {
    d = d.slice(Math.max(0, d.length - RECENT_RESTOCKS));
    const quick = quickSellouts(d);
    if (quick === d.length) {
      parts.push(`Its last ${d.length} restocks all sold out within ${WITHIN}.`);
    } else if (oftenQuick(quick, d.length)) {
      parts.push(`${quick} of its last ${d.length} restocks sold out within ${WITHIN}.`);
    } else {
      parts.push(`It usually stays in stock for ${about(median(d))}.`);
    }
  } else {
    const r = restockDurations(region, now - REGION_RESTOCK_LOOKBACK);
    if (r.length >= MIN_RESTOCKS) {
      const quick = quickSellouts(r);
      if (oftenQuick(quick, r.length)) {
        const pct = Math.round((100 * quick) / r.length);
        parts.push(`In this region, ${pct}% of restocks in the last 30 days sold out within ${WITHIN}.`);
      } else {
        parts.push(`Restocks in this region usually last ${about(median(r))}.`);
      }
    }
  }
  return parts.join(' ');
}

/** How long each restock that began at or after `since` lasted, of those that ended, in ms; an inferred one's start is a guess, so it is left out. */
function restockDurations(restocks: readonly Restock[], since: number): number[] {
  const out: number[] = [];
  for (const r of restocks) {
    const at = Date.parse(r.at);
    if (r.ended_at && !r.inferred && at >= since) {
      out.push(Date.parse(r.ended_at) - at);
    }
  }
  return out;
}

const quickSellouts = (d: number[]) => d.filter((x) => x <= QUICK_SELLOUT).length;

/** Whether `quick` of `n` restocks selling out quickly is enough to say so rather than give the median: at least a third. */
const oftenQuick = (quick: number, n: number) => quick > 0 && 3 * quick >= n;

function median(d: number[]): number {
  const s = [...d].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
}

/** Roughly how long `ms` is: "a few minutes", "about 25 minutes", "about 3 hours", "about 4 days". */
export function about(ms: number): string {
  if (ms < 5 * MINUTE) {
    return 'a few minutes';
  }
  if (ms < 90 * MINUTE) {
    let m = Math.round(ms / MINUTE);
    if (m >= 10) {
      m = Math.round(m / 5) * 5;
    }
    return `about ${plural(m, 'minute')}`;
  }
  if (ms < 48 * HOUR) {
    return `about ${plural(Math.round(ms / HOUR), 'hour')}`;
  }
  return `about ${plural(Math.round(ms / DAY), 'day')}`;
}

const plural = (n: number, unit: string) => (n === 1 ? `1 ${unit}` : `${n} ${unit}s`);

/** QUICK_SELLOUT in words. */
const WITHIN = about(QUICK_SELLOUT).replace(/^about /, '');
