import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { product, productsResponse, variant } from '../test/fixtures';
import { renderRoute, stubFetch } from '../test/render';

afterEach(() => vi.unstubAllGlobals());

const catalog = [
  product({ id: 'p1', slug: 'switch-pro', title: 'Switch Pro' }),
  product({
    id: 'p2',
    slug: 'switch-lite',
    title: 'Switch Lite',
    variants: [
      variant({ id: 'v-out', status: 'SoldOut', price_cents: 9900 }),
      variant({ id: 'v-in', status: 'Available', price_cents: 10900 }),
    ],
  }),
  product({ id: 'p3', slug: 'camera', title: 'Camera' }),
  product({ id: 'p4', slug: 'switch-eu', title: 'Switch Europe', region: 'eu' }),
];

// jsdom applies no CSS, so the wide screen's box is always there; the magnifying glass opens a second one.
const setup = async () => {
  stubFetch({
    'GET /v1/products': { body: productsResponse({ regions: ['us', 'eu'], products: catalog }) },
    'GET /v1/derived': { body: [] },
  });
  const { router } = renderRoute('/about');
  const box = await screen.findByRole('combobox', { name: 'Search products' });
  return { user: userEvent.setup(), router, box };
};

const options = () => {
  const list = screen.queryByRole('listbox', { name: 'Matching products' });
  return list ? within(list).queryAllByRole('option') : [];
};
// Each option's first part is the name over the type; the name comes first in it.
const titles = () => options().map((o) => o.firstChild!.firstChild!.textContent);

describe('NavSearch', () => {
  it("lists the region's matches as you type and goes to the one picked with the arrows and Enter", async () => {
    const { user, router, box } = await setup();
    await user.type(box, 'switch');
    await vi.waitFor(() => expect(titles()).toEqual(['Switch Lite', 'Switch Pro']));
    await user.keyboard('{ArrowDown}{Enter}');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/p/us/switch-pro'));
    expect(box).toHaveValue('');
    expect(options()).toEqual([]);
  });

  it("shows each match's price and whether it is in stock", async () => {
    const { user, box } = await setup();
    await user.type(box, 'switch lite');
    const [lite] = await vi.waitFor(() => {
      expect(options()).toHaveLength(1);
      return options();
    });
    // The price is the cheapest variant in stock's.
    expect(lite).toHaveTextContent('$109');
    expect(within(lite!).getByText('In stock')).toBeInTheDocument();
  });

  it('goes to the one clicked', async () => {
    const { user, router, box } = await setup();
    await user.type(box, 'cam');
    await user.click(await screen.findByRole('option', { name: /Camera/ }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/p/us/camera'));
    expect(box).toHaveValue('');
  });

  it('says when nothing matches, and closes the list on Esc and on leaving', async () => {
    const { user, box } = await setup();
    await user.type(box, 'zzz');
    expect(await screen.findByText('Nothing matches.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByText('Nothing matches.')).not.toBeInTheDocument();
    await user.type(box, 'z');
    expect(screen.getByText('Nothing matches.')).toBeInTheDocument();
    await user.tab();
    expect(screen.queryByText('Nothing matches.')).not.toBeInTheDocument();
  });

  it('opens a box from the magnifying glass, and closes it on Esc and once a product is picked', async () => {
    const { user, router } = await setup();
    const button = screen.getByRole('button', { name: 'Search' });
    const boxes = () => screen.getAllByRole('combobox', { name: 'Search products' });

    await user.click(button);
    expect(boxes()).toHaveLength(2);
    expect(boxes()[1]).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(boxes()).toHaveLength(1);
    expect(button).toHaveFocus();

    await user.click(button);
    await user.type(boxes()[1]!, 'camera');
    await user.click(await screen.findByRole('option', { name: /Camera/ }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/p/us/camera'));
    expect(boxes()).toHaveLength(1);
  });
});
