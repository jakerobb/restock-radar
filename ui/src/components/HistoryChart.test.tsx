import { render, screen } from '@testing-library/react';
import type { HistoryModel } from '../lib/history';
import { HistoryChart } from './HistoryChart';

const model = (cents: number): HistoryModel => ({
  start: Date.parse('2026-12-01T00:00:00Z'),
  end: Date.parse('2026-12-31T00:00:00Z'),
  bands: [],
  runs: [],
  events: [],
  priceRange: { min: cents, max: cents },
});

/** Where the plot starts, which is how much room the price labels have. */
function plotLeft(cents: number, currency: string): number {
  const { unmount } = render(<HistoryChart model={model(cents)} currency={currency} label="Prices" />);
  const left = Number(screen.getByRole('group', { name: 'Prices' }).querySelector('rect')!.getAttribute('x'));
  unmount();
  return left;
}

describe('HistoryChart', () => {
  it('gives a long price more room, and a short one the usual', () => {
    expect(plotLeft(19900, 'USD')).toBe(52);
    expect(plotLeft(199900, 'USD')).toBe(52);
    expect(plotLeft(3523900, 'INR')).toBeGreaterThan(52);
    expect(plotLeft(183300, 'AED')).toBeGreaterThan(plotLeft(40000, 'AED'));
  });
});
