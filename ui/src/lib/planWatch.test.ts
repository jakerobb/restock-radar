import type { PlanWatch } from '../api/alerts';
import { product, variant } from '../test/fixtures';
import type { NamedPlan } from './planStore';
import {
  MAX_WATCH_LINES,
  markWatchedHere,
  unmarkWatchedHere,
  watchedHere,
  watchLines,
  watchMatches,
  watchSteps,
} from './planWatch';

const widget = product({ id: 'p1', slug: 'widget', region: 'us', variants: [variant({ sku: 'W-BLK' })] });
const gadget = product({ id: 'p2', slug: 'gadget', region: 'eu', variants: [variant({ sku: 'G-1' })] });
const products = new Map([widget, gadget].map((p) => [`${p.region}/${p.slug}`, p]));
const line = (ref: string, sku: string, qty: number, owned?: number) => ({
  ref,
  sku,
  qty,
  addedCents: null,
  ...(owned ? { owned } : {}),
});

const plan = (id: string, lines = [line('us/widget', 'W-BLK', 2)], name = 'Office'): NamedPlan => ({
  id,
  name,
  lines,
  hosting: {},
  powering: {},
  plugs: {},
  devices: [],
});
const watch = (key: string, over: Partial<PlanWatch> = {}): PlanWatch => ({
  id: `w-${key}`,
  key,
  name: 'Office',
  lines: [{ product: 'p1', sku: 'W-BLK', region: 'us', qty: 2 }],
  events: { buyable: true, line_back: false, line_price_drop: false },
  paused: false,
  created_at: 'x',
  updated_at: 'x',
  ...over,
});

describe('watchLines', () => {
  it('holds what is still to buy, by product id, and counts what it leaves out', () => {
    const got = watchLines(
      [line('us/widget', 'W-BLK', 3, 1), line('eu/gadget', 'G-1', 2, 2), line('us/gone', 'X', 1)],
      products,
    );
    expect(got).toEqual({ lines: [{ product: 'p1', sku: 'W-BLK', region: 'us', qty: 2 }], skipped: 1 });
  });

  it(`holds at most ${MAX_WATCH_LINES} lines`, () => {
    const many = Array.from({ length: MAX_WATCH_LINES + 2 }, (_, i) => line('us/widget', `S-${i}`, 1));
    const got = watchLines(many, products);
    expect(got.lines).toHaveLength(MAX_WATCH_LINES);
    expect(got.skipped).toBe(2);
  });
});

describe('watchMatches', () => {
  it('ignores the order of lines but not their quantities or the name', () => {
    const lines = [
      { product: 'p1', sku: 'A', region: 'us', qty: 1 },
      { product: 'p2', sku: 'B', region: 'eu', qty: 2 },
    ];
    expect(watchMatches({ name: 'X', lines }, 'X', [...lines].reverse())).toBe(true);
    expect(watchMatches({ name: 'X', lines }, 'Y', lines)).toBe(false);
    expect(watchMatches({ name: 'X', lines }, 'X', [lines[0]!, { ...lines[1]!, qty: 3 }])).toBe(false);
  });
});

describe('watchSteps', () => {
  it('sends changed plans again, deletes those gone from here or with nothing to buy, and leaves other devices alone', () => {
    const plans = [plan('same'), plan('renamed', undefined, 'Home'), plan('owned', [line('us/widget', 'W-BLK', 2, 2)])];
    const watches = [watch('same'), watch('renamed'), watch('owned'), watch('deleted'), watch('elsewhere')];
    const steps = watchSteps(watches, plans, products, new Set(['deleted']));
    expect(steps.map((s) => [s.kind, s.watch.key])).toEqual([
      ['send', 'renamed'],
      ['delete', 'owned'],
      ['delete', 'deleted'],
    ]);
  });
});

describe('the plans watched here', () => {
  it('are remembered across loads', () => {
    markWatchedHere('a');
    markWatchedHere('b');
    unmarkWatchedHere('a');
    expect([...watchedHere()]).toEqual(['b']);
  });
});
