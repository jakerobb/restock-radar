import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { scenarioCode } from '../lib/powering';
import { product, productsResponse, stored, variant } from '../test/fixtures';
import { renderRoute, stubFetch } from '../test/render';

// The page is tested against sets of its own, so what the site recommends can change freely. Change
// test/recommendations.json only when what the page can do changes.
vi.mock('../data/recommendations.json', () => import('../test/recommendations.json'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sold = (region: string, slug: string, title: string, cents: number, status = 'Available') =>
  product({
    id: slug,
    region,
    slug,
    title,
    variants: [
      variant({
        id: `${region}-${slug}`,
        sku: slug.toUpperCase(),
        title: '',
        price_cents: cents,
        status,
        currency: region === 'us' ? 'USD' : 'EUR',
      }),
    ],
  });

const mesh = (region: string, variants: [string, string, number, string][]) =>
  product({
    id: 'mesh',
    region,
    slug: 'mesh',
    title: 'Mesh',
    variants: variants.map(([sku, title, cents, status]) =>
      variant({ id: `${region}-${sku}`, sku, title, price_cents: cents, status }),
    ),
  });

async function setup(region = 'us') {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue([region === 'us' ? 'en-US' : 'de-DE']);
  stubFetch({
    'GET /v1/products': {
      body: productsResponse({
        regions: ['us', 'eu'],
        products: [
          sold('us', 'gateway', 'Gateway', 27900),
          sold('us', 'switch', 'Switch', 19900, 'SoldOut'),
          sold('us', 'adapter', 'Adapter', 7900),
          sold('us', 'ap', 'AP', 19900),
          mesh('us', [
            ['MESH-US', 'Single Unit', 19900, 'Available'],
            ['MESH-3-US', '3-Pack', 55900, 'SoldOut'],
          ]),
          // The European store has no adapter.
          sold('eu', 'gateway', 'Gateway', 25000),
          sold('eu', 'switch', 'Switch', 17900),
          sold('eu', 'ap', 'AP', 17900),
          mesh('eu', [['MESH-EU', 'Single Unit', 17900, 'Available']]),
        ],
      }),
    },
  });
  renderRoute('/recommendations');
  return within(await screen.findByRole('region', { name: 'Sample Kit' }));
}

describe('RecommendationsPage', () => {
  it('opens on the Network sets, and the selector shows the others', async () => {
    await setup();
    const selector = within(screen.getByRole('navigation', { name: 'Recommendations for' }));
    expect(selector.getByRole('link', { name: 'Network' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('region', { name: 'Camera Kit' })).not.toBeInTheDocument();

    await userEvent.click(selector.getByRole('link', { name: 'Protect' }));
    expect(await screen.findByRole('region', { name: 'Camera Kit' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Sample Kit' })).not.toBeInTheDocument();
    expect(selector.getByRole('link', { name: 'Protect' })).toHaveAttribute('aria-current', 'page');
    expect(selector.getByRole('link', { name: 'Network' })).not.toHaveAttribute('aria-current');

    await userEvent.click(selector.getByRole('link', { name: 'Both' }));
    expect(await screen.findByRole('region', { name: 'Combined Kit' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Camera Kit' })).not.toBeInTheDocument();
    expect(selector.getByRole('link', { name: 'Both' })).toHaveAttribute('aria-current', 'page');
  });

  it('has a card for each set, with its title and its text as Markdown', async () => {
    const card = await setup();
    expect(card.getByText('bold').tagName).toBe('STRONG');
    expect(card.getByRole('link', { name: 'link' })).toHaveAttribute('href', '/about');
    expect(card.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['one', 'two']);
    expect(screen.getByRole('region', { name: 'Another Kit' })).toHaveTextContent('Its text.');
  });

  it("shows each product's quantity, price and stock in the current region, and the total", async () => {
    const card = await setup();
    const rows = card
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.textContent);
    expect(rows).toEqual([
      '1 ×GatewayIn stock$279',
      '1 ×SwitchSold out$199',
      '1 ×AdapterIn stock$79',
      '3 ×APIn stock$199',
    ]);
    expect(card.getByText('$1,154')).toBeInTheDocument();
  });

  it('adds the whole set to the plan, with its quantities and the switch on its adapter', async () => {
    const card = await setup();
    await userEvent.click(card.getByRole('button', { name: 'Add to Plan' }));
    expect(stored('lines')).toEqual([
      'us/gateway:GATEWAY:1:27900',
      'us/switch:SWITCH:1:19900',
      'us/adapter:ADAPTER:1:7900',
      'us/ap:AP:3:19900',
    ]);
    expect(stored('powering')).toEqual({ 'us/switch:SWITCH': scenarioCode('210W AC adapter input') });
    expect(card.getByRole('status')).toHaveTextContent('Added to “My Plan”.');
    expect(screen.getByRole('link', { name: 'Plan (6)' })).toBeInTheDocument();
  });

  it("names what the region's store doesn't sell, and adds the rest", async () => {
    const card = await setup('eu');
    // Named as the US store names it.
    expect(card.getByText('Adapter')).toBeInTheDocument();
    expect(card.getByText('Not in the Europe store')).toBeInTheDocument();
    expect(card.getByText('without the product with no price')).toBeInTheDocument();
    await userEvent.click(card.getByRole('button', { name: 'Add to Plan' }));
    expect(stored('lines')).toEqual(['eu/gateway:GATEWAY:1:25000', 'eu/switch:SWITCH:1:17900', 'eu/ap:AP:3:17900']);
    // With no adapter to power it, how the switch is powered is left to be chosen.
    expect(stored('powering')).toEqual({});
  });

  it('takes the variant a set asks for, even when another is cheaper or in stock', async () => {
    await setup();
    const card = within(screen.getByRole('region', { name: 'Pack Kit' }));
    expect(card.getAllByRole('row')[1]!.textContent).toBe('1 ×Mesh3-PackSold out$559');
    await userEvent.click(card.getByRole('button', { name: 'Add to Plan' }));
    expect(stored('lines')).toEqual(['us/mesh:MESH-3-US:1:55900']);
  });

  it("doesn't put another variant in its place where a store lacks it", async () => {
    await setup('eu');
    const card = within(screen.getByRole('region', { name: 'Pack Kit' }));
    expect(card.getAllByRole('row')[1]!.textContent).toBe('1 ×Mesh3-PackNot in the Europe storen/a');
    expect(card.getByRole('button', { name: 'Add to Plan' })).toBeDisabled();
  });
});
