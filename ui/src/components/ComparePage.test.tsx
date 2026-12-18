import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { derived, port, product, productsResponse, variant } from '../test/fixtures';
import { renderRoute, stubFetch } from '../test/render';
import { encodeComparison } from '../lib/compareShare';
import { getCompared, setCompared } from '../lib/compareStore';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
const metric = (name: string, value: number) => ({ name, value, unit: 'W', at_least: false, raw: '' });

const catalog = () => {
  const products = [
    product({
      id: '1',
      slug: 'sw-a',
      title: 'Switch A',
      type: 'Switches',
      variants: [variant({ id: 'v1', num: 1, price_cents: 30000 })],
    }),
    product({
      id: '2',
      slug: 'sw-b',
      title: 'Switch B',
      type: 'Switches',
      variants: [variant({ id: 'v2', num: 2, price_cents: 50000 })],
    }),
    product({
      id: '3',
      slug: 'sw-c',
      title: 'Switch C',
      type: 'Switches',
      variants: [variant({ id: 'v3', num: 3, price_cents: 20000 })],
    }),
    product({
      id: '4',
      slug: 'ap',
      title: 'Access Point',
      type: 'WiFi',
      variants: [variant({ id: 'v4', num: 4, price_cents: 18000 })],
    }),
  ];
  const ds = [
    derived({
      slug: 'sw-a',
      known,
      ports: [port({ count: 24 })],
      metrics: [metric('poe_budget_w', 200), metric('power_draw_max_w', 40)],
    }),
    derived({
      slug: 'sw-b',
      known,
      ports: [port({ count: 24 })],
      metrics: [metric('poe_budget_w', 400), metric('power_draw_max_w', 40)],
    }),
    derived({ slug: 'sw-c', known, ports: [port({ count: 8 })] }),
    derived({ slug: 'ap', known }),
  ];
  const spec = (slug: string, sensor: string) => [
    `GET /v1/products/us/${slug}/specs`,
    {
      body: {
        specs: [
          {
            section_id: 'p',
            section: 'Performance',
            section_type: 'Standard',
            feature_id: 's',
            label: 'Sensor',
            kind: 'text',
            value: sensor,
            origin: 'published',
          },
        ],
      },
    },
  ];
  stubFetch({
    'GET /v1/products': { body: productsResponse({ products }) },
    'GET /v1/derived': { body: ds },
    ...Object.fromEntries([
      spec('sw-a', '1/1.8" 8MP'),
      spec('sw-b', '1/3" 4MP'),
      spec('sw-c', '5MP'),
      spec('ap', '5MP'),
    ]),
  });
  return products;
};

/** Opens the visitor's own comparison, holding these. */
const renderOwn = (...slugs: string[]) => {
  setCompared(slugs.map((s) => (s.includes('/') ? s : `us/${s}`)));
  return renderRoute('/compare');
};

describe('ComparePage', () => {
  it('lines the products up and marks the best price', async () => {
    catalog();
    renderOwn('sw-a', 'sw-b');
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: 'Switch A' })).toBeInTheDocument();
    expect(within(table).getByRole('link', { name: 'Switch B' })).toBeInTheDocument();
    const price = within(table).getByRole('rowheader', { name: 'Price' }).closest('tr')!;
    expect(within(price).getByText('$300')).toBeInTheDocument();
    expect(within(price).getByText('(best)', { exact: false }).parentElement).toHaveTextContent('$300');
    expect(within(table).getByRole('rowheader', { name: 'PoE budget' })).toBeInTheDocument();
  });

  it('shows the published specifications under the computed rows', async () => {
    catalog();
    renderOwn('sw-a', 'sw-b');
    const sensor = (await screen.findByRole('rowheader', { name: 'Sensor' })).closest('tr')!;
    expect(sensor).toHaveTextContent('1/1.8" 8MP');
    expect(sensor).toHaveTextContent('1/3" 4MP');
    expect(screen.getByRole('rowgroup', { name: 'Performance' })).toContainElement(sensor);
  });

  it('hides the rows where the products agree when asked to show only the differences', async () => {
    catalog();
    const user = userEvent.setup();
    renderOwn('sw-a', 'sw-b');
    await screen.findByRole('rowheader', { name: 'Max power draw' }); // both 40 W
    await user.click(screen.getByLabelText('Show only the differences'));
    await waitFor(() => expect(screen.queryByRole('rowheader', { name: 'Max power draw' })).not.toBeInTheDocument());
    expect(screen.getByRole('rowheader', { name: 'PoE budget' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('restock-radar.compare')!)).toMatchObject({ diff: true });
  });

  it('adds a product by name, the first one’s type first, and removes one', async () => {
    catalog();
    const user = userEvent.setup();
    renderOwn('sw-a');
    await screen.findByRole('link', { name: 'Switch A' });
    expect(screen.getByText(/Choose one more product/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Add a product'), 'a');
    const suggestions = await screen.findByRole('listbox', { name: 'Suggestions' });
    const names = within(suggestions)
      .getAllByRole('option')
      .map((b) => b.textContent);
    expect(names[0]).toMatch(/^Switch/); // Switches before the access point
    expect(names.some((n) => n?.startsWith('Switch A'))).toBe(false); // already chosen
    await user.click(within(suggestions).getByRole('option', { name: /Switch B/ }));
    await waitFor(() => expect(getCompared()).toEqual(['us/sw-a', 'us/sw-b']));

    await user.click(screen.getByRole('button', { name: 'Remove Switch A' }));
    await waitFor(() => expect(getCompared()).toEqual(['us/sw-b']));
  });

  it('lists a product named as typed, though more than fit match by store category', async () => {
    const dome = (n: number) =>
      product({ id: `d${n}`, slug: `dome-${n}`, title: `Camera Dome ${n}`, category: 'dome-turret' });
    const products = [
      ...Array.from({ length: 9 }, (_, n) => dome(n)),
      product({ id: 't', slug: 'turret', title: 'Camera Turret', category: 'dome-turret' }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: [] } });
    const user = userEvent.setup();
    renderRoute('/compare');

    await user.type(await screen.findByLabelText('Add a product'), 'turret');
    const suggestions = await screen.findByRole('listbox', { name: 'Suggestions' });
    expect(within(suggestions).getAllByRole('option')[0]).toHaveTextContent('Camera Turret');
  });

  it('adds products with the arrows and Enter or a click, and stays in the box for the next', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/compare');
    const box = await screen.findByRole('combobox', { name: 'Add a product' });

    await user.type(box, 'switch');
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(getCompared()).toEqual(['us/sw-b']));
    expect(box).toHaveValue('');
    expect(box).toHaveFocus();

    await user.keyboard('switch');
    await user.click(screen.getByRole('option', { name: /Switch C/ }));
    await waitFor(() => expect(getCompared()).toEqual(['us/sw-b', 'us/sw-c']));
    expect(box).toHaveFocus();
  });

  it('stops at ten products', async () => {
    const products = Array.from({ length: 11 }, (_, i) =>
      product({ id: `p${i}`, slug: `sw-${i}`, title: `Switch ${i}` }),
    );
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: [] } });
    renderOwn(...products.map((p) => p.slug));
    await screen.findByRole('table');
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(10);
    expect(screen.getByLabelText('Add a product')).toBeDisabled();
  });

  it('says which products aren’t tracked and offers to drop them', async () => {
    catalog();
    const user = userEvent.setup();
    renderOwn('sw-a', 'gone');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not tracking us/gone');
    await user.click(screen.getByRole('button', { name: 'Drop it' }));
    await waitFor(() => expect(getCompared()).toEqual(['us/sw-a']));
  });

  it('ignores a malformed list in the URL', async () => {
    catalog();
    renderRoute('/compare?p=nonsense&diff=maybe');
    expect(await screen.findByText(/Choose at least two products/)).toBeInTheDocument();
  });

  it('is still there after visiting another page, and counted in the nav bar', async () => {
    catalog();
    const user = userEvent.setup();
    renderOwn('sw-a', 'sw-b');
    await screen.findByRole('table');
    const bar = screen.getByRole('navigation', { name: 'Pages' });

    await user.click(within(bar).getByRole('link', { name: 'About' }));
    await screen.findByRole('heading', { level: 1, name: 'About' });
    expect(JSON.parse(localStorage.getItem('restock-radar.compare')!)).toMatchObject({ p: ['us/sw-a', 'us/sw-b'] });
    await user.click(within(bar).getByRole('link', { name: 'Compare (2)' }));
    expect(await screen.findByRole('link', { name: 'Switch B' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove Switch A' }));
    expect(within(bar).getByRole('link', { name: 'Compare (1)' })).toBeInTheDocument();
  });

  it('clears the whole comparison, after asking', async () => {
    catalog();
    const user = userEvent.setup();
    renderOwn('sw-a', 'sw-b');
    await user.click(await screen.findByRole('button', { name: 'Clear the comparison' }));
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(getCompared()).toEqual(['us/sw-a', 'us/sw-b']);

    await user.click(screen.getByRole('button', { name: 'Clear the comparison' }));
    await user.click(screen.getByRole('button', { name: 'Yes, clear the comparison' }));
    expect(getCompared()).toEqual([]);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear the comparison' })).not.toBeInTheDocument();
  });

  it('shares a link that opens read-only, leaving the visitor’s own alone until they take it', async () => {
    const products = catalog();
    const user = userEvent.setup();
    setCompared(['us/sw-c']);
    const slug = encodeComparison(['us/sw-a', 'us/sw-b'], products);
    const { router } = renderRoute(`/compare/${slug}`);
    await screen.findByRole('table');
    expect(screen.getByRole('link', { name: 'Switch B' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear the comparison' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Add a product')).not.toBeInTheDocument();
    expect(getCompared()).toEqual(['us/sw-c']);

    await user.click(screen.getByRole('button', { name: 'Share this comparison' }));
    expect(screen.getByLabelText('Link to this comparison')).toHaveValue(`${window.location.origin}/compare/${slug}`);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Replace my comparison with this one' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/compare'));
    expect(getCompared()).toEqual(['us/sw-a', 'us/sw-b']);
    expect(screen.getByRole('button', { name: 'Remove Switch A' })).toBeInTheDocument();
  });

  it('treats products in the URL as a shared comparison', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/compare?p=us/sw-a&p=us/sw-b');
    await screen.findByRole('table');
    expect(getCompared()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Save as my comparison' }));
    expect(getCompared()).toEqual(['us/sw-a', 'us/sw-b']);
  });

  it('says when a shared link holds nothing it can read', async () => {
    catalog();
    renderRoute('/compare/!!!');
    expect(await screen.findByRole('alert')).toHaveTextContent("doesn't hold a comparison");
  });
});

describe('ComparePage in another region', () => {
  const serve = () => {
    const eu = (o: Parameters<typeof product>[0]) => product({ region: 'eu', ...o });
    const products = [
      product({ id: '1', slug: 'sw-a', title: 'Switch A', variants: [variant({ id: 'v1', price_cents: 30000 })] }),
      product({ id: '2', slug: 'sw-b', title: 'Switch B', variants: [variant({ id: 'v2', price_cents: 50000 })] }),
      eu({
        id: '1',
        slug: 'sw-a',
        title: 'Switch A',
        variants: [variant({ id: 'e1', currency: 'EUR', price_cents: 28000 })],
      }),
    ];
    stubFetch({
      'GET /v1/products': { body: productsResponse({ regions: ['us', 'eu'], products }) },
      'GET /v1/derived': { body: [derived({ slug: 'sw-a', known }), derived({ slug: 'sw-b', known })] },
    });
  };

  it("shows each product's equivalent in the picked region, and a placeholder for one that has none", async () => {
    serve();
    window.localStorage.setItem('restock-radar.region', 'eu');
    renderOwn('sw-a', 'sw-b');
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: 'Switch A' })).toHaveAttribute('href', '/p/eu/sw-a');
    expect(within(table).getByText('Not available in Europe.')).toBeInTheDocument();
    expect(within(table).getByRole('link', { name: 'United States' })).toHaveAttribute('href', '/p/us/sw-b');
    // What was chosen is still held, so the slot comes back wherever it is sold.
    expect(getCompared()).toEqual(['us/sw-a', 'us/sw-b']);
  });

  it('brings a slot back when the region it is sold in is picked again', async () => {
    serve();
    window.localStorage.setItem('restock-radar.region', 'eu');
    renderOwn('sw-a', 'sw-b');
    await screen.findByText('Not available in Europe.');
    await userEvent.click(screen.getByRole('combobox', { name: 'Store region' }));
    await userEvent.click(screen.getByRole('option', { name: /United States/ }));
    await waitFor(() => expect(screen.queryByText('Not available in Europe.')).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Switch B' })).toHaveAttribute('href', '/p/us/sw-b');
  });

  it('removes a placeholder slot', async () => {
    serve();
    window.localStorage.setItem('restock-radar.region', 'eu');
    renderOwn('sw-a', 'sw-b');
    await screen.findByText('Not available in Europe.');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Switch B' }));
    await waitFor(() => expect(getCompared()).toEqual(['us/sw-a']));
  });
});
