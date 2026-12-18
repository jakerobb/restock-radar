import { describeChange } from './changes';
import type { VariantState } from './history';

const state = (status: string, cents: number | null, base = cents): VariantState => ({ status, cents, base });
const describe_ = (before: VariantState, after: VariantState) => describeChange({ time: 0, before, after }, 'USD');

describe('describeChange', () => {
  it('names a stock change and a price change together', () => {
    expect(describe_(state('SoldOut', 10000), state('Available', 9000))).toEqual([
      'Stock: Sold out → In stock',
      'Price: $100.00 → $90.00',
    ]);
  });

  it('adds the reason for a price change', () => {
    const event = { time: 0, before: state('Available', 500), after: state('Available', 600), reason: 'Sale ended' };
    expect(describeChange(event, 'USD')).toEqual(['Price: $5.00 → $6.00', 'Sale ended']);
  });

  it('says when a variant is delisted and relisted', () => {
    expect(describe_(state('Available', 500), state('', null))).toEqual(['No longer listed']);
    expect(describe_(state('', null), state('Available', 500))).toEqual(['Listed again: In stock, $5.00']);
  });

  it('reports a base price change hidden by an unchanged total', () => {
    expect(describe_(state('Available', 500, 400), state('Available', 500, 450))).toEqual([
      'Price before surcharges: $4.00 → $4.50',
    ]);
  });

  it('gives no previous stock where it was never observed', () => {
    expect(describe_(state('', 500), state('Available', 500))).toEqual(['Stock: In stock']);
  });
});
