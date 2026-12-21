import { render, screen } from '@testing-library/react';
import { product, variant } from '../test/fixtures';
import { ProductSuggestion } from './ProductSuggestion';

describe('ProductSuggestion', () => {
  it('names the product, its type and the note, with the cheapest price and whether it is in stock', () => {
    render(
      <ProductSuggestion
        product={product({
          title: 'Switch Lite',
          type: 'Switches',
          variants: [variant({ id: 'a', price_cents: 12900 }), variant({ id: 'b', price_cents: 10900 })],
        })}
        note="in plan (2)"
      />,
    );
    expect(screen.getByText('Switch Lite')).toBeInTheDocument();
    expect(screen.getByText('Switches · in plan (2)')).toBeInTheDocument();
    expect(screen.getByText('$109')).toBeInTheDocument();
    expect(screen.getByText('In stock')).toBeInTheDocument();
  });

  it('says when no variant is in stock, and leaves out a price the store doesn’t show', () => {
    render(
      <ProductSuggestion
        product={product({
          variants: [variant({ status: 'SoldOut', price_cents: null, price_with_surcharges_cents: null })],
        })}
      />,
    );
    expect(screen.getByText('Not in stock')).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it('marks a sale on the variant whose price it shows, and only that one', () => {
    const sale = variant({ id: 'sale', price_cents: 39900, regular_price_cents: 49900 });
    const { rerender } = render(<ProductSuggestion product={product({ variants: [sale] })} />);
    expect(screen.getByText('$399')).toBeInTheDocument();
    expect(screen.getByText('On sale')).toBeInTheDocument();

    const cheaper = variant({ id: 'cheaper', price_cents: 10900 });
    rerender(<ProductSuggestion product={product({ variants: [sale, cheaper] })} />);
    expect(screen.getByText('$109')).toBeInTheDocument();
    expect(screen.queryByText('On sale')).toBeNull();
  });
});
