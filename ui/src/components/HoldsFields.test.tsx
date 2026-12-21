import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import type { Product } from '../api/types';
import { summarizePrice, type CatalogRow } from '../lib/catalog';
import { product, variant } from '../test/fixtures';
import { HoldsFields, type Held } from './HoldsFields';
import { EMPTY_RACK_FIELDS } from './RackFinder';

const row = (p: Product): CatalogRow => ({ product: p, derived: null, price: summarizePrice(p) });

const gear = [
  row(
    product({
      id: 'a',
      slug: 'usw-pro-24',
      title: 'Switch Pro 24',
      type: 'Switches',
      variants: [variant({ status: 'SoldOut', price_cents: 49900 })],
    }),
  ),
  row(product({ id: 'b', slug: 'usw-pro-48', title: 'Switch Pro 48', type: 'Switches' })),
  row(product({ id: 'c', slug: 'udm-pro', title: 'Dream Machine Pro', type: 'Gateways' })),
];

function setup(initial: Held[] = []) {
  const onItems = vi.fn();
  function Harness() {
    const [items, setItems] = useState(initial);
    const [fields, setFields] = useState(EMPTY_RACK_FIELDS);
    return (
      <HoldsFields
        gear={gear}
        items={items}
        onItems={(next) => {
          onItems(next);
          setItems(next);
        }}
        fields={fields}
        onFields={setFields}
      />
    );
  }
  render(<Harness />);
  return { onItems, box: screen.getByRole('combobox', { name: 'Equipment to go in it' }) };
}

const options = () => screen.queryAllByRole('option');
const picked = () => screen.queryByRole('list', { name: 'Equipment to go in the rack' });

describe('HoldsFields', () => {
  it('lists what goes in a rack as you type, with price and stock', async () => {
    const { box } = setup();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await userEvent.type(box, 'switch pro');
    expect(options()).toHaveLength(2);
    expect(options()[0]).toHaveTextContent('Switch Pro 24');
    expect(options()[0]).toHaveTextContent('$499');
    expect(options()[0]).toHaveTextContent('Not in stock');
    expect(options()[1]).toHaveTextContent('In stock');
  });

  it('adds the product clicked, and keeps the box ready for the next one', async () => {
    const { box, onItems } = setup();
    await userEvent.type(box, 'dream');
    await userEvent.click(options()[0]!);
    expect(onItems).toHaveBeenLastCalledWith([{ slug: 'udm-pro', qty: 1 }]);
    expect(box).toHaveValue('');
    expect(box).toHaveFocus();
    expect(within(picked()!).getByText('Dream Machine Pro')).toBeInTheDocument();
  });

  it('adds the active match with the arrows and Enter, one more of one already added', async () => {
    const { box, onItems } = setup([{ slug: 'usw-pro-48', qty: 1 }]);
    await userEvent.type(box, 'switch pro');
    expect(options()[1]).toHaveTextContent('1 added');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onItems).toHaveBeenLastCalledWith([{ slug: 'usw-pro-48', qty: 2 }]);
  });

  it('says when nothing matches, and Enter then adds nothing', async () => {
    const { box, onItems } = setup();
    await userEvent.type(box, 'toaster{Enter}');
    expect(screen.getByRole('status')).toHaveTextContent('No product that goes in a rack matches.');
    expect(onItems).not.toHaveBeenCalled();
  });

  it('closes the list on Esc and opens it again with an arrow key', async () => {
    const { box } = setup();
    await userEvent.type(box, 'switch');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });
});
