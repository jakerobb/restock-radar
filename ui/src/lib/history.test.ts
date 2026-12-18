import type { VariantHistory } from '../api/types';
import { variant } from '../test/fixtures';
import { buildHistoryModel, dayTicks, indexHistory, tickEveryDays } from './history';

const t = (day: number) => new Date(Date.UTC(2026, 9, day)).toISOString();
const ms = (day: number) => Date.UTC(2026, 9, day);

function history(overrides: Partial<VariantHistory>): VariantHistory {
  return { region: 'us', variant_id: 'v1', from: t(1), until: t(20), points: [], ...overrides };
}

describe('buildHistoryModel', () => {
  it('draws the price including surcharges', () => {
    const model = buildHistoryModel(
      history({
        points: [{ time: t(1), status: 'Available', price_cents: 10000, price_with_surcharges_cents: 11500 }],
      }),
      ms(1),
      ms(20),
    );
    expect(model.runs[0]![0]!.cents).toBe(11500);
    expect(model.priceRange).toEqual({ min: 11500, max: 11500 });
  });

  it('turns change points into bands and a price line', () => {
    const m = buildHistoryModel(
      history({
        points: [
          { time: t(1), status: 'SoldOut', price_cents: 10000, price_with_surcharges_cents: 10000 },
          { time: t(10), status: 'Available', price_cents: 10000, price_with_surcharges_cents: 10000 },
          { time: t(15), status: 'Available', price_cents: 9000, price_with_surcharges_cents: 9000 },
        ],
      }),
      ms(1),
      ms(20),
    );
    expect(m.bands).toEqual([
      { start: ms(1), end: ms(10), status: 'SoldOut' },
      { start: ms(10), end: ms(20), status: 'Available' },
    ]);
    expect(m.runs).toHaveLength(1);
    expect(m.runs[0]!.map((s) => s.cents)).toEqual([10000, 10000, 9000]);
    expect(m.priceRange).toEqual({ min: 9000, max: 10000 });
  });

  it('leaves a gap, with no band and no price line, where the variant was not listed', () => {
    const point = (day: number, status: string, cents: number | null) => ({
      time: t(day),
      status,
      price_cents: cents,
      price_with_surcharges_cents: cents,
    });
    const m = buildHistoryModel(
      history({ points: [point(1, 'Available', 500), point(5, '', null), point(9, 'Available', 500)] }),
      ms(1),
      ms(20),
    );
    expect(m.bands).toEqual([
      { start: ms(1), end: ms(5), status: 'Available' },
      { start: ms(9), end: ms(20), status: 'Available' },
    ]);
    expect(m.runs.map((run) => [run[0]!.start, run[run.length - 1]!.end])).toEqual([
      [ms(1), ms(5)],
      [ms(9), ms(20)],
    ]);
  });

  it('draws the price but no band where the stock status is unknown', () => {
    const m = buildHistoryModel(
      history({
        points: [
          { time: t(1), status: '', price_cents: 500, price_with_surcharges_cents: 500 },
          { time: t(10), status: 'Available', price_cents: 500, price_with_surcharges_cents: 500 },
        ],
      }),
      ms(1),
      ms(20),
    );
    expect(m.bands).toEqual([{ start: ms(10), end: ms(20), status: 'Available' }]);
    expect(m.runs[0]!.map((s) => [s.start, s.end])).toEqual([
      [ms(1), ms(10)],
      [ms(10), ms(20)],
    ]);
  });

  it('leaves the time before the first sighting and after the last check empty', () => {
    const m = buildHistoryModel(
      history({
        from: t(5),
        until: t(12),
        points: [{ time: t(5), status: 'Available', price_cents: 500, price_with_surcharges_cents: 500 }],
      }),
      ms(1),
      ms(20),
    );
    expect(m.bands).toEqual([{ start: ms(5), end: ms(12), status: 'Available' }]);
    expect(m.runs[0]![0]).toMatchObject({ start: ms(5), end: ms(12) });
  });

  it('clips a state that began before the window', () => {
    const m = buildHistoryModel(
      history({
        from: t(1),
        points: [{ time: t(1), status: 'Available', price_cents: 500, price_with_surcharges_cents: 500 }],
      }),
      ms(10),
      ms(20),
    );
    expect(m.bands).toEqual([{ start: ms(10), end: ms(20), status: 'Available' }]);
  });

  it('breaks the line where there is no price', () => {
    const m = buildHistoryModel(
      history({
        points: [
          { time: t(1), status: 'Available', price_cents: 500, price_with_surcharges_cents: 500 },
          { time: t(8), status: 'Available', price_cents: null, price_with_surcharges_cents: null },
          { time: t(12), status: 'Available', price_cents: 600, price_with_surcharges_cents: 600 },
        ],
      }),
      ms(1),
      ms(20),
    );
    expect(m.bands).toHaveLength(1);
    expect(m.runs).toHaveLength(2);
  });

  it('has no price range when no price is known', () => {
    const m = buildHistoryModel(
      history({ points: [{ time: t(1), status: 'SoldOut', price_cents: null, price_with_surcharges_cents: null }] }),
      ms(1),
      ms(20),
    );
    expect(m.runs).toEqual([]);
    expect(m.priceRange).toBeNull();
  });

  it('is empty for a variant first seen after the window', () => {
    const m = buildHistoryModel(
      history({
        from: t(25),
        until: t(26),
        points: [{ time: t(25), status: 'Available', price_cents: 1, price_with_surcharges_cents: 1 }],
      }),
      ms(1),
      ms(20),
    );
    expect(m.bands).toEqual([]);
  });
});

describe('change events', () => {
  const point = (day: number, status: string, cents: number) => ({
    time: t(day),
    status,
    price_cents: cents,
    price_with_surcharges_cents: cents,
  });

  it('skips the starting state and merges changes captured together', () => {
    const m = buildHistoryModel(
      history({ points: [point(1, 'SoldOut', 500), point(5, 'Available', 500), point(5, 'Available', 400)] }),
      ms(1),
      ms(20),
    );
    expect(m.events).toEqual([
      {
        time: ms(5),
        before: { status: 'SoldOut', base: 500, cents: 500 },
        after: { status: 'Available', base: 400, cents: 400 },
      },
    ]);
  });

  it('leaves out changes before the window and points that change nothing', () => {
    const m = buildHistoryModel(
      history({ points: [point(1, 'SoldOut', 500), point(5, 'Available', 500), point(12, 'Available', 500)] }),
      ms(10),
      ms(20),
    );
    expect(m.events).toEqual([]);
  });
});

describe('dayTicks', () => {
  it('counts back from the end of the window', () => {
    expect(dayTicks(ms(30), 30, 10)).toEqual([ms(0), ms(10), ms(20), ms(30)]);
  });
});

describe('indexHistory', () => {
  it('finds a variant by region and id, and reports the window', () => {
    const h = history({ region: 'us', variant_id: 'v1' });
    const index = indexHistory({ since: t(1), until: t(31), variants: [h] }, ms(31));
    expect(index.variant('us', variant({ id: 'v1' }))).toBe(h);
    expect(index.days).toBe(30);
    expect(index.start).toBe(ms(1));
    expect(index.end).toBe(ms(31));
  });

  it('draws a variant the response leaves out in its current state throughout', () => {
    const index = indexHistory({ since: t(1), until: t(31), variants: [] }, ms(31));
    const v = variant({
      id: 'v1',
      status: 'SoldOut',
      price_cents: 9900,
      price_with_surcharges_cents: 10900,
      first_seen: t(2),
      last_changed: t(3),
      last_checked: t(31),
    });
    expect(index.variant('eu', v)).toEqual({
      region: 'eu',
      variant_id: 'v1',
      from: t(2),
      until: t(31),
      points: [{ time: t(2), status: 'SoldOut', price_cents: 9900, price_with_surcharges_cents: 10900 }],
    });
  });

  it('draws one that changed after the history was read only from that change', () => {
    // Products and history are read separately; what it was before isn't in this history.
    const index = indexHistory({ since: t(1), until: t(31), variants: [] }, ms(31));
    const v = variant({
      id: 'v1',
      first_seen: t(2),
      last_changed: new Date(ms(31) + 60_000).toISOString(),
      last_checked: t(32),
    });
    const model = buildHistoryModel(index.variant('us', v), index.start, index.end + 2 * 86_400_000);
    expect(model.bands).toEqual([{ start: ms(31) + 60_000, end: ms(32), status: 'Available' }]);
  });

  it('slides the window with the clock, keeping its length', () => {
    // The server ends its window at the latest check; the viewer's clock has moved on.
    const later = ms(31) + 90_000;
    const index = indexHistory({ since: t(1), until: t(31), variants: [] }, later);
    expect(index.end).toBe(later);
    expect(index.start).toBe(ms(1) + 90_000);
    expect(index.days).toBe(30);
  });

  it('never ends before the data does', () => {
    // A viewer whose clock is behind the server's.
    const index = indexHistory({ since: t(1), until: t(31), variants: [] }, ms(31) - 60_000);
    expect(index.end).toBe(ms(31));
    expect(index.start).toBe(ms(1));
  });
});

describe('tickEveryDays', () => {
  it('keeps every offered range to a handful of axis labels', () => {
    for (const days of [7, 30, 90, 365]) {
      const labels = dayTicks(0, days, tickEveryDays(days)).length;
      expect(labels).toBeGreaterThanOrEqual(5);
      expect(labels).toBeLessThanOrEqual(8);
    }
  });
});
