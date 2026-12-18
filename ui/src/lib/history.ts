import type { HistoryResponse, Variant, VariantHistory } from '../api/types';
import { totalCents } from './format';

const DAY_MS = 86_400_000;

/** A stretch of time (epoch ms) over which a variant had one status. */
export interface StockBand {
  start: number;
  end: number;
  status: string;
}

/** A stretch of time over which a variant had one price, surcharges included. */
export interface PriceStep {
  start: number;
  end: number;
  cents: number;
}

/** What a variant looked like after (or before) a change. */
export interface VariantState {
  status: string;
  /** The store's price before surcharges. */
  base: number | null;
  /** The price with surcharges, which is what the line shows. */
  cents: number | null;
}

/** One captured change: everything that differed at a single moment. */
export interface ChangeEvent {
  time: number;
  before: VariantState;
  after: VariantState;
  /** Why the price changed, as the server words it. */
  reason?: string;
}

export interface HistoryModel {
  /** The visible window, epoch ms. */
  start: number;
  end: number;
  /** Time-ordered and non-overlapping; gaps are where nothing is known. */
  bands: StockBand[];
  /**
   * Prices, split into runs at every gap (no data, or no price), so each run
   * is drawn as one unbroken line.
   */
  runs: PriceStep[][];
  /** The changes inside the window, in time order. */
  events: ChangeEvent[];
  /** The price range across the window; null when no price was ever known. */
  priceRange: { min: number; max: number } | null;
}

/**
 * Turns a variant's change points into what a chart draws, clipped to the
 * window [windowStart, windowEnd]. Knowledge runs from `from` to `until`; a
 * point's state holds until the next point.
 */
export function buildHistoryModel(history: VariantHistory, windowStart: number, windowEnd: number): HistoryModel {
  const known = {
    start: Math.max(Date.parse(history.from), windowStart),
    end: Math.min(Date.parse(history.until), windowEnd),
  };
  const bands: StockBand[] = [];
  const runs: PriceStep[][] = [];
  let min = Infinity;
  let max = -Infinity;

  history.points.forEach((point, i) => {
    const start = Math.max(Date.parse(point.time), known.start);
    const next = history.points[i + 1];
    const end = Math.min(next ? Date.parse(next.time) : known.end, known.end);
    if (!(end > start)) {
      return;
    }

    // An empty status means the stock was never observed (imported price history), so the
    // background is left blank like any other gap.
    if (point.status !== '') {
      const last = bands[bands.length - 1];
      if (last && last.status === point.status && last.end === start) {
        last.end = end;
      } else {
        bands.push({ start, end, status: point.status });
      }
    }

    // The line shows what the store charges: the price with surcharges.
    const cents = totalCents(point);
    if (cents === null) {
      return;
    }
    min = Math.min(min, cents);
    max = Math.max(max, cents);
    const run = runs[runs.length - 1];
    const prev = run?.[run.length - 1];
    if (run && prev && prev.end === start) {
      run.push({ start, end, cents });
    } else {
      runs.push([{ start, end, cents }]);
    }
  });

  return {
    start: windowStart,
    end: windowEnd,
    bands,
    runs,
    events: changeEvents(history, known),
    priceRange: runs.length > 0 ? { min, max } : null,
  };
}

/**
 * The changes within the known window. The first point is where tracking (or the
 * window) starts, not a change. A status and a price change captured together
 * arrive as two points with the same time, and make one event.
 */
function changeEvents(history: VariantHistory, known: { start: number; end: number }): ChangeEvent[] {
  const states: { time: number; state: VariantState; reason?: string }[] = [];
  for (const point of history.points) {
    const time = Date.parse(point.time);
    const state = { status: point.status, base: point.price_cents, cents: totalCents(point) };
    const last = states[states.length - 1];
    const reason = point.price_reason;
    if (last && last.time === time) {
      Object.assign(last, { state, reason: reason ?? last.reason });
    } else {
      states.push({ time, state, reason });
    }
  }
  return states.slice(1).flatMap(({ time, state: after, reason }, i) => {
    const before = states[i]!.state;
    const same =
      !reason && before.status === after.status && before.base === after.base && before.cents === after.cents;
    return same || time < known.start || time > known.end ? [] : [{ time, before, after, reason }];
  });
}

/** Days between axis labels, chosen so a window of any length gets about six. */
export function tickEveryDays(days: number): number {
  if (days <= 7) {
    return 1;
  }
  if (days <= 30) {
    return 5;
  }
  if (days <= 90) {
    return 15;
  }
  return 60;
}

/** Epoch ms of the day boundaries `daysAgo` before windowEnd, for axis ticks. */
export function dayTicks(windowEnd: number, days: number, every: number): number[] {
  const ticks: number[] = [];
  for (let d = days; d >= 0; d -= every) {
    ticks.push(windowEnd - d * DAY_MS);
  }
  return ticks;
}

/** The history response, with variants findable by region and id. */
export interface HistoryIndex {
  start: number;
  end: number;
  days: number;
  /** The variant's history; one the response leaves out is drawn from its current state. */
  variant(region: string, variant: Variant): VariantHistory;
}

/**
 * Indexes a history response for a chart window of its length ending at `now`.
 * The server ends its window at the latest check, so its response stays the
 * same between polls; the window slides with the viewer's clock instead (never
 * ending before the data does, in case that clock is behind the server's).
 */
export function indexHistory(history: HistoryResponse, now: number): HistoryIndex {
  const byKey = new Map(history.variants.map((h) => [`${h.region}/${h.variant_id}`, h]));
  const until = Date.parse(history.until);
  const days = Math.round((until - Date.parse(history.since)) / DAY_MS);
  const end = Math.max(now, until);
  return {
    start: end - days * DAY_MS,
    end,
    days,
    variant: (region, variant) => byKey.get(`${region}/${variant.id}`) ?? unchanged(region, variant, until),
  };
}

/**
 * The server leaves out a variant that didn't change in its window, so it's
 * drawn in its current state throughout. Products and history are read
 * separately, though: if it changed after the history was read, what it was
 * before isn't known here yet, so it's drawn from that change on.
 */
function unchanged(region: string, variant: Variant, until: number): VariantHistory {
  const time = Date.parse(variant.last_changed) > until ? variant.last_changed : variant.first_seen;
  return {
    region,
    variant_id: variant.id,
    from: variant.first_seen,
    until: variant.last_checked,
    points: [
      {
        time,
        status: variant.status,
        price_cents: variant.price_cents,
        price_with_surcharges_cents: variant.price_with_surcharges_cents,
      },
    ],
  };
}
