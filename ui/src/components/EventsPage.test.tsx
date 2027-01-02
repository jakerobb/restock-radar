import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { product, productsResponse, variant } from '../test/fixtures';
import { renderRoute, stubFetch } from '../test/render';

// Noon, so an hour or two ago is today and a day ago is yesterday, wherever the tests run.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

const products = () => [
  product({
    id: 'p1',
    slug: 'g6-pro',
    title: 'G6 Pro',
    type: 'Cameras & Security',
    new_at: hoursAgo(1),
    variants: [variant({ id: 'a', status: 'ComingSoon', price_cents: 49900 })],
  }),
  product({
    id: 'p2',
    slug: 'switch-flex',
    title: 'Switch Flex',
    variants: [
      variant({
        id: 'b',
        status: 'SoldOut',
        price_cents: 12900,
        restocks: [{ at: hoursAgo(4), ended_at: hoursAgo(2), ended_status: 'SoldOut' }],
      }),
    ],
  }),
  product({
    id: 'p3',
    slug: 'u7-pro',
    title: 'U7 Pro',
    variants: [
      variant({
        id: 'c',
        price_cents: 15900,
        price_drops: [{ at: hoursAgo(26), from_cents: 18900, to_cents: 15900, sale: true }],
      }),
    ],
  }),
];

const setup = async (path = '/events') => {
  stubFetch({ 'GET /v1/products': { body: productsResponse({ products: products() }) } });
  const { router } = renderRoute(path);
  await screen.findByRole('region', { name: 'Today' });
  return { user: userEvent.setup(), router };
};

const rows = (day: string) => within(screen.getByRole('region', { name: day })).getAllByRole('listitem');

describe('EventsPage', () => {
  it("lists the last 30 days' events by day, newest first, saying what no longer holds", async () => {
    await setup('/events?over=true');
    expect(screen.getByRole('heading', { level: 1, name: 'Events' })).toBeInTheDocument();
    const [g6, flex] = rows('Today');
    expect(g6).toHaveTextContent('New');
    expect(g6).toHaveTextContent('Cameras & Security · Coming soon');
    expect(within(g6!).getByRole('link', { name: 'G6 Pro' })).toHaveAttribute('href', '/p/us/g6-pro');
    expect(flex).toHaveTextContent('Back in stock');
    expect(flex).toHaveTextContent('Sold out after about 2 hours');
    const [u7] = rows('Yesterday');
    expect(u7).toHaveTextContent('Sale');
    expect(u7).toHaveTextContent('$159$189−16%');
  });

  it('shows only the kinds of event picked, kept in the address', async () => {
    const { user, router } = await setup('/events?over=true');
    const chip = (name: RegExp) => screen.getByRole('button', { name });
    expect(chip(/^In stock 1/)).toHaveAttribute('aria-pressed', 'true');
    await user.click(chip(/^New products/));
    await user.click(chip(/^In stock/));
    expect(router.state.location.search).toEqual({ show: 'sale,drop,increase,preorder', over: true });
    expect(chip(/^New products/)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('region', { name: 'Today' })).toBeNull();
    expect(rows('Yesterday')).toHaveLength(1);
  });

  it('leaves out what no longer holds until the checkbox asks for it, kept in the address', async () => {
    const { user, router } = await setup();
    const box = screen.getByRole('checkbox', { name: /^Show events that no longer hold.* 1$/ });
    expect(box).not.toBeChecked();
    expect(rows('Today')).toHaveLength(1);
    expect(screen.queryByText('Switch Flex')).toBeNull();
    expect(screen.getByRole('button', { name: /^In stock 0/ })).toBeInTheDocument();
    await user.click(box);
    expect(box).toBeChecked();
    expect(router.state.location.search).toEqual({ over: true });
    expect(rows('Today')[1]).toHaveTextContent('Switch Flex');
    expect(screen.getByRole('button', { name: /^In stock 1/ })).toBeInTheDocument();
    await user.click(box);
    expect(router.state.location.search).toEqual({});
    expect(screen.queryByText('Switch Flex')).toBeNull();
  });

  it('keeps a price drop only partly undone, saying what the price is now', async () => {
    const dropped = (slug: string, price_cents: number) =>
      product({
        id: slug,
        slug,
        title: slug,
        variants: [
          variant({ id: slug, price_cents, price_drops: [{ at: hoursAgo(1), from_cents: 32900, to_cents: 29900 }] }),
        ],
      });
    stubFetch({
      'GET /v1/products': {
        body: productsResponse({ products: [dropped('partly', 30900), dropped('undone', 35000)] }),
      },
    });
    renderRoute('/events');
    const today = await screen.findByRole('region', { name: 'Today' });
    expect(today).toHaveTextContent('Now $309, still below $329');
    expect(today).not.toHaveTextContent('undone');
    await userEvent.setup().click(screen.getByRole('checkbox'));
    expect(today).toHaveTextContent('Price back up to $350');
  });

  it('lists price increases, picked by their own button, saying when one was undone', async () => {
    const raised = (slug: string, price_cents: number) =>
      product({
        id: slug,
        slug,
        title: slug,
        variants: [
          variant({
            id: slug,
            price_cents,
            price_increases: [{ at: hoursAgo(1), from_cents: 10000, to_cents: 12000, context: 'Highest price yet.' }],
          }),
        ],
      });
    stubFetch({
      'GET /v1/products': {
        body: productsResponse({
          products: [...products(), raised('holds', 12000), raised('partly', 11000), raised('undone', 9900)],
        }),
      },
    });
    const { router } = renderRoute('/events');
    const user = userEvent.setup();
    await screen.findByRole('region', { name: 'Today' });
    for (const name of [/^New products/, /^In stock/, /^Sales/, /^Price drops/, /^Pre-orders/]) {
      await user.click(screen.getByRole('button', { name }));
    }
    expect(router.state.location.search).toEqual({ show: 'increase' });
    expect(screen.getByRole('button', { name: /^Price increases 2/ })).toHaveAttribute('aria-pressed', 'true');
    const today = screen.getByRole('region', { name: 'Today' });
    const [holds, partly] = rows('Today');
    expect(rows('Today')).toHaveLength(2);
    expect(holds).toHaveTextContent('Price increase');
    expect(holds).toHaveTextContent('Highest price yet.');
    expect(holds).toHaveTextContent('$120$100+20%');
    expect(partly).toHaveTextContent('Now $110, still above $100');
    await user.click(screen.getByRole('checkbox'));
    expect(today).toHaveTextContent('Price back down to $99');
  });

  it('says so when nothing that matches still holds', async () => {
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: products() }) } });
    renderRoute('/events?show=back');
    expect(await screen.findByText('Nothing that matches your event filter still holds.')).toBeInTheDocument();
  });

  it('lists each time a product came back, and how each time ended', async () => {
    const often = product({
      variants: [
        variant({
          status: 'Available',
          restocks: [
            { at: hoursAgo(20 * 24), ended_at: hoursAgo(20 * 24 - 5), ended_status: 'SoldOut' },
            { at: hoursAgo(1) },
          ],
        }),
      ],
    });
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: [often] }) } });
    renderRoute('/events?over=true');
    expect(await screen.findByRole('region', { name: 'Today' })).not.toHaveTextContent('Sold out');
    expect(rows('Monday, Nov 30')[0]).toHaveTextContent('Sold out after about 5 hours');
    expect(screen.getByRole('button', { name: /^In stock 2/ })).toBeInTheDocument();
  });

  it('says a product launched, not that it is back, when it first went on sale', async () => {
    const launched = product({ variants: [variant({ restocks: [{ at: hoursAgo(3), launch: true }] })] });
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: [launched] }) } });
    renderRoute('/events');
    const today = await screen.findByRole('region', { name: 'Today' });
    expect(today).toHaveTextContent('Launched');
    expect(today).not.toHaveTextContent('Back in stock');
  });

  it('starts with the kinds the address names', async () => {
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: products() }) } });
    renderRoute('/events?show=back&over=true');
    expect(await screen.findByRole('region', { name: 'Today' })).toHaveTextContent('Switch Flex');
    expect(rows('Today')).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'Yesterday' })).toBeNull();
  });

  it('says so when nothing happened', async () => {
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: [product()] }) } });
    renderRoute('/events');
    expect(await screen.findByText('Nothing happened in the last 30 days.')).toBeInTheDocument();
  });

  it('says so when nothing matches the filter, or every kind is filtered out', async () => {
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: products() }) } });
    renderRoute('/events?show=preorder');
    expect(
      await screen.findByText('Nothing happened in the last 30 days that matches your event filter.'),
    ).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: /^Pre-orders/ }));
    expect(screen.getByText('All event types are filtered out.')).toBeInTheDocument();
  });
});
