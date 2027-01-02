import { product, variant } from '../test/fixtures';
import { EVENTS_WINDOW, MAX_WHATS_NEW, news, whatsNew } from './news';

const now = Date.parse('2026-12-20T12:00:00Z');
const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

const inStockSince = (h: number, overrides = {}) =>
  variant({ status: 'Available', restocks: [{ at: hoursAgo(h) }], ...overrides });

const slugs = (items: { product: { slug: string } }[]) => items.map((i) => i.product.slug);

describe('whatsNew', () => {
  it('lists products back in stock this week, the latest first', () => {
    const older = product({ slug: 'older', variants: [inStockSince(48)] });
    const newer = product({ slug: 'newer', variants: [inStockSince(2)] });
    expect(slugs(whatsNew([older, newer], now))).toEqual(['newer', 'older']);
  });

  it('leaves out restocks that ended, are older than a week, or whose variant is not in stock now', () => {
    const ended = product({
      slug: 'ended',
      variants: [variant({ status: 'SoldOut', restocks: [{ at: hoursAgo(5), ended_at: hoursAgo(1) }] })],
    });
    const old = product({ slug: 'old', variants: [inStockSince(8 * 24)] });
    const never = product({ slug: 'never', variants: [variant({ status: 'Available' })] });
    const comingSoon = product({ slug: 'soon', variants: [inStockSince(1, { status: 'ComingSoon' })] });
    expect(whatsNew([ended, old, never, comingSoon], now)).toEqual([]);
  });

  it('names the variant that came back last', () => {
    const p = product({
      variants: [inStockSince(30, { id: 'black', title: 'Black' }), inStockSince(3, { id: 'white', title: 'White' })],
    });
    const [r] = whatsNew([p], now);
    expect(r!.variant.title).toBe('White');
    expect(r!.at).toBe(hoursAgo(3));
  });

  it("lists a store collection's products once, by the one with the latest news", () => {
    const cable = (slug: string, h: number) =>
      product({ slug, collection: 'patch-cables', group: 'UniFi Patch Cable', variants: [inStockSince(h)] });
    const other = product({ slug: 'gateway', variants: [inStockSince(10)] });
    expect(slugs(whatsNew([cable('blue', 5), cable('red', 1), other], now))).toEqual(['red', 'gateway']);
  });

  it('lists at most a few', () => {
    const many = Array.from({ length: 12 }, (_, i) => product({ slug: `p${i}`, variants: [inStockSince(i + 1)] }));
    expect(whatsNew(many, now)).toHaveLength(MAX_WHATS_NEW);
  });

  it('mixes in products found new this week, in stock or not, by when they were found', () => {
    const back = product({ slug: 'back', variants: [inStockSince(5)] });
    const fresh = product({ slug: 'fresh', new_at: hoursAgo(2), variants: [variant({ status: 'SoldOut' })] });
    const stale = product({ slug: 'stale', new_at: hoursAgo(8 * 24), variants: [variant()] });
    const got = whatsNew([back, fresh, stale], now);
    expect(got.map((r) => [r.product.slug, r.kind, r.productIsNew])).toEqual([
      ['fresh', 'new', true],
      ['back', 'back', false],
    ]);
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
    expect(whatsNew([p], now)[0]!.variant.id).toBe('c');
  });

  it('lists a product once, by its latest news, still marked new', () => {
    const p = product({ new_at: hoursAgo(20), variants: [inStockSince(3)] });
    const got = whatsNew([p], now);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'back', productIsNew: true, at: hoursAgo(3) });
  });

  it('lists sales and price drops while the price stays down, and pre-orders while they are open', () => {
    const sale = product({
      slug: 'sale',
      variants: [
        variant({
          price_cents: 9000,
          price_drops: [{ at: hoursAgo(1), from_cents: 11000, to_cents: 9000, sale: true }],
        }),
      ],
    });
    const drop = product({
      slug: 'drop',
      variants: [variant({ price_cents: 500, price_drops: [{ at: hoursAgo(2), from_cents: 600, to_cents: 500 }] })],
    });
    const backUp = product({
      slug: 'back-up',
      variants: [variant({ price_cents: 700, price_drops: [{ at: hoursAgo(3), from_cents: 700, to_cents: 650 }] })],
    });
    const preorder = product({
      slug: 'preorder',
      variants: [variant({ status: 'PreOrderRegister', preorders_opened: [hoursAgo(4)] })],
    });
    const closed = product({
      slug: 'closed',
      variants: [variant({ status: 'SoldOut', preorders_opened: [hoursAgo(5)] })],
    });
    const got = whatsNew([sale, drop, backUp, preorder, closed], now);
    expect(got.map((r) => [r.product.slug, r.kind])).toEqual([
      ['sale', 'sale'],
      ['drop', 'drop'],
      ['preorder', 'preorder'],
    ]);
  });

  it("goes by a price's last drop, not an earlier one it is still below", () => {
    const p = product({
      variants: [
        variant({
          price_cents: 9500,
          price_drops: [
            { at: hoursAgo(20), from_cents: 12000, to_cents: 10000 },
            { at: hoursAgo(5), from_cents: 10000, to_cents: 9000 },
          ],
        }),
      ],
    });
    expect(whatsNew([p], now)).toEqual([]);
  });

  it('leaves out price increases', () => {
    const p = product({
      variants: [
        variant({ price_cents: 9000, price_increases: [{ at: hoursAgo(1), from_cents: 8000, to_cents: 9000 }] }),
      ],
    });
    expect(whatsNew([p], now)).toEqual([]);
  });
});

describe('news', () => {
  const events = (...products: Parameters<typeof news>[0]) => news(products, now, EVENTS_WINDOW);

  it('lists everything that happened to a product, latest first, including what no longer holds', () => {
    const p = product({
      slug: 'flex',
      new_at: hoursAgo(30),
      variants: [
        variant({
          status: 'Available',
          price_cents: 9500,
          restocks: [{ at: hoursAgo(10), ended_at: hoursAgo(9), ended_status: 'SoldOut' }, { at: hoursAgo(2) }],
          price_drops: [
            { at: hoursAgo(20), from_cents: 12000, to_cents: 10000 },
            { at: hoursAgo(5), from_cents: 10000, to_cents: 9000 },
          ],
        }),
      ],
    });
    expect(events(p).map((i) => [i.kind, i.at, i.current, i.endedAt, i.endedStatus])).toEqual([
      ['back', hoursAgo(2), true, undefined, undefined],
      ['drop', hoursAgo(5), false, undefined, undefined],
      ['back', hoursAgo(10), false, hoursAgo(9), 'SoldOut'],
      ['drop', hoursAgo(20), true, undefined, undefined],
      ['new', hoursAgo(30), true, undefined, undefined],
    ]);
  });

  it('goes back 30 days, but marks a product new for only a week', () => {
    const p = product({ new_at: hoursAgo(29 * 24), variants: [inStockSince(31 * 24)] });
    expect(events(p).map((i) => [i.kind, i.productIsNew])).toEqual([['new', false]]);
  });

  it("counts a collection's products, or a product's variants, coming back at the same moment once", () => {
    const cable = (slug: string, ...hours: number[]) =>
      product({
        slug,
        collection: 'patch-cables',
        group: 'UniFi Patch Cable',
        variants: hours.map((h, i) => inStockSince(h, { id: `${slug}-${i}` })),
      });
    expect(events(cable('blue', 5, 5), cable('red', 5, 1)).map((i) => [i.product.slug, i.at])).toEqual([
      ['red', hoursAgo(1)],
      ['blue', hoursAgo(5)],
    ]);
  });

  it('tells a price drop wholly undone from one partly undone', () => {
    const at = (price_cents: number | null) =>
      events(
        product({
          variants: [variant({ price_cents, price_drops: [{ at: hoursAgo(1), from_cents: 32900, to_cents: 29900 }] })],
        }),
      ).map((i) => [i.current, i.over])[0];
    expect(at(29900)).toEqual([true, false]);
    expect(at(30900)).toEqual([false, false]);
    expect(at(32900)).toEqual([false, true]);
    expect(at(35000)).toEqual([false, true]);
    expect(at(null)).toEqual([false, true]);
  });

  it('tells a price increase wholly undone from one partly undone', () => {
    const at = (price_cents: number | null) =>
      events(
        product({
          variants: [
            variant({ price_cents, price_increases: [{ at: hoursAgo(1), from_cents: 29900, to_cents: 32900 }] }),
          ],
        }),
      ).map((i) => [i.kind, i.current, i.over])[0];
    expect(at(35000)).toEqual(['increase', true, false]);
    expect(at(32900)).toEqual(['increase', true, false]);
    expect(at(30900)).toEqual(['increase', false, false]);
    expect(at(29900)).toEqual(['increase', false, true]);
    expect(at(null)).toEqual(['increase', false, true]);
  });

  it('goes by a variant it still holds for when several did the same at the same moment', () => {
    const drop = (id: string, price_cents: number) =>
      variant({ id, price_cents, price_drops: [{ at: hoursAgo(1), from_cents: 200, to_cents: 100 }] });
    const shown = (...variants: ReturnType<typeof variant>[]) => events(product({ variants })).map((i) => i.variant.id);
    expect(shown(drop('over', 200), drop('partly', 150), drop('holds', 100), drop('holds-too', 100))).toEqual([
      'holds',
    ]);
    expect(shown(drop('partly', 150), drop('over', 200))).toEqual(['partly']);
  });

  it('says only the last pre-order opening still holds', () => {
    const p = product({
      variants: [variant({ status: 'PreOrderRegister', preorders_opened: [hoursAgo(50), hoursAgo(4)] })],
    });
    expect(events(p).map((i) => [i.at, i.current])).toEqual([
      [hoursAgo(4), true],
      [hoursAgo(50), false],
    ]);
  });
});
