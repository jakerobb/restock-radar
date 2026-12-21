import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { product, productsResponse, variant } from '../test/fixtures';
import { renderRoute, stubFetch } from '../test/render';

afterEach(() => vi.unstubAllGlobals());

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

const catalog = [
  product({ id: 'p1', slug: 'ucg-fiber', title: 'Cloud Gateway Fiber' }),
  product({ id: 'p2', slug: 'camera', title: 'Camera' }),
];

const setup = async (path = '/', products = catalog) => {
  stubFetch({
    'GET /v1/products': { body: productsResponse({ products }) },
    'GET /v1/derived': { body: [] },
  });
  const { router } = renderRoute(path);
  await screen.findAllByRole('combobox', { name: 'Search products' });
  return { user: userEvent.setup(), router };
};

describe('HomePage', () => {
  it('is one search box, focused and saying what it searches, with the nav bar’s own left out', async () => {
    await setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Restock Radar' })).toBeInTheDocument();
    const boxes = screen.getAllByRole('combobox', { name: 'Search products' });
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toHaveFocus();
    expect(boxes[0]).toHaveAttribute('placeholder', 'Search by name, SKU or slug');
    expect(within(screen.getByRole('banner')).queryByRole('combobox', { name: 'Search products' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Search' })).toBeNull();
  });

  it('goes to the product picked by its slug with the keyboard', async () => {
    const { user, router } = await setup();
    await user.keyboard('ucg-fiber');
    const list = await screen.findByRole('listbox', { name: 'Matching products' });
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.firstChild!.firstChild!.textContent),
    ).toEqual(['Cloud Gateway Fiber']);
    await user.keyboard('{Enter}');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/p/us/ucg-fiber'));
  });

  it('links to the catalog under the box, taking what has been typed', async () => {
    const { user, router } = await setup();
    const link = screen.getByRole('link', { name: 'Advanced search' });
    expect(link).toHaveAttribute('href', '/catalog');
    await user.keyboard('  gateway fiber ');
    expect(link).toHaveAttribute('href', '/catalog?q=gateway+fiber');
    // The open list covers that link, so it has its own.
    const inList = screen.getByRole('link', { name: 'Advanced search for “gateway fiber”' });
    expect(inList).toHaveAttribute('href', '/catalog?q=gateway+fiber');
    await user.click(inList);
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/catalog'));
    expect(await screen.findByRole('searchbox', { name: 'Search products and variants' })).toHaveValue('gateway fiber');
  });

  it("lists what's new lately, the latest first, each linking to its page, and links to all of it", async () => {
    await setup('/', [
      ...catalog,
      product({
        id: 'p3',
        slug: 'switch-flex',
        title: 'Switch Flex',
        variants: [variant({ status: 'Available', price_cents: 12900, restocks: [{ at: hoursAgo(3) }] })],
      }),
      product({
        id: 'p4',
        slug: 'g6-pro',
        title: 'G6 Pro',
        type: 'Cameras & Security',
        new_at: hoursAgo(1),
        variants: [variant({ id: 'g6', status: 'ComingSoon', price_cents: 49900 })],
      }),
      product({
        id: 'p5',
        slug: 'u7-pro',
        title: 'U7 Pro',
        variants: [
          variant({
            id: 'u7',
            price_cents: 15900,
            price_drops: [
              { at: hoursAgo(2), from_cents: 18900, to_cents: 15900, sale: true, context: 'Lowest price in 90 days.' },
            ],
          }),
        ],
      }),
    ]);
    const strip = await screen.findByRole('region', { name: "What's new" });
    expect(within(strip).getByRole('link', { name: 'See all' })).toHaveAttribute('href', '/events');
    const [first, second, third] = within(strip)
      .getAllByRole('listitem')
      .map((li) => within(li).getByRole('link'));
    expect(first).toHaveAttribute('href', '/p/us/g6-pro');
    expect(first).toHaveTextContent('New');
    expect(first).toHaveTextContent('Cameras & Security · Coming soon');
    expect(first).toHaveTextContent('$499');
    expect(first).toHaveTextContent('Listed 1 hour ago');
    expect(second).toHaveAttribute('href', '/p/us/u7-pro');
    expect(second).toHaveTextContent('Sale');
    expect(second).toHaveTextContent('Lowest price in 90 days.');
    expect(second).toHaveTextContent('$159$189−16%');
    expect(second).toHaveTextContent('Dropped 2 hours ago');
    expect(third).toHaveAttribute('href', '/p/us/switch-flex');
    expect(third).toHaveTextContent('$129');
    expect(third).toHaveTextContent('Back 3 hours ago');
    expect(third).not.toHaveTextContent('New');
  });

  it('says a product launched, not that it is back, when it first went on sale', async () => {
    await setup('/', [
      product({ variants: [variant({ status: 'Available', restocks: [{ at: hoursAgo(3), launch: true }] })] }),
    ]);
    const strip = await screen.findByRole('region', { name: "What's new" });
    expect(strip).toHaveTextContent('Launched 3 hours ago');
    expect(strip).not.toHaveTextContent('Back');
  });

  it('has no such list when nothing happened lately', async () => {
    await setup();
    expect(screen.queryByRole('region', { name: "What's new" })).toBeNull();
  });

  it('leaves the full list of products to the catalog, which has the nav bar’s search', async () => {
    await setup('/catalog');
    expect(screen.getByRole('heading', { level: 1, name: 'Catalog' })).toBeInTheDocument();
    expect(within(screen.getByRole('banner')).getByRole('combobox', { name: 'Search products' })).toBeInTheDocument();
  });
});
