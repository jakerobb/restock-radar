import { product, variant } from '../test/fixtures';
import { MAX_LISTED, newAndRestocked } from './newAndRestocked';

const now = Date.parse('2026-12-20T12:00:00Z');
const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

const inStockSince = (h: number, overrides = {}) =>
  variant({ status: 'Available', restocks: [{ at: hoursAgo(h) }], ...overrides });

describe('newAndRestocked', () => {
  it('lists products back in stock this week, the latest first', () => {
    const older = product({ slug: 'older', title: 'Older', variants: [inStockSince(48)] });
    const newer = product({ slug: 'newer', title: 'Newer', variants: [inStockSince(2)] });
    expect(newAndRestocked([older, newer], now).map((r) => r.product.slug)).toEqual(['newer', 'older']);
  });

  it('leaves out restocks that ended, are older than a week, or whose variant is not in stock now', () => {
    const ended = product({
      slug: 'ended',
      variants: [variant({ status: 'SoldOut', restocks: [{ at: hoursAgo(5), ended_at: hoursAgo(1) }] })],
    });
    const old = product({ slug: 'old', variants: [inStockSince(8 * 24)] });
    const never = product({ slug: 'never', variants: [variant({ status: 'Available' })] });
    const comingSoon = product({ slug: 'soon', variants: [inStockSince(1, { status: 'ComingSoon' })] });
    expect(newAndRestocked([ended, old, never, comingSoon], now)).toEqual([]);
  });

  it('names the variant that came back last', () => {
    const p = product({
      variants: [inStockSince(30, { id: 'black', title: 'Black' }), inStockSince(3, { id: 'white', title: 'White' })],
    });
    const [r] = newAndRestocked([p], now);
    expect(r!.variant.title).toBe('White');
    expect(r!.at).toBe(hoursAgo(3));
  });

  it("lists a store collection's products once, by the one back last", () => {
    const cable = (slug: string, h: number) =>
      product({ slug, collection: 'patch-cables', group: 'UniFi Patch Cable', variants: [inStockSince(h)] });
    const other = product({ slug: 'gateway', variants: [inStockSince(10)] });
    expect(newAndRestocked([cable('blue', 5), cable('red', 1), other], now).map((r) => r.product.slug)).toEqual([
      'red',
      'gateway',
    ]);
  });

  it('lists at most a few', () => {
    const many = Array.from({ length: 12 }, (_, i) => product({ slug: `p${i}`, variants: [inStockSince(i + 1)] }));
    expect(newAndRestocked(many, now)).toHaveLength(MAX_LISTED);
  });

  it('mixes in products found new this week, in stock or not, by when they were found', () => {
    const back = product({ slug: 'back', variants: [inStockSince(5)] });
    const fresh = product({ slug: 'fresh', new_at: hoursAgo(2), variants: [variant({ status: 'SoldOut' })] });
    const stale = product({ slug: 'stale', new_at: hoursAgo(8 * 24), variants: [variant()] });
    const got = newAndRestocked([back, fresh, stale], now);
    expect(got.map((r) => [r.product.slug, r.kind, r.isNew])).toEqual([
      ['fresh', 'new', true],
      ['back', 'back', false],
    ]);
    expect(got[0]!.at).toBe(hoursAgo(2));
  });

  it("shows a new product's cheapest variant in stock", () => {
    const p = product({
      new_at: hoursAgo(1),
      variants: [
        variant({ id: 'a', status: 'SoldOut', price_cents: 100 }),
        variant({ id: 'b', status: 'Available', price_cents: 300 }),
        variant({ id: 'c', status: 'Available', price_cents: 200 }),
      ],
    });
    expect(newAndRestocked([p], now)[0]!.variant.id).toBe('c');
  });

  it('lists a new product that has since come back in stock once, as back, still marked new', () => {
    const p = product({ new_at: hoursAgo(20), variants: [inStockSince(3)] });
    const got = newAndRestocked([p], now);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'back', isNew: true, at: hoursAgo(3) });
  });
});
