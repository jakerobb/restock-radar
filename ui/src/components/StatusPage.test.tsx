import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StatusResponse } from '../api/types';
import { derived, statusResponse } from '../test/fixtures';
import { renderRoute, renderWithClient, signedInMe, stubFetch } from '../test/render';
import StatusPage, { every } from './StatusPage';

afterEach(() => vi.unstubAllGlobals());

const status = statusResponse;

describe('StatusPage', () => {
  it('shows totals, categories with counts, and the specs and techspecs splits', async () => {
    stubFetch({ 'GET /v1/status': { body: status() } });
    renderWithClient(<StatusPage />);

    const overview = await screen.findByRole('region', { name: 'Overview' });
    expect(within(overview).getByText('42')).toBeInTheDocument();
    expect(overview.querySelector('time')).toHaveAttribute('datetime', '2026-11-15T11:50:00Z');

    const categories = screen.getByRole('region', { name: 'Categories' });
    expect(within(categories).getByText('switching enterprise')).toBeInTheDocument();
    expect(within(categories).getByText('30')).toBeInTheDocument();
    expect(within(categories).getByText('12')).toBeInTheDocument();

    const specs = screen.getByRole('region', { name: 'Tech specs collected' });
    expect(within(specs).getByText('With specs').nextSibling).toHaveTextContent('10');
    expect(within(specs).getByText('Without specs').nextSibling).toHaveTextContent('32');
    expect(within(specs).getByText('30 not fetched yet')).toBeInTheDocument();

    const url = screen.getByRole('region', { name: 'techspecs.ui.com page' });
    expect(within(url).getByText('With URL').nextSibling).toHaveTextContent('40');
    expect(within(url).getByText('Without URL').nextSibling).toHaveTextContent('2');
  });

  it('says so when nothing has synced or been enrolled', async () => {
    stubFetch({
      'GET /v1/status': {
        body: status({
          products: 0,
          last_sync: null,
          categories: [],
          regions: {},
          variants_by_status: {},
          db_bytes: null,
        }),
      },
    });
    renderWithClient(<StatusPage />);
    expect(await screen.findByText('No categories enrolled yet.')).toBeInTheDocument();
    expect(screen.getAllByText('never').length).toBeGreaterThan(0);
  });

  it('counts the watches, in all and by region, the most watched first', async () => {
    const watches = {
      total: 13,
      new_24h: 5,
      by_region: [
        { region: null, total: 2, new_24h: 2 },
        { region: 'eu', total: 3, new_24h: 1 },
        { region: 'us', total: 8, new_24h: 2 },
      ],
    };
    stubFetch({ 'GET /v1/status': { body: status({ watches }) } });
    renderWithClient(<StatusPage />);
    const card = await screen.findByRole('region', { name: 'Watches' });
    expect(within(card).getByText('Total').nextSibling).toHaveTextContent('13');
    expect(within(card).getByText('New, 24 hours', { selector: 'dt' }).nextSibling).toHaveTextContent('5');
    expect(
      within(card)
        .getAllByRole('row')
        .slice(1)
        .map((r) => [...r.children].map((c) => c.textContent)),
    ).toEqual([
      ['United States', '8', '2'],
      ['Europe', '3', '1'],
      ['Any or several', '2', '2'],
    ]);
  });

  it('has no watches card where the counts are left out, as on the public site', async () => {
    stubFetch({ 'GET /v1/status': { body: status() } });
    renderWithClient(<StatusPage />);
    await screen.findByRole('region', { name: 'Overview' });
    expect(screen.queryByRole('region', { name: 'Watches' })).not.toBeInTheDocument();
  });

  it('offers a retry when the API is down', async () => {
    stubFetch({ 'GET /v1/status': { status: 500, body: { error: 'boom' } } });
    renderWithClient(<StatusPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the status.");
  });
});

describe('adding a product', () => {
  const open = async (permission: 'overrides:write' | 'watchlist:write') => {
    stubFetch({ 'GET /v1/me': { body: signedInMe('kim', [permission]) }, 'GET /v1/status': { body: status() } });
    renderWithClient(<StatusPage />);
    return screen.findByRole('region', { name: 'Catalog' });
  };

  it('is not offered without permission to add products', async () => {
    const card = await open('overrides:write');
    expect(within(card).queryByRole('button', { name: 'Add product' })).not.toBeInTheDocument();
  });

  it('is offered on the Stats tab to those who may', async () => {
    const card = await open('watchlist:write');
    expect(await within(card).findByRole('button', { name: 'Add product' })).toBeInTheDocument();
  });
});

describe('pinning categories', () => {
  const pinnedStatus = () =>
    status({
      categories: [
        { region: 'us', id: 'physical-security-sensors-alarms', products: 20, pinned: true },
        { region: 'us', id: 'cameras', products: 12, pinned: false },
      ],
    });

  it('lets an admin pin and unpin a category', async () => {
    const calls = stubFetch({
      'GET /v1/status': { body: pinnedStatus() },
      'PUT /v1/categories/us/cameras/pin': { status: 204, body: null },
      'DELETE /v1/categories/us/physical-security-sensors-alarms/pin': { status: 204, body: null },
    });
    renderWithClient(<StatusPage />);
    const card = await screen.findByRole('region', { name: 'Categories' });
    expect(card).toHaveTextContent('Pinned: physical security sensors alarms.');
    const unpin = await within(card).findByRole('button', { name: 'Unpin physical security sensors alarms' });
    expect(unpin).toHaveAttribute('aria-pressed', 'true');
    const pin = within(card).getByRole('button', { name: 'Pin cameras' });
    expect(pin).toHaveAttribute('aria-pressed', 'false');

    await userEvent.click(pin);
    await waitFor(() => expect(calls.some((c) => c.key === 'PUT /v1/categories/us/cameras/pin')).toBe(true));
    await userEvent.click(unpin);
    await waitFor(() =>
      expect(calls.some((c) => c.key === 'DELETE /v1/categories/us/physical-security-sensors-alarms/pin')).toBe(true),
    );
  });

  it('says why a pin was refused', async () => {
    stubFetch({
      'GET /v1/status': { body: pinnedStatus() },
      'PUT /v1/categories/us/cameras/pin': {
        status: 409,
        body: { error: 'at most 10 categories can be pinned; unpin one first' },
      },
    });
    renderWithClient(<StatusPage />);
    const card = await screen.findByRole('region', { name: 'Categories' });
    await userEvent.click(await within(card).findByRole('button', { name: 'Pin cameras' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent('unpin one first');
  });

  it('only shows what is pinned to someone who may not pin', async () => {
    stubFetch({
      'GET /v1/me': { body: signedInMe('kim', ['overrides:write']) },
      'GET /v1/status': { body: pinnedStatus() },
    });
    renderWithClient(<StatusPage />);
    const card = await screen.findByRole('region', { name: 'Categories' });
    expect(await within(card).findByText(/· pinned/)).toBeInTheDocument();
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('filtering categories by region', () => {
  const twoRegions = () =>
    status({
      regions: { us: 30, eu: 12 },
      categories: [
        { region: 'us', id: 'cameras', products: 12, pinned: true },
        { region: 'us', id: 'switching-enterprise', products: 30, pinned: false },
        { region: 'eu', id: 'cameras', products: 8, pinned: false },
      ],
    });

  it('narrows the list to one region, and back to all of them', async () => {
    stubFetch({ 'GET /v1/status': { body: twoRegions() } });
    renderWithClient(<StatusPage />);
    const card = await screen.findByRole('region', { name: 'Categories' });
    const filter = within(card).getByRole('group', { name: 'Region' });
    expect(
      within(filter)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['All regions 3', 'Europe 1', 'United States 2']);
    expect(within(filter).getByRole('button', { name: /All regions/ })).toHaveAttribute('aria-pressed', 'true');
    expect(card).toHaveTextContent('Enrolled categories (3)');
    expect(within(card).getAllByText(/· eu|· us/)).toHaveLength(3);

    await userEvent.click(within(filter).getByRole('button', { name: /Europe/ }));
    expect(card).toHaveTextContent('Enrolled categories (1)');
    expect(within(card).getByText('cameras')).toBeInTheDocument(); // that region's own, with no region named
    expect(within(card).queryByText('switching enterprise')).not.toBeInTheDocument();
    expect(within(card).getByText('8')).toBeInTheDocument();
    expect(card).not.toHaveTextContent('Pinned:');

    await userEvent.click(within(filter).getByRole('button', { name: /United States/ }));
    expect(card).toHaveTextContent('Pinned: cameras.');

    await userEvent.click(within(filter).getByRole('button', { name: /All regions/ }));
    expect(card).toHaveTextContent('Enrolled categories (3)');
  });

  it('is left out when there is only one region', async () => {
    stubFetch({ 'GET /v1/status': { body: status() } });
    renderWithClient(<StatusPage />);
    const card = await screen.findByRole('region', { name: 'Categories' });
    expect(within(card).queryByRole('group', { name: 'Region' })).not.toBeInTheDocument();
  });
});

describe('the per-region breakdown', () => {
  const region = (over: Partial<StatusResponse['by_region'][number]>) => ({
    region: 'us',
    products: 30,
    variants: 40,
    in_stock: 25,
    categories: 7,
    last_check: '2026-11-15T11:58:00Z',
    oldest_check: '2026-11-15T11:50:00Z',
    read_every_seconds: 300,
    overdue_after_seconds: 900,
    overdue_variants: 0,
    ...over,
  });

  it('has a row for each region with how often it is read, and says what is overdue', async () => {
    stubFetch({
      'GET /v1/status': {
        body: status({
          regions: { us: 30, eu: 12 },
          by_region: [
            region({}),
            region({
              region: 'eu',
              products: 12,
              variants: 15,
              in_stock: 9,
              read_every_seconds: 3600,
              overdue_after_seconds: 10800,
              overdue_variants: 4,
            }),
          ],
        }),
      },
    });
    renderWithClient(<StatusPage />);
    const card = await screen.findByRole('region', { name: 'Regions' });
    const us = within(within(card).getByRole('rowheader', { name: 'United States' }).closest('tr')!);
    const eu = within(within(card).getByRole('rowheader', { name: 'Europe' }).closest('tr')!);
    expect(us.getByText('5 minutes')).toBeInTheDocument();
    expect(us.queryByText(/overdue/)).not.toBeInTheDocument();
    expect(eu.getByText('1 hour')).toBeInTheDocument();
    expect(eu.getByText('4 overdue (over 3 hours)')).toBeInTheDocument();
  });

  it('ends with a total, which leaves out how often the regions are read', async () => {
    stubFetch({
      'GET /v1/status': {
        body: status({
          regions: { us: 30, eu: 12 },
          by_region: [
            region({
              products: 30,
              variants: 40,
              in_stock: 25,
              categories: 7,
              last_check: '2026-11-15T11:58:00Z',
              oldest_check: '2026-11-15T11:50:00Z',
              overdue_variants: 1,
            }),
            region({
              region: 'eu',
              products: 12,
              variants: 15,
              in_stock: 9,
              categories: 5,
              last_check: '2026-11-15T11:30:00Z',
              oldest_check: '2026-11-15T10:00:00Z',
              read_every_seconds: 3600,
              overdue_after_seconds: 10800,
              overdue_variants: 4,
            }),
          ],
        }),
      },
    });
    renderWithClient(<StatusPage />);
    const card = await screen.findByRole('region', { name: 'Regions' });
    const total = within(within(card).getByRole('rowheader', { name: 'Total' }).closest('tr')!);
    expect(total.getAllByRole('cell').map((c) => c.textContent)).toEqual([
      '42', // products
      '55', // variants
      '34', // in stock
      '12', // categories
      '', // read every: no one rate for the lot
      expect.stringMatching(/ago|now|minute/), // the newest check of all
      expect.stringContaining('5 overdue'),
    ]);
    expect(total.getAllByRole('time').map((t) => t.getAttribute('datetime'))).toEqual([
      '2026-11-15T11:58:00Z',
      '2026-11-15T10:00:00Z',
    ]);
  });

  it('is left out when there is only one region', async () => {
    stubFetch({ 'GET /v1/status': { body: status({ by_region: [region({})] }) } });
    renderWithClient(<StatusPage />);
    await screen.findByRole('region', { name: 'Overview' });
    expect(screen.queryByRole('region', { name: 'Regions' })).not.toBeInTheDocument();
  });

  it('has no region dropdown, since every region is on the page', async () => {
    stubFetch({
      'GET /v1/status': {
        body: status({ regions: { us: 30, eu: 12 }, by_region: [region({}), region({ region: 'eu' })] }),
      },
    });
    renderWithClient(<StatusPage />);
    await screen.findByRole('region', { name: 'Regions' });
    expect(screen.queryByRole('combobox', { name: 'Store region' })).not.toBeInTheDocument();
  });

  it('says how often in plain words', () => {
    expect([60, 300, 3600, 7200, 90].map(every)).toEqual(['1 minute', '5 minutes', '1 hour', '2 hours', '90 seconds']);
  });
});

describe('products with no tech specs', () => {
  const gap = (o: object) => ({
    region: 'us',
    id: 'p',
    slug: 'cable',
    title: 'Cable',
    category: 'accessories',
    fetched_at: '2026-11-15T10:00:00Z',
    published: false,
    not_expected: false,
    ...o,
  });

  it('lists the ones the store has been read for, once for all their regions, and lets an editor mark one', async () => {
    const calls = stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/specs/gaps': {
        body: {
          products: [
            gap({}),
            gap({ region: 'eu', id: 'p2', slug: 'cable-eu' }),
            gap({ id: 'p3', slug: 'soon', title: 'Soon', fetched_at: null }),
            gap({ id: 'p4', slug: 'tie', title: 'Tie', not_expected: true }),
            gap({ id: 'p5', slug: 'panels', title: 'Panels', published: true }),
          ],
          not_expected: [{ slug: 'tie', reason: '', created_at: '2026-11-15T10:00:00Z' }],
        },
      },
      'PUT /v1/specs/not-expected': { body: { slug: 'cable', reason: '', created_at: '2026-11-15T10:00:00Z' } },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Products without tech specs' }));
    const card = await screen.findByRole('region', { name: 'Products with no usable tech specs' });
    expect(within(card).getAllByRole('listitem')).toHaveLength(3); // the cable (both regions), the tie and the panels; not the one yet to be read
    expect(within(card).queryByText('Soon')).not.toBeInTheDocument();
    expect(card).toHaveTextContent('2 of 3 products are still expected to get specs');
    expect(
      within(card)
        .getByText(/Panels/)
        .closest('li'),
    ).toHaveTextContent('specs published, nothing usable');
    const expected = within(card).getByRole('list', { name: 'Specs expected' });
    const none = within(card).getByRole('list', { name: 'None expected' });
    expect(
      within(expected)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Cable', 'Panels']);
    expect(
      within(none)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Tie']);
    expect(expected.compareDocumentPosition(none) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // the marked ones come after

    await userEvent.click(
      within(within(expected).getByText('Cable').closest('li')!).getByRole('button', { name: 'None expected' }),
    );
    expect(
      calls.some(
        (c) => c.key === 'PUT /v1/specs/not-expected' && c.body === JSON.stringify({ slug: 'cable', reason: '' }),
      ),
    ).toBe(true);
  });

  it('narrows the list to one region, and back to all of them', async () => {
    stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/specs/gaps': {
        body: {
          products: [
            gap({}),
            gap({ region: 'eu', id: 'p2', slug: 'cable-eu', published: true }),
            gap({ id: 'p3', slug: 'tie', title: 'Tie' }),
          ],
          not_expected: [],
        },
      },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Products without tech specs' }));
    const card = await screen.findByRole('region', { name: 'Products with no usable tech specs' });
    const filter = within(card).getByRole('group', { name: 'Region' });
    expect(
      within(filter)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['All regions 2', 'Europe 1', 'United States 2']);
    expect(within(filter).getByRole('button', { name: /All regions/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(card).getByText('Cable').closest('li')).toHaveTextContent('United States, Europe · none published');

    await userEvent.click(within(filter).getByRole('button', { name: /Europe/ }));
    expect(
      within(card)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Cable']);
    expect(within(card).getByText('Cable').closest('li')).toHaveTextContent(/^Cable specs published, nothing usable/); // that region's own, with no list of regions
    expect(within(card).getByRole('link', { name: 'Cable' })).toHaveAttribute('href', '/p/eu/cable-eu');
    expect(card).toHaveTextContent('In Europe, 1 of 1 product is still expected to get specs');

    await userEvent.click(within(filter).getByRole('button', { name: /All regions/ }));
    expect(
      within(card)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Cable', 'Tie']);
  });

  it('says nothing is left to see when every product is marked as having none to expect', async () => {
    stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/specs/gaps': {
        body: {
          products: [
            gap({ not_expected: true }),
            gap({ region: 'eu', id: 'p2', slug: 'cable-eu', not_expected: true }),
          ],
          not_expected: [{ slug: 'cable', reason: '', created_at: '2026-11-15T10:00:00Z' }],
        },
      },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Products without tech specs' }));
    const card = await screen.findByRole('region', { name: 'Products with no usable tech specs' });
    expect(card).toHaveTextContent('All are marked as ‘none expected’; nothing to see here.');
    expect(card).not.toHaveTextContent('0 of');

    await userEvent.click(
      within(within(card).getByRole('group', { name: 'Region' })).getByRole('button', { name: /Europe/ }),
    );
    expect(card).toHaveTextContent('In Europe, all are marked as ‘none expected’; nothing to see here.');
  });

  it('lists the products whose specs the parsers had trouble with, and what the trouble was', async () => {
    stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/derived': {
        body: [
          derived({ slug: 'clean', title: 'Clean One' }),
          derived({
            slug: 'u-poe-plus',
            title: 'PoE+ Adapter',
            issues: [
              {
                area: 'poe_injector',
                label: 'Output Voltage',
                value: '48V DC @ 0.65A',
                problem: 'its name says PoE++ but its output rating says PoE+; using PoE++',
              },
            ],
          }),
          derived({
            slug: 'sw',
            title: 'A Switch',
            issues: [
              { area: 'ports', label: 'Port Layout', value: '', problem: 'unrecognised port type' },
              { area: 'ports', label: '', value: '', problem: 'no port count' },
            ],
          }),
        ],
      },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Parser issues' }));
    const card = await screen.findByRole('region', { name: "Specs the parsers couldn't read or had doubts about" });
    expect(card).toHaveTextContent('3 issues in 2 products');
    const items = within(card)
      .getAllByRole('link')
      .map((a) => a.textContent);
    expect(items).toEqual(['A Switch', 'PoE+ Adapter']); // by name; the clean one isn't listed
    expect(card).toHaveTextContent(
      'poe_injector · Output Voltage: its name says PoE++ but its output rating says PoE+; using PoE++ (“48V DC @ 0.65A”)',
    );
    expect(card).toHaveTextContent('ports · Port Layout: unrecognised port type');
  });

  it('has no issues card when no product has an issue', async () => {
    stubFetch({ 'GET /v1/status': { body: status() }, 'GET /v1/derived': { body: [derived({ slug: 'clean' })] } });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Parser issues' }));
    expect(await screen.findByText('No parser issues.')).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: "Specs the parsers couldn't read or had doubts about" }),
    ).not.toBeInTheDocument();
  });

  it('splits the page into tabs, showing only the stats at first', async () => {
    stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/derived': { body: [] },
      'GET /v1/specs/gaps': { body: { products: [], not_expected: [] } },
    });
    renderRoute('/status');
    expect((await screen.findAllByRole('tab')).map((t) => t.textContent)).toEqual([
      'Stats',
      'Products without tech specs',
      'Parser issues',
      'Spec overrides',
      'Tools',
    ]);
    expect(screen.getByRole('tab', { name: 'Stats' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('region', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Products with no usable tech specs' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Parser issues' }));
    expect(screen.queryByRole('region', { name: 'Overview' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Parser issues' })).toHaveAttribute('aria-selected', 'true');
  });

  it('has the Tools tab only for those who may use what is on it', async () => {
    stubFetch({
      'GET /v1/me': { body: signedInMe('kim', ['overrides:write', 'products:refresh']) },
      'GET /v1/status': { body: status() },
    });
    renderRoute('/status');
    expect(await screen.findByRole('region', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Tools' })).not.toBeInTheDocument();
  });
});

describe('spec overrides', () => {
  const ov = (o: object) => ({
    id: 1,
    region: 'us',
    slug: 'sw',
    action: 'set',
    section: 'Hardware',
    group: '',
    label: 'Max. Power',
    kind: 'text',
    value: '60 W',
    note: '',
    source_url: '',
    reason: 'teardown',
    status: 'overrides',
    stale: false,
    published_now: '30 W',
    ...o,
  });

  it('lists every override by product, with the official value beside the override, and links the product', async () => {
    stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/derived': {
        body: [derived({ slug: 'sw', title: 'A Switch' }), derived({ slug: 'cam', title: 'A Camera' })],
      },
      'GET /v1/overrides': {
        body: [
          ov({}),
          ov({ id: 2, label: 'Ports', value: '', action: 'hide', published_now: '8' }),
          ov({ id: 3, slug: 'cam', label: 'Night Vision', value: 'true', kind: 'flag', published_now: null }),
        ],
      },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Spec overrides' }));
    const sw = await screen.findByRole('region', { name: /Overrides of A Switch/ });
    expect(within(sw).getByRole('link', { name: 'A Switch' })).toHaveAttribute('href', '/p/us/sw');
    expect(within(sw).getAllByRole('listitem')).toHaveLength(2);
    expect(within(sw).getByText('Hardware › Max. Power').closest('li')).toHaveTextContent('30 W');
    expect(within(sw).getByText('Hardware › Max. Power').closest('li')).toHaveTextContent('60 W');
    expect(within(sw).getByText('(hidden)')).toBeInTheDocument();
    const cam = screen.getByRole('region', { name: /Overrides of A Camera/ });
    expect(cam).toHaveTextContent('not published');
    expect(cam).toHaveTextContent('Yes');
  });

  it('lets an editor change and remove an override, and add one to a product', async () => {
    const calls = stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/derived': {
        body: [derived({ slug: 'sw', title: 'A Switch' }), derived({ slug: 'cam', title: 'A Camera' })],
      },
      'GET /v1/overrides': { body: [ov({})] },
      'PUT /v1/overrides': { body: ov({ value: '65 W' }) },
      'DELETE /v1/overrides/1': { status: 204, body: null },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Spec overrides' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Edit the override of Max. Power' }));
    const value = screen.getByRole('textbox', { name: 'Value' });
    await userEvent.clear(value);
    await userEvent.type(value, '65 W');
    await userEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    await waitFor(() =>
      expect(calls.some((c) => c.key === 'PUT /v1/overrides' && JSON.parse(c.body as string).value === '65 W')).toBe(
        true,
      ),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Remove the correction to Max. Power' }));
    await waitFor(() => expect(calls.some((c) => c.key === 'DELETE /v1/overrides/1')).toBe(true));

    expect(screen.queryByRole('region', { name: 'Add a fact' })).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Product to add an override to' }), 'us/cam');
    expect(screen.getByRole('region', { name: 'Add a fact' })).toBeInTheDocument();
  });

  it('offers no controls to someone who may not edit', async () => {
    stubFetch({
      'GET /v1/me': { body: signedInMe('v', []) },
      'GET /v1/status': { body: status() },
      'GET /v1/derived': { body: [derived({ slug: 'sw', title: 'A Switch' })] },
      'GET /v1/overrides': { body: [ov({})] },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Spec overrides' }));
    await screen.findByText('Hardware › Max. Power');
    expect(screen.queryByRole('button', { name: /Edit the override/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Product to add an override to' })).not.toBeInTheDocument();
  });

  it('marks what changed since, what matches nothing, and gives the reason and note', async () => {
    stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/derived': { body: [derived({ slug: 'sw', title: 'A Switch' })] },
      'GET /v1/overrides': {
        body: [
          ov({ stale: true, note: 'measured' }),
          ov({
            id: 2,
            label: 'Fan',
            kind: 'flag',
            value: 'false',
            status: 'orphan',
            reason: '',
            note: 'gone from the page',
          }),
          ov({ id: 3, label: 'Color', kind: 'flag', value: 'maybe', published_now: '' }),
          ov({ id: 4, slug: 'old', label: 'Weight', status: 'unknown_product' }),
        ],
      },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Spec overrides' }));
    expect(await screen.findByText(/4 overrides on 2 products\./)).toBeInTheDocument();
    const row = (spec: string) => screen.getByText(`Hardware › ${spec}`).closest('li')!;
    expect(row('Max. Power')).toHaveTextContent('changed since');
    expect(row('Max. Power')).toHaveTextContent('teardown · note: measured');
    expect(row('Fan')).toHaveTextContent('No');
    expect(row('Fan')).toHaveTextContent('matches nothing');
    expect(row('Fan')).toHaveTextContent('note: gone from the page');
    expect(row('Fan')).not.toHaveTextContent('·');
    expect(row('Color')).toHaveTextContent('(empty)');
    expect(row('Color')).toHaveTextContent('maybe');
    expect(row('Color')).not.toHaveTextContent('changed since');
    // A product the derived specs don't know goes by its slug.
    const old = screen.getByRole('region', { name: /Overrides of old/ });
    expect(old).toHaveTextContent('unknown product');
    // Products by title, and each product's overrides by spec.
    expect(screen.getAllByRole('region', { name: /^Overrides of/ }).map((r) => r.getAttribute('aria-label'))).toEqual([
      'Overrides of A Switch (United States)',
      'Overrides of old (United States)',
    ]);
    const sw = screen.getByRole('region', { name: /Overrides of A Switch/ });
    expect(
      within(sw)
        .getAllByText(/Hardware › /)
        .map((e) => e.textContent?.replace('Spec: ', '')),
    ).toEqual(['Hardware › Color', 'Hardware › Fan', 'Hardware › Max. Power']);
  });

  it('counts one override in the singular', async () => {
    stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/derived': { body: [] },
      'GET /v1/overrides': { body: [ov({})] },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Spec overrides' }));
    expect(await screen.findByText(/1 override on 1 product\./)).toBeInTheDocument();
  });

  it("says so when the overrides can't be loaded", async () => {
    stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/derived': { body: [] },
      'GET /v1/overrides': { status: 500, body: { error: 'boom' } },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Spec overrides' }));
    expect(await screen.findByText("Couldn't load the overrides.")).toBeInTheDocument();
  });

  it('says so when there are none', async () => {
    stubFetch({
      'GET /v1/status': { body: status() },
      'GET /v1/derived': { body: [] },
      'GET /v1/overrides': { body: [] },
    });
    renderRoute('/status');
    await userEvent.click(await screen.findByRole('tab', { name: 'Spec overrides' }));
    expect(await screen.findByText(/No overrides yet\./)).toBeInTheDocument();
  });
});
