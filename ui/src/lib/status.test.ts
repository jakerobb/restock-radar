import { variant } from '../test/fixtures';
import { availabilityNotes, expectedLabel, statusInfo, summarizeVariants, variantName } from './status';

describe('statusInfo', () => {
  it('maps known statuses', () => {
    expect(statusInfo('Available')).toEqual({ label: 'In stock', tone: 'ok' });
    expect(statusInfo('SoldOut')).toEqual({ label: 'Sold out', tone: 'bad' });
    expect(statusInfo('ComingSoon')).toEqual({ label: 'Coming soon', tone: 'warn' });
    expect(statusInfo('PreOrderRegister')).toEqual({ label: 'Available for pre-order', tone: 'info' });
    expect(statusInfo('RegionNotAvailable')).toEqual({ label: 'Distributors only', tone: 'neutral' });
  });
  it('passes unknown statuses through as a warning', () => {
    expect(statusInfo('Backordered')).toEqual({ label: 'Backordered', tone: 'warn' });
  });
});

describe('summarizeVariants', () => {
  const inStock = variant({ id: 'a' });
  const soldOut = variant({ id: 'b', status: 'SoldOut' });

  it('summarizes all, none, and some', () => {
    expect(summarizeVariants([inStock, inStock]).label).toBe('In stock');
    expect(summarizeVariants([soldOut, soldOut]).label).toBe('Sold out');
    expect(summarizeVariants([inStock, soldOut])).toEqual({ label: '1 of 2 in stock', tone: 'warn' });
  });

  it('reports a shared status that is not stock-related as itself', () => {
    const soon = variant({ id: 'c', status: 'ComingSoon' });
    expect(summarizeVariants([soon, soon])).toEqual({ label: 'Coming soon', tone: 'warn' });
    expect(summarizeVariants([soon, soldOut])).toEqual({ label: '0 of 2 in stock', tone: 'warn' });
  });
});

describe('expectedLabel', () => {
  const now = new Date(2026, 11, 16, 12).getTime();
  const at = (date: string, precision: string) =>
    variant({ status: 'ComingSoon', available_from: { date, precision } });
  it('words a date as the store does at each precision', () => {
    expect(expectedLabel(at('2026-12-21', 'date'), now)).toBe('Dec 21');
    expect(expectedLabel(at('2026-12-21', 'week'), now)).toBe('week of Dec 21');
    expect(expectedLabel(at('2027-01-31', 'month'), now)).toBe('Jan 2027');
    expect(expectedLabel(at('2026-12-31', 'quarter'), now)).toBe('Q4 2026');
    expect(expectedLabel(at('2027-03-31', 'quarter'), now)).toBe('Q1 2027');
  });
  it('leaves out a date that has passed, as the store does, but not today', () => {
    expect(expectedLabel(at('2026-12-15', 'date'), now)).toBeNull();
    expect(expectedLabel(at('2026-12-16', 'date'), now)).toBe('Dec 16');
  });
  it("gives a pre-order's launch date to the month, ahead of the tags", () => {
    const pre = variant({
      status: 'PreOrderRegister',
      preorder: { launch_date: '2027-01-31', queue_full: false },
      available_from: { date: '2027-01-31', precision: 'date' },
    });
    expect(expectedLabel(pre, now)).toBe('Jan 2027');
  });
  it("says nothing of what it doesn't understand", () => {
    expect(expectedLabel(variant(), now)).toBeNull();
    expect(expectedLabel(at('2027-01-31', 'year'), now)).toBeNull();
    expect(expectedLabel(at('soon', 'date'), now)).toBeNull();
  });
});

describe('availabilityNotes', () => {
  const now = new Date(2026, 11, 16, 12).getTime();
  const pre = { launch_date: '2027-01-31', customer_cap: 2, window_hours: 36, queue_full: false };
  it('says when a pre-order is expected and how it works', () => {
    expect(availabilityNotes(variant({ status: 'PreOrderRegister', preorder: pre }), now)).toEqual([
      'expected Jan 2027',
      'limit 2',
      '36 h to buy when ready',
    ]);
    expect(
      availabilityNotes(variant({ status: 'PreOrderRegister', preorder: { ...pre, queue_full: true } }), now)[0],
    ).toBe('pre-orders full');
  });
  it('says when something coming soon is expected', () => {
    expect(
      availabilityNotes(
        variant({ status: 'ComingSoon', available_from: { date: '2026-12-31', precision: 'quarter' } }),
        now,
      ),
    ).toEqual(['expected Q4 2026']);
  });
  it('says nothing once it is in stock', () => {
    expect(
      availabilityNotes(
        variant({ status: 'Available', available_from: { date: '2027-01-31', precision: 'month' } }),
        now,
      ),
    ).toEqual([]);
  });
});

describe('variantName', () => {
  it('replaces a "Default" title with the SKU', () => {
    expect(variantName(variant({ title: 'Default', sku: 'UCG-Fiber' }))).toEqual({ title: 'UCG-Fiber' });
  });
  it('keeps real titles and shows the SKU beneath', () => {
    expect(variantName(variant({ title: 'Black', sku: 'X-B' }))).toEqual({ title: 'Black', sku: 'X-B' });
  });
});
