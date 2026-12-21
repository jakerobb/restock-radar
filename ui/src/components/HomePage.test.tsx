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

  it('lists what came back into stock lately, each linking to its page', async () => {
    await setup('/', [
      ...catalog,
      product({
        id: 'p3',
        slug: 'switch-flex',
        title: 'Switch Flex',
        variants: [variant({ status: 'Available', price_cents: 12900, restocks: [{ at: hoursAgo(3) }] })],
      }),
    ]);
    const strip = await screen.findByRole('region', { name: 'Just restocked' });
    const link = within(strip).getByRole('link', { name: /Switch Flex/ });
    expect(link).toHaveAttribute('href', '/p/us/switch-flex');
    expect(link).toHaveTextContent('$129');
    expect(link).toHaveTextContent('Back 3 hours ago');
  });

  it('has no restock list when nothing came back lately', async () => {
    await setup();
    expect(screen.queryByRole('region', { name: 'Just restocked' })).toBeNull();
  });

  it('leaves the full list of products to the catalog, which has the nav bar’s search', async () => {
    await setup('/catalog');
    expect(screen.getByRole('heading', { level: 1, name: 'Catalog' })).toBeInTheDocument();
    expect(within(screen.getByRole('banner')).getByRole('combobox', { name: 'Search products' })).toBeInTheDocument();
  });
});
