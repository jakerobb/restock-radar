import { product, variant } from '../test/fixtures';
import { justRestocked, MAX_RESTOCKED } from './justRestocked';

const now = Date.parse('2026-12-20T12:00:00Z');
const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

const inStockSince = (h: number, overrides = {}) =>
  variant({ status: 'Available', restocks: [{ at: hoursAgo(h) }], ...overrides });

describe('justRestocked', () => {
  it('lists products back in stock this week, the latest first', () => {
    const older = product({ slug: 'older', title: 'Older', variants: [inStockSince(48)] });
    const newer = product({ slug: 'newer', title: 'Newer', variants: [inStockSince(2)] });
    expect(justRestocked([older, newer], now).map((r) => r.product.slug)).toEqual(['newer', 'older']);
  });

  it('leaves out restocks that ended, are older than a week, or whose variant is not in stock now', () => {
    const ended = product({
      slug: 'ended',
      variants: [variant({ status: 'SoldOut', restocks: [{ at: hoursAgo(5), ended_at: hoursAgo(1) }] })],
    });
    const old = product({ slug: 'old', variants: [inStockSince(8 * 24)] });
    const never = product({ slug: 'never', variants: [variant({ status: 'Available' })] });
    const comingSoon = product({ slug: 'soon', variants: [inStockSince(1, { status: 'ComingSoon' })] });
    expect(justRestocked([ended, old, never, comingSoon], now)).toEqual([]);
  });

  it('names the variant that came back last', () => {
    const p = product({
      variants: [inStockSince(30, { id: 'black', title: 'Black' }), inStockSince(3, { id: 'white', title: 'White' })],
    });
    const [r] = justRestocked([p], now);
    expect(r!.variant.title).toBe('White');
    expect(r!.at).toBe(hoursAgo(3));
  });

  it("lists a store collection's products once, by the one back last", () => {
    const cable = (slug: string, h: number) =>
      product({ slug, collection: 'patch-cables', group: 'UniFi Patch Cable', variants: [inStockSince(h)] });
    const other = product({ slug: 'gateway', variants: [inStockSince(10)] });
    expect(justRestocked([cable('blue', 5), cable('red', 1), other], now).map((r) => r.product.slug)).toEqual([
      'red',
      'gateway',
    ]);
  });

  it('lists at most a few', () => {
    const many = Array.from({ length: 12 }, (_, i) => product({ slug: `p${i}`, variants: [inStockSince(i + 1)] }));
    expect(justRestocked(many, now)).toHaveLength(MAX_RESTOCKED);
  });
});
