import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { variant } from '../test/fixtures';
import { VariantRow } from './VariantRow';

function renderRow(overrides: Parameters<typeof variant>[0]) {
  render(
    <table>
      <tbody>
        <VariantRow variant={variant(overrides)} />
      </tbody>
    </table>,
  );
}

describe('VariantRow', () => {
  it('says what changed before when', () => {
    renderRow({ last_change: 'Memory surcharge added' });
    expect(screen.getByText(/^Memory surcharge added/)).toHaveTextContent(/^Memory surcharge added just now$/);
  });

  it('says whether a price change was notable', () => {
    renderRow({ last_change: 'Price dropped', last_change_context: 'Lowest price in 90 days.' });
    expect(screen.getByText('Lowest price in 90 days.')).toBeInTheDocument();
  });

  it('says how its restocks have gone as of now, not when they happened', () => {
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const day = 86_400_000;
    renderRow({
      status: 'SoldOut',
      first_seen: ago(100 * day),
      restocks: [
        { at: ago(14 * day), ended_at: ago(14 * day - 20 * 60_000), ended_status: 'SoldOut' },
        { at: ago(13 * day), ended_at: ago(13 * day - 6 * 60_000), ended_status: 'SoldOut' },
      ],
    });
    expect(
      screen.getByText('Sold out after about 6 minutes. Back in stock 2 times in the last 30 days.'),
    ).toBeInTheDocument();
  });

  it('shows only when if what changed is unknown', () => {
    renderRow({});
    expect(screen.getByText('just now')).toBeInTheDocument();
  });
});
