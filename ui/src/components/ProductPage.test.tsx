import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetRegionChoice } from '../hooks/useRegion';
import type { Product, ProductSpecsResponse, SpecEntry } from '../api/types';
import { derived, historyResponse, port, product, productsResponse, statusResponse, variant } from '../test/fixtures';
import { renderRoute, signedInMe, stubFetch } from '../test/render';
import { encodeComparison } from '../lib/compareShare';
import { getCompared, setCompared } from '../lib/compareStore';

const entry = (o: Partial<SpecEntry>): SpecEntry => ({
  section_id: 'hw',
  section: 'Hardware',
  section_type: 'Standard',
  feature_id: 'f',
  label: 'Thing',
  kind: 'text',
  value: 'x',
  origin: 'published',
  ...o,
});

const specsResponse = (o: Partial<ProductSpecsResponse> = {}): ProductSpecsResponse => ({
  region: 'us',
  id: 'p1',
  slug: 'widget',
  title: 'Widget',
  category: 'switching-professional',
  specs: [
    entry({ label: 'Form Factor', value: 'Rack mount (1U)' }),
    entry({
      label: 'IDS/IPS Throughput',
      value: '8+ Gbps',
      origin: 'override',
      published_value: '5 Gbps',
      stale: true,
      feature_id: 'g',
    }),
    entry({ label: 'Teardown finding', value: 'Has a spare header', origin: 'added', feature_id: 'h' }),
    entry({
      section_id: 'ov',
      section: 'Grid overview',
      section_type: 'Overview',
      label: 'Repeated',
      value: 'should not show',
    }),
  ],
  overrides: [
    {
      id: 7,
      region: 'us',
      slug: 'widget',
      action: 'set',
      section: 'Hardware',
      group: '',
      label: 'IDS/IPS Throughput',
      kind: 'text',
      value: '8+ Gbps',
      note: '',
      source_url: 'https://example.com/teardown',
      reason: 'Measured in a teardown',
      status: 'overrides',
      stale: true,
      published_now: '6 Gbps',
    },
  ],
  derived: derived({
    known: { ports: true, poe: true, radios: true, rack: true, dims: true },
    ports: [
      port({
        label: '10 GbE RJ45',
        count: 2,
        max_speed_mbps: 10000,
        speeds_mbps: [10000, 1000],
        poe_class: 'PoE++',
        poe_direction: 'out',
        poe_watts: 60,
      }),
    ],
    rack: { mountable: true, units: 1, full_depth: false },
    power: [
      { kind: 'ac', poe_class: '', detail: 'Universal input, 100–240V AC' },
      { kind: 'poe', poe_class: 'PoE+', detail: 'PoE+' },
    ],
    dims: { min_mm: 44, mid_mm: 300, max_mm: 442, round: false },
    metrics: [{ name: 'ids_ips_throughput_mbps', value: 8000, unit: 'Mbps', at_least: true, raw: '8+ Gbps' }],
    overridden: {
      ports: false,
      poe_budget: false,
      radios: false,
      rack: false,
      dims: false,
      metrics: [
        {
          name: 'ids_ips_throughput_mbps',
          published: { name: 'ids_ips_throughput_mbps', value: 5000, unit: 'Mbps', at_least: false, raw: '5 Gbps' },
        },
      ],
    },
  }),
  ...o,
});

describe('ProductPage', () => {
  it('adds the product to the comparison already being put together', async () => {
    stubFetch({
      'GET /v1/products': {
        body: productsResponse({
          products: [
            product({ slug: 'widget', title: 'Widget' }),
            product({ id: 'p2', slug: 'other', title: 'Other' }),
          ],
        }),
      },
      'GET /v1/products/us/widget/specs': { body: specsResponse() },
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/derived': { body: [] },
    });
    setCompared(['us/other']);
    renderRoute('/p/us/widget');

    await userEvent.click(await screen.findByRole('link', { name: 'Compare with…' }));
    await waitFor(() => expect(getCompared()).toEqual(['us/other', 'us/widget']));
  });

  describe('alternatives', () => {
    const gateway = (slug: string, title: string, cents: number, status = 'Available') =>
      product({ id: slug, slug, title, type: 'Gateways', variants: [variant({ status, price_cents: cents })] });
    const specsOf = (slug: string, mbps: number) =>
      derived({
        slug,
        known: { ports: false, poe: false, radios: false, rack: true, dims: false },
        rack: { mountable: slug === 'widget', units: 0, full_depth: false },
        metrics: [{ name: 'ids_ips_throughput_mbps', value: mbps, unit: 'Mbps', at_least: false, raw: '' }],
      });
    const stub = (own: Product, others: Product[]) =>
      stubFetch({
        'GET /v1/products': { body: productsResponse({ products: [own, ...others] }) },
        'GET /v1/products/us/widget/specs': {
          body: specsResponse({ specs: [], overrides: [], derived: specsOf('widget', 5000) }),
        },
        'GET /v1/history?days=90': { body: historyResponse() },
        'GET /v1/derived': { body: [specsOf('widget', 5000), ...others.map((o) => specsOf(o.slug, 4000))] },
      });

    it('lists what is in stock with similar specs when the product is sold out, and how each differs', async () => {
      stub(gateway('widget', 'Widget', 20000, 'SoldOut'), [gateway('gadget', 'Gadget', 25000)]);
      renderRoute('/p/us/widget');

      const card = await screen.findByRole('region', { name: 'Alternatives' });
      expect(card).toHaveTextContent('In stock now.');
      expect(within(card).getByRole('link', { name: 'Gadget' })).toHaveAttribute('href', '/p/us/gadget');
      expect(card).toHaveTextContent('IDS/IPS throughput: 4000 Mbps, not 5000 Mbps');
      expect(within(card).getByRole('listitem')).toHaveTextContent(/Rack-mount: no(?!, not)/);
      expect(card).toHaveTextContent('$50 more');
    });

    it('says what is the same when nothing compared differs, and links to all the specs of both', async () => {
      const camera = (slug: string, title: string, num: number, cents: number) =>
        product({
          id: slug,
          slug,
          title,
          type: 'Cameras & Security',
          category: 'physical-security-bullet',
          variants: [variant({ id: slug, num, price_cents: cents })],
        });
      const both = ['widget', 'gadget'].map((slug) =>
        derived({ slug, metrics: [{ name: 'camera_megapixels', value: 8, unit: 'MP', at_least: false, raw: '' }] }),
      );
      const products = [camera('widget', 'Widget', 1, 20000), camera('gadget', 'Gadget', 2, 5000)];
      stubFetch({
        'GET /v1/products': { body: productsResponse({ products }) },
        'GET /v1/products/us/widget/specs': { body: specsResponse({ specs: [], overrides: [], derived: both[0] }) },
        'GET /v1/history?days=90': { body: historyResponse() },
        'GET /v1/derived': { body: both },
      });
      renderRoute('/p/us/widget');

      const card = await screen.findByRole('region', { name: 'Alternatives' });
      expect(within(card).getByRole('listitem')).toHaveTextContent('Same resolution');
      expect(within(card).getByRole('link', { name: 'Compare all specs with Gadget' })).toHaveAttribute(
        'href',
        `/compare/${encodeComparison(['us/widget', 'us/gadget'], products)}`,
      );
    });

    it('lists only what costs less when the product is in stock, the first few until asked for the rest', async () => {
      stub(gateway('widget', 'Widget', 20000), [
        ...[1, 2, 3, 4, 5, 6].map((n) => gateway(`cheap-${n}`, `Cheap ${n}`, 15000 + n * 100)),
        gateway('dear', 'Dear', 25000),
      ]);
      renderRoute('/p/us/widget');

      const card = await screen.findByRole('region', { name: 'Alternatives' });
      expect(card).toHaveTextContent('In stock for less.');
      expect(within(card).getAllByRole('listitem')).toHaveLength(4);
      await userEvent.click(within(card).getByRole('button', { name: 'Show 2 more' }));
      expect(within(card).getAllByRole('listitem')).toHaveLength(6);
      expect(within(card).queryByText('Dear')).not.toBeInTheDocument();
    });
  });

  it('shows the product, what is derived from its specs, and the specification with overrides beside the published value', async () => {
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: [product({ slug: 'widget', title: 'Widget' })] }) },
      'GET /v1/products/us/widget/specs': { body: specsResponse() },
      'GET /v1/history?days=90': { body: historyResponse() },
    });
    renderRoute('/p/us/widget');

    expect(await screen.findByRole('heading', { level: 1, name: 'Widget' })).toBeInTheDocument();
    const glance = await screen.findByRole('region', { name: 'At a glance' });
    expect(glance).toHaveTextContent('2 × 10 GbE RJ45 (10 GbE / 1 GbE) · PoE++ out, 60 W');
    expect(glance).toHaveTextContent('Rack-mount, 1U');
    expect(glance).toHaveTextContent('Powered by');
    expect(glance).toHaveTextContent('AC · Universal input, 100–240V AC'); // the published line, when it says more than the label
    expect(glance).toHaveTextContent('PoE+'); // and nothing repeated when it says no more
    expect(glance).toHaveTextContent('44 × 300 × 442 mm');
    expect(glance).toHaveTextContent('IDS/IPS throughput: ≥ 8000 Mbps');
    expect(glance).toHaveTextContent('overridden, published 5000 Mbps');

    const hardware = screen.getByRole('region', { name: 'Hardware' });
    expect(hardware).toHaveTextContent('8+ Gbps');
    expect(hardware).toHaveTextContent('Overridden, published value changed');
    expect(hardware).toHaveTextContent('Published: 5 Gbps');
    expect(hardware).toHaveTextContent('Added');
    // The grid overview repeats other sections, so it isn't shown again.
    expect(screen.queryByText('should not show')).not.toBeInTheDocument();

    const overrides = screen.getByRole('region', { name: 'Corrections to the published specification' });
    expect(overrides).toHaveTextContent('Measured in a teardown');
    expect(within(overrides).getByRole('link', { name: 'source' })).toHaveAttribute(
      'href',
      'https://example.com/teardown',
    );
  });

  it('leaves out of At a glance what the specs do not state', async () => {
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: [product({ slug: 'widget', title: 'Widget' })] }) },
      'GET /v1/products/us/widget/specs': {
        body: specsResponse({
          derived: derived({ power: [{ kind: 'ac', poe_class: '', detail: 'Universal input' }] }),
        }),
      },
      'GET /v1/history?days=90': { body: historyResponse() },
    });
    renderRoute('/p/us/widget');

    const glance = await screen.findByRole('region', { name: 'At a glance' });
    expect(glance).toHaveTextContent('Powered by');
    for (const label of ['Ports', 'Rack', 'Dimensions', 'not stated']) {
      expect(glance).not.toHaveTextContent(label);
    }
  });

  it('says so for a product that is not tracked', async () => {
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: [] }) },
      'GET /v1/products/us/nope/specs': { status: 404, body: { error: 'unknown product' } },
      'GET /v1/history?days=90': { body: historyResponse() },
    });
    renderRoute('/p/us/nope');
    expect(await screen.findByRole('alert')).toHaveTextContent("We aren't tracking a product called us/nope");
  });

  it('shows what is known for a product with no specification yet', async () => {
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: [product({ slug: 'widget', title: 'Widget' })] }) },
      'GET /v1/products/us/widget/specs': { body: specsResponse({ specs: [], overrides: [], derived: null }) },
      'GET /v1/history?days=90': { body: historyResponse() },
    });
    renderRoute('/p/us/widget');
    expect(await screen.findByText('No specification has been collected for this product yet.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'At a glance' })).not.toBeInTheDocument();
  });
});

describe('a product with no tech specs', () => {
  const gaps = (o: object = {}) => ({
    products: [
      {
        region: 'us',
        id: 'p1',
        slug: 'widget',
        title: 'Widget',
        category: 'accessories',
        fetched_at: '2026-11-15T10:00:00Z',
        published: false,
        not_expected: false,
      },
    ],
    not_expected: [],
    ...o,
  });
  const routes = (g: object) => ({
    'GET /v1/products': { body: productsResponse({ products: [product({ slug: 'widget', title: 'Widget' })] }) },
    'GET /v1/products/us/widget/specs': { body: specsResponse({ specs: [], derived: null, overrides: [] }) },
    'GET /v1/history?days=90': { body: historyResponse() },
    'GET /v1/specs/gaps': { body: g },
  });

  it('says the store publishes none, and lets an editor mark it as having none to expect', async () => {
    const calls = stubFetch({
      ...routes(gaps()),
      'PUT /v1/specs/not-expected': { body: { slug: 'widget', reason: '', created_at: '2026-11-15T10:00:00Z' } },
    });
    renderRoute('/p/us/widget');
    expect(await screen.findByText(/The store publishes no tech specs for this product/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'No specs expected for this' }));
    expect(
      calls.some(
        (c) => c.key === 'PUT /v1/specs/not-expected' && c.body === JSON.stringify({ slug: 'widget', reason: '' }),
      ),
    ).toBe(true);
  });

  it('says so when the store publishes specs but nothing usable came of them (the OCD panels)', async () => {
    stubFetch(
      routes(
        gaps({
          products: [
            {
              region: 'us',
              id: 'p1',
              slug: 'widget',
              title: 'Widget',
              category: '',
              fetched_at: '2026-11-15T10:00:00Z',
              published: true,
              not_expected: false,
            },
          ],
        }),
      ),
    );
    renderRoute('/p/us/widget');
    expect(await screen.findByText(/gives the plan checks nothing to use/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No specs expected for this' })).toBeInTheDocument();
  });

  it('says nothing for a product that has yet to be read from the store', async () => {
    stubFetch(
      routes(
        gaps({
          products: [
            {
              region: 'us',
              id: 'p1',
              slug: 'widget',
              title: 'Widget',
              category: '',
              fetched_at: null,
              published: false,
              not_expected: false,
            },
          ],
        }),
      ),
    );
    renderRoute('/p/us/widget');
    await screen.findByRole('heading', { level: 1, name: 'Widget' });
    expect(screen.queryByText(/publishes no tech specs/)).not.toBeInTheDocument();
  });

  it('says none are expected once marked, and lets an editor take the mark off', async () => {
    const calls = stubFetch({
      ...routes(
        gaps({ not_expected: [{ slug: 'widget', reason: 'just a cover', created_at: '2026-11-15T10:00:00Z' }] }),
      ),
      'DELETE /v1/specs/not-expected/widget': { status: 200, body: null },
    });
    renderRoute('/p/us/widget');
    expect(
      await screen.findByText(/No tech specs are expected for this product \(in any region\): just a cover/),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Expect specs again' }));
    expect(calls.some((c) => c.key === 'DELETE /v1/specs/not-expected/widget')).toBe(true);
  });
});

describe('changing the region on a product page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
    resetRegionChoice();
  });

  const serve = () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
    stubFetch({
      'GET /v1/products': {
        body: productsResponse({
          regions: ['us', 'eu', 'jp'],
          products: [
            product({ id: 'a', region: 'us', slug: 'widget', title: 'Widget' }),
            product({ id: 'a', region: 'eu', slug: 'widget', title: 'Widget' }),
            product({ id: 'b', region: 'us', slug: 'only-us', title: 'Only Us' }),
            product({ id: 'c', region: 'eu', slug: 'gadget-eu', title: 'Gadget' }),
            product({ id: 'd', region: 'us', slug: 'gadget-us', title: 'Gadget' }),
            product({ id: 'e', region: 'jp', slug: 'gadget', title: 'Gadget' }),
            product({ id: 'f', region: 'eu', slug: 'exclusive', title: 'Exclusive' }),
          ],
        }),
      },
      'GET /v1/products/us/widget/specs': { body: specsResponse() },
      'GET /v1/products/eu/widget/specs': { body: specsResponse({ region: 'eu' }) },
      'GET /v1/products/eu/exclusive/specs': {
        body: specsResponse({ region: 'eu', slug: 'exclusive', title: 'Exclusive' }),
      },
      'GET /v1/products/us/only-us/specs': { body: specsResponse({ slug: 'only-us', title: 'Only Us' }) },
      'GET /v1/history?days=90': { body: historyResponse() },
    });
  };

  it('jumps to the same product in the new region', async () => {
    serve();
    const { router } = renderRoute('/p/us/widget');
    await screen.findByRole('heading', { level: 1, name: 'Widget' });
    await userEvent.click(screen.getByRole('combobox', { name: 'Store region' }));
    await userEvent.click(screen.getByRole('option', { name: /Europe/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/p/eu/widget'));
  });

  it('keeps showing a store that sells it below the banner when the new region does not', async () => {
    serve();
    const { router } = renderRoute('/p/us/only-us');
    await screen.findByRole('heading', { level: 1, name: 'Only Us' });
    await userEvent.click(screen.getByRole('combobox', { name: 'Store region' }));
    await userEvent.click(screen.getByRole('option', { name: /Japan/ }));
    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('It is not available in Japan. It is available in the following regions:');
    expect(within(banner).getByRole('listitem')).toHaveTextContent(/^United States\(shown below\)In stock$/);
    expect(screen.getByRole('region', { name: 'Specification' })).toBeInTheDocument();
    await userEvent.click(within(banner).getByRole('link', { name: 'United States' }));
    await waitFor(() => expect(screen.queryByText(/is not available in/)).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe('/p/us/only-us');
  });

  it.each(['/p/us/widget', '/p/eu/widget'])(
    'shows the same store for a region without the product, starting from %s',
    async (path) => {
      serve();
      window.localStorage.setItem('restock-radar.region', 'jp');
      const { router } = renderRoute(path);
      const banner = await screen.findByRole('status');
      await waitFor(() => expect(router.state.location.pathname).toBe('/p/us/widget'));
      const items = within(banner).getAllByRole('listitem');
      await waitFor(() => expect(items[0]).toHaveTextContent('United States(shown below)'));
      expect(items[1]).not.toHaveTextContent('(shown below)');
    },
  );

  it('does not jump just because the page was opened in a region other than the chosen one', async () => {
    serve();
    const { router } = renderRoute('/p/eu/widget');
    await screen.findByRole('heading', { level: 1, name: 'Widget' });
    expect(router.state.location.pathname).toBe('/p/eu/widget');
  });

  it("says when the page is another store's listing than the picked one, and links to the picked store's when there is one", async () => {
    serve();
    renderRoute('/p/eu/widget');
    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent("This is the Europe store's listing, but your region is set to United States.");
    expect(within(banner).getByRole('link', { name: 'View in United States' })).toHaveAttribute('href', '/p/us/widget');
  });

  it('says when the picked store does not have it at all', async () => {
    serve();
    renderRoute('/p/eu/exclusive');
    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('It is not available in United States. It is available in the following regions:');
    expect(
      within(banner)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Europe']);
  });
});

describe("pinning a product's category", () => {
  const routes = (pinned: boolean) => ({
    'GET /v1/products': {
      body: productsResponse({ products: [product({ slug: 'widget', title: 'Widget', category: 'cameras' })] }),
    },
    'GET /v1/products/us/widget/specs': { body: specsResponse() },
    'GET /v1/history?days=90': { body: historyResponse() },
    'GET /v1/status': {
      body: statusResponse({
        categories: [
          { region: 'us', id: 'cameras', products: 12, pinned },
          { region: 'eu', id: 'cameras', products: 4, pinned: !pinned },
        ],
      }),
    },
  });

  it("says the category isn't pinned and pins it", async () => {
    const calls = stubFetch({ ...routes(false), 'PUT /v1/categories/us/cameras/pin': { status: 204, body: null } });
    renderRoute('/p/us/widget');
    const pin = await screen.findByRole('button', { name: 'Pin cameras' });
    expect(pin.closest('p')).toHaveTextContent("This product's category, cameras, isn't pinned as hot. Pin");
    expect(pin).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(pin);
    await waitFor(() => expect(calls.some((c) => c.key === 'PUT /v1/categories/us/cameras/pin')).toBe(true));
  });

  it('says the category is pinned and unpins it', async () => {
    const calls = stubFetch({ ...routes(true), 'DELETE /v1/categories/us/cameras/pin': { status: 204, body: null } });
    renderRoute('/p/us/widget');
    const unpin = await screen.findByRole('button', { name: 'Unpin cameras' });
    expect(unpin.closest('p')).toHaveTextContent("This product's category, cameras, is pinned as hot. Unpin");
    expect(unpin).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(unpin);
    await waitFor(() => expect(calls.some((c) => c.key === 'DELETE /v1/categories/us/cameras/pin')).toBe(true));
  });

  it('says why a pin was refused', async () => {
    stubFetch({
      ...routes(false),
      'PUT /v1/categories/us/cameras/pin': {
        status: 409,
        body: { error: 'at most 10 categories can be pinned; unpin one first' },
      },
    });
    renderRoute('/p/us/widget');
    const pin = await screen.findByRole('button', { name: 'Pin cameras' });
    await userEvent.click(pin);
    expect(await within(pin.closest('p')!).findByRole('alert')).toHaveTextContent('unpin one first');
  });

  it('shows nothing to someone who may not pin', async () => {
    const calls = stubFetch({ ...routes(true), 'GET /v1/me': { body: signedInMe('kim', ['overrides:write']) } });
    renderRoute('/p/us/widget');
    await screen.findByRole('heading', { level: 1, name: 'Widget' });
    expect(screen.queryByRole('button', { name: /pin cameras/i })).not.toBeInTheDocument();
    expect(calls.some((c) => c.key === 'GET /v1/status')).toBe(false);
  });

  it('shows nothing when the category is not enrolled', async () => {
    const calls = stubFetch({ ...routes(true), 'GET /v1/status': { body: statusResponse({ categories: [] }) } });
    renderRoute('/p/us/widget');
    await screen.findByRole('heading', { level: 1, name: 'Widget' });
    await waitFor(() => expect(calls.some((c) => c.key === 'GET /v1/status')).toBe(true));
    expect(screen.queryByRole('button', { name: /pin cameras/i })).not.toBeInTheDocument();
  });
});
