import type { Port } from '../api/types';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { MAX_DEVICES } from '../lib/devices';
import { encodePlan, MAX_QTY, type PlanLine } from '../lib/plan';
import { getPlan, setDevices, setPlan, subscribePlan } from '../lib/planStore';
import { derived, port, product, productsResponse, stored, variant } from '../test/fixtures';
import { renderRoute, stubFetch } from '../test/render';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
const metric = (name: string, value: number) => ({ name, value, unit: 'W', at_least: false, raw: '' });

let products: ReturnType<typeof product>[] = [];
const catalog = () => {
  products = [
    product({
      id: '1',
      slug: 'switch',
      title: 'PoE Switch',
      type: 'Switches',
      variants: [
        variant({ id: 'a', num: 1, sku: 'SW-8', title: '8 port', price_cents: 20000 }),
        variant({ id: 'b', num: 2, sku: 'SW-16', title: '16 port', price_cents: 35000 }),
      ],
    }),
    product({
      id: '2',
      slug: 'ap',
      title: 'Access Point',
      type: 'WiFi',
      variants: [variant({ id: 'c', num: 3, sku: 'AP-1', price_cents: 15000 })],
    }),
    product({
      id: '3',
      slug: 'gone-stock',
      title: 'Sold Out Thing',
      type: 'Switches',
      variants: [variant({ id: 'd', num: 4, sku: 'SO-1', status: 'SoldOut', price_cents: 5000 })],
    }),
  ];
  const ds = [
    derived({
      slug: 'switch',
      known,
      ports: [port({ count: 8, poe_class: 'PoE+', poe_direction: 'out' })],
      metrics: [metric('poe_budget_w', 100)],
      power: [{ kind: 'ac', poe_class: '', detail: 'AC' }],
    }),
    derived({
      slug: 'ap',
      known,
      ports: [port({ count: 1, poe_class: 'PoE+', poe_direction: 'in' })],
      metrics: [metric('power_draw_max_w', 20)],
    }),
    derived({ slug: 'gone-stock', known }),
  ];
  stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: ds } });
};

const line = (over: Partial<PlanLine>): PlanLine => ({
  ref: 'us/switch',
  sku: 'SW-8',
  qty: 1,
  addedCents: 20000,
  ...over,
});
const searchOptions = () => within(screen.getByRole('listbox', { name: 'Matching products' })).getAllByRole('option'); // not the plan switcher's
const rowFor = (name: string) => screen.getByRole('link', { name }).closest('tr')!;
/** Chooses something from the plan's "⋯" menu. */
const choose = async (item: string) => {
  await userEvent.click(await screen.findByRole('button', { name: 'Plan actions' }));
  await userEvent.click(screen.getByRole('menuitem', { name: item }));
};
type AddTab = 'UniFi products' | 'Devices & drops' | 'Third-party gear' | 'Access points' | 'Cameras';
const addTab = (name: AddTab) => screen.getByRole('tab', { name });
/** Opens the Add dialog on one of its tabs. */
const openAdd = async (tab: AddTab) => {
  await userEvent.click(await screen.findByRole('button', { name: 'Add to the plan' }));
  await userEvent.click(addTab(tab));
  return screen.getByRole('dialog', { name: 'Add to the plan' });
};
const lastAdded = () => screen.getByRole('status', { name: 'Last added' });
const done = async () => userEvent.click(screen.getByRole('button', { name: 'Done' }));
/** Opens the settings that go for the whole plan. */
const openSettings = async () =>
  userEvent.click(await screen.findByRole('button', { name: /, options for the whole plan$/ }));
const rowButton = (title: string) => (name: string) => name.endsWith(`, options for ${title}`);
/** Opens (or closes) a row of the plan's options. */
const openRow = async (title: string) => userEvent.click(await screen.findByRole('button', { name: rowButton(title) }));

describe('adding to the plan', () => {
  it('adds from the finder, counts it in the nav and remembers it', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/find?type=Switches');
    await user.click(await screen.findByRole('button', { name: 'Add PoE Switch to the plan' }));
    expect(await screen.findByRole('link', { name: 'In plan (1)' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Plan (1)' })).toBeInTheDocument();
    expect(stored('lines')).toEqual(['us/switch:SW-8:1:20000']); // the cheaper variant

    await user.click(screen.getByRole('button', { name: 'Add PoE Switch to the plan' }));
    expect(await screen.findByRole('link', { name: 'In plan (2)' })).toBeInTheDocument();
  });

  it('adds from a product card in the catalog', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/catalog');
    await user.click(await screen.findByRole('button', { name: 'Add Access Point to the plan' }));
    expect(await screen.findByRole('link', { name: 'Plan (1)' })).toBeInTheDocument();
    expect(stored('lines')).toEqual(['us/ap:AP-1:1:15000']);
  });

  it('adds from a product page and a comparison', async () => {
    catalog();
    const user = userEvent.setup();
    stubFetch({
      'GET /v1/products': {
        body: productsResponse({
          products: [product({ slug: 'ap', title: 'Access Point', variants: [variant({ sku: 'AP-1' })] })],
        }),
      },
      'GET /v1/derived': { body: [derived({ slug: 'ap' })] },
      'GET /v1/products/us/ap/specs': {
        body: { region: 'us', slug: 'ap', title: 'Access Point', specs: [], overrides: [], derived: null },
      },
      'GET /v1/history?days=30': { body: { since: '', until: '', variants: [] } },
    });
    renderRoute('/p/us/ap');
    await user.click(await screen.findByRole('button', { name: 'Add Access Point to the plan' }));
    expect(await screen.findByRole('link', { name: 'Plan (1)' })).toBeInTheDocument();
  });
});

describe('Find an NVR', () => {
  const nvrCatalog = () => {
    const prods = [
      product({
        id: 'c',
        slug: 'cam',
        title: 'Dome Camera',
        type: 'Cameras & Security',
        category: 'physical-security-dome-turret',
        variants: [variant({ id: 'c', num: 1, sku: 'CAM-1', price_cents: 15000 })],
      }),
      product({
        id: 'n',
        slug: 'nvr',
        title: 'The NVR',
        type: 'Cameras & Security',
        category: 'physical-security-nvr',
        variants: [variant({ id: 'n', num: 2, sku: 'NVR-1', price_cents: 30000 })],
      }),
    ];
    const ds = [
      derived({
        slug: 'cam',
        known,
        metrics: [metric('camera_megapixels', 8), metric('power_draw_max_w', 8)],
        power: [{ kind: 'poe', poe_class: 'PoE', detail: 'PoE' }],
      }),
      derived({
        slug: 'nvr',
        known,
        metrics: [metric('nvr_cameras_hd', 60), metric('nvr_cameras_2k', 30), metric('nvr_cameras_4k', 18)],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: prods }) }, 'GET /v1/derived': { body: ds } });
  };

  it('notes there is no NVR for the cameras and adds one', async () => {
    nvrCatalog();
    const user = userEvent.setup();
    setPlan([line({ ref: 'us/cam', sku: 'CAM-1', qty: 4, addedCents: 15000 })]);
    renderRoute('/plan');
    expect(await screen.findByLabelText('Does it add up?')).toHaveTextContent(
      '4 cameras in the plan, and no NVR (Protect controller) to record them.',
    );
    await user.click(screen.getByRole('button', { name: 'Find an NVR' }));
    const finder = await screen.findByLabelText('NVRs that would cover it');
    expect(finder).toHaveTextContent('Cheapest that fits');
    await user.click(within(finder).getByRole('button', { name: 'Add The NVR to the plan' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('4 cameras use 22% of the NVR’s capacity.'),
    );
    expect(screen.queryByRole('button', { name: 'Find an NVR' })).not.toBeInTheDocument();
  });

  it('has each Find button under the checks it could fix, pressed while its finder is open', async () => {
    nvrCatalog();
    const user = userEvent.setup();
    setPlan([line({ ref: 'us/cam', sku: 'CAM-1', qty: 4, addedCents: 15000 })]);
    renderRoute('/plan');
    const card = await screen.findByLabelText('Does it add up?');
    /** The buttons of each check that has any, by the check's name. */
    const offers = () =>
      Object.fromEntries(
        within(card)
          .getAllByRole('listitem')
          .map((li) => [
            li.textContent?.replace(/^\W*/, '').split(':')[0],
            within(li)
              .queryAllByRole('button', { name: /^Find / })
              .map((b) => b.textContent),
          ])
          .filter(([, names]) => names!.length > 0),
      );
    const shown = offers();
    expect(shown).toEqual({
      'Protect controller (NVR)': ['Find an NVR'],
      'PoE power': ['Find a switch'],
    });

    const nvr = () => within(card).getByRole('button', { name: 'Find an NVR' });
    expect(nvr()).toHaveAttribute('aria-pressed', 'false');
    await user.click(nvr());
    expect(await screen.findByLabelText('NVRs that would cover it')).toHaveTextContent('Cheapest that fits');
    expect(nvr()).toHaveAttribute('aria-pressed', 'true');
    expect(offers()).toEqual(shown);

    // Another finder takes its place, so the one asked for is the one the page goes to.
    await user.click(within(card).getByRole('button', { name: 'Find a switch' }));
    expect(screen.queryByLabelText('NVRs that would cover it')).not.toBeInTheDocument();
    expect(nvr()).toHaveAttribute('aria-pressed', 'false');
    await user.click(nvr());
    await user.click(nvr());
    expect(screen.queryByLabelText('NVRs that would cover it')).not.toBeInTheDocument();
    expect(nvr()).toHaveAttribute('aria-pressed', 'false');
  });

  it('brings a finder into view when its button opens it, and not when it closes it', async () => {
    nvrCatalog();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });
    const user = userEvent.setup();
    setPlan([line({ ref: 'us/cam', sku: 'CAM-1', qty: 4, addedCents: 15000 })]);
    renderRoute('/plan');
    await user.click(await screen.findByRole('button', { name: 'Find an NVR' }));
    expect(scroll.mock.calls).toEqual([[{ behavior: 'smooth', block: 'nearest' }]]);
    expect(scroll.mock.contexts[0]).toContainElement(screen.getByLabelText('NVRs that would cover it'));
    await user.click(screen.getByRole('button', { name: 'Find an NVR' }));
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});

describe('Find an access point or a camera', () => {
  const deviceCatalog = () => {
    const prods = [
      product({
        id: 's',
        slug: 'switch',
        title: 'PoE Switch',
        type: 'Switches',
        variants: [variant({ id: 's', num: 1, sku: 'SW-8', price_cents: 20000 })],
      }),
      product({
        id: 'a',
        slug: 'ap',
        title: 'Access Point',
        type: 'WiFi',
        category: 'wifi-flagship',
        variants: [variant({ id: 'a', num: 2, sku: 'AP-1', price_cents: 15000 })],
      }),
      product({
        id: 'b',
        slug: 'big-ap',
        title: 'Big Access Point',
        type: 'WiFi',
        category: 'wifi-flagship',
        variants: [variant({ id: 'b', num: 3, sku: 'AP-2', price_cents: 9000 })],
      }),
      product({
        id: 'c',
        slug: 'cam',
        title: 'Dome Camera',
        type: 'Cameras & Security',
        category: 'physical-security-dome-turret',
        variants: [variant({ id: 'c', num: 4, sku: 'CAM-1', price_cents: 12000 })],
      }),
    ];
    const ds = [
      derived({
        slug: 'switch',
        known,
        ports: [port({ count: 8, poe_class: 'PoE+', poe_direction: 'out' })],
        metrics: [metric('poe_budget_w', 100)],
        power: [{ kind: 'ac', poe_class: '', detail: 'AC' }],
      }),
      derived({
        slug: 'ap',
        known,
        ports: [port({ count: 1, poe_class: 'PoE+', poe_direction: 'in' })],
        metrics: [metric('power_draw_max_w', 20), metric('wifi_generation', 7), metric('coverage_sqft', 1500)],
        power: [{ kind: 'poe', poe_class: 'PoE+', detail: 'PoE+' }],
      }),
      // Cheaper, but draws more than the switch has.
      derived({
        slug: 'big-ap',
        known,
        ports: [port({ count: 1, poe_class: 'PoE+', poe_direction: 'in' })],
        metrics: [metric('power_draw_max_w', 120), metric('wifi_generation', 6)],
        power: [{ kind: 'poe', poe_class: 'PoE+', detail: 'PoE+' }],
      }),
      derived({
        slug: 'cam',
        known,
        ports: [port({ count: 1, poe_class: 'PoE', poe_direction: 'in' })],
        metrics: [metric('camera_megapixels', 8), metric('power_draw_max_w', 8)],
        power: [{ kind: 'poe', poe_class: 'PoE', detail: 'PoE' }],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: prods }) }, 'GET /v1/derived': { body: ds } });
  };

  it('always offers both, even with nothing short and nothing in the plan', async () => {
    deviceCatalog();
    renderRoute('/plan');
    expect(await screen.findByText(/Nothing in the plan yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find an access point' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find a camera' })).toBeInTheDocument();
  });

  it('tries as many access points as asked for, says which the plan takes as it is, and adds the one chosen', async () => {
    deviceCatalog();
    const user = userEvent.setup();
    setPlan([line({})]);
    renderRoute('/plan');
    await screen.findByLabelText('Does it add up?');
    // Nothing falls short but what every plan needs, so the checks offer no more than that.
    expect(screen.queryByRole('button', { name: 'Find a PoE injector' })).not.toBeInTheDocument();
    await openAdd('Access points');
    const finder = await screen.findByLabelText('Access points to add');
    expect(finder).toHaveTextContent('Cheapest that fits the plan');
    expect(finder).toHaveTextContent('Cheaper, but the plan would need more');
    expect(finder).toHaveTextContent('fall short on: PoE power');
    expect(finder).not.toHaveTextContent('Dome Camera');
    const count = within(finder).getByRole('spinbutton', { name: 'How many access points' });
    await user.clear(count);
    await user.type(count, '3');
    await user.click(within(finder).getAllByRole('button', { name: 'Add 3 × Access Point to the plan' })[0]!);
    expect(stored('lines')).toEqual(['us/switch:SW-8:1:20000', 'us/ap:AP-1:3:15000']);
    expect(lastAdded()).toHaveTextContent('Added 3 × Access Point');

    // It stays open, and tries the next ones in the plan as it is now: with 60 of its 100 W spoken for, three more don't fit.
    await waitFor(() => expect(finder).not.toHaveTextContent('Cheapest that fits the plan'));
    await user.clear(count);
    await user.type(count, '2');
    await user.click(within(finder).getAllByRole('button', { name: 'Add 2 × Access Point to the plan' })[0]!);
    expect(stored('lines')).toEqual(['us/switch:SW-8:1:20000', 'us/ap:AP-1:5:15000']);
    expect(lastAdded()).toHaveTextContent('Added 2 × Access Point (5 in the plan)');
  });

  it('opens the Add dialog on the one asked for, from an empty plan', async () => {
    deviceCatalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    await user.click(await screen.findByRole('button', { name: 'Find a camera' }));
    expect(addTab('Cameras')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('spinbutton', { name: 'How many cameras' })).toHaveFocus();
    await done();
    await user.click(screen.getByRole('button', { name: 'Find an access point' }));
    expect(screen.getByRole('spinbutton', { name: 'Area to cover, in ft²' })).toHaveFocus();
  });

  it('offers a rack under the rack fit check when the plan’s is too small, and else at the foot of the section', async () => {
    deviceCatalog();
    setDevices([
      { kind: 'rack', id: 'r', name: 'Small rack', count: 1, units: 1, posts: 4 },
      { kind: 'switch', id: 's', name: 'Big switch', count: 1, ports: [], rackUnits: 2 },
    ]);
    renderRoute('/plan');
    expect((await screen.findByRole('button', { name: 'Find a rack' })).closest('li')).toHaveTextContent('Rack fit');
    act(() => setDevices([{ kind: 'rack', id: 'r', name: 'Big rack', count: 1, units: 12, posts: 4 }]));
    const find = screen.getByRole('button', { name: 'Find a rack' }); // the only one
    expect(find.closest('li')).toBeNull();
    expect(find.closest('section')).toHaveAccessibleName('Physical Space');
    await userEvent.click(find);
    expect(find).toHaveAttribute('aria-pressed', 'true');
  });

  it('works out how many access points cover an area', async () => {
    deviceCatalog();
    const user = userEvent.setup();
    setPlan([line({})]);
    renderRoute('/plan');
    await openAdd('Access points');
    const finder = await screen.findByLabelText('Access points to add');
    const area = within(finder).getByRole('spinbutton', { name: 'Area to cover, in ft²' });
    await user.type(area, '4000');
    expect(finder).toHaveTextContent('The store doesn’t say what one covers, so one may not be enough.');
    await user.clear(area);
    expect(within(finder).queryByRole('button', { name: /^Add 4 × / })).not.toBeInTheDocument();
    await user.type(area, '4000');
    expect(finder).toHaveTextContent('Outdoor access points are included');
    await user.selectOptions(within(finder).getByLabelText('Where it goes'), 'Indoors');
    expect(finder).not.toHaveTextContent('Outdoor access points are included');
    expect(finder).toHaveTextContent('less 25% for overlap');
    await user.click(within(finder).getAllByRole('button', { name: 'Add 4 × Access Point to the plan' })[0]!);
    await waitFor(() => expect(stored('lines')).toEqual(['us/switch:SW-8:1:20000', 'us/ap:AP-1:4:15000']));

    // Those four count toward it now, and a second floor takes some of its own.
    const again = finder;
    expect(again).toHaveTextContent('Counted from the plan: 4 × Access Point. That covers the area already.');
    const floors = within(again).getByRole('spinbutton', { name: 'Floors the area is spread over' });
    await user.clear(floors);
    await user.type(floors, '5');
    expect(again).toHaveTextContent('That leaves about 800 ft² to cover.');
  });

  it('finds a camera, and adding it leaves the plan to find an NVR', async () => {
    deviceCatalog();
    const user = userEvent.setup();
    setPlan([line({})]);
    renderRoute('/plan');
    await openAdd('Cameras');
    const finder = await screen.findByLabelText('Cameras to add');
    expect(finder).toHaveTextContent('4K (8 MP) · Dome or turret · PoE');
    expect(finder).toHaveTextContent('The plan takes it as it is.');
    await user.click(within(finder).getByRole('button', { name: 'Add Dome Camera to the plan' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('1 camera in the plan, and no NVR'),
    );
    expect(screen.getByRole('button', { name: 'Find an NVR' })).toBeInTheDocument();
  });
});

describe('Find a gateway or controller', () => {
  it('notes the missing gateway and Network controller, and adds a product that fills both', async () => {
    const prods = [
      product({
        id: 'a',
        slug: 'ap',
        title: 'Access Point',
        type: 'WiFi',
        variants: [variant({ id: 'a', num: 1, sku: 'AP-1', price_cents: 15000 })],
      }),
      product({
        id: 'g',
        slug: 'gw',
        title: 'The Gateway',
        type: 'Gateways',
        variants: [variant({ id: 'g', num: 2, sku: 'GW-1', price_cents: 30000 })],
      }),
    ];
    const ds = [
      derived({ slug: 'ap', known, ports: [port({ count: 1 })], power: [{ kind: 'ac', poe_class: '', detail: 'AC' }] }),
      derived({
        slug: 'gw',
        known,
        ports: [port({ count: 4 })],
        metrics: [{ name: 'app_network', value: 1, unit: '', at_least: false, raw: '' }],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: prods }) }, 'GET /v1/derived': { body: ds } });
    const user = userEvent.setup();
    setPlan([line({ ref: 'us/ap', sku: 'AP-1', qty: 1, addedCents: 15000 })]);
    renderRoute('/plan');
    expect(await screen.findByLabelText('Does it add up?')).toHaveTextContent('No gateway in the plan');
    expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('No Network controller in the plan');
    // One finder fills both, so it is offered under both.
    const buttons = screen.getAllByRole('button', { name: 'Find a gateway or controller' });
    expect(buttons.map((b) => b.closest('li')?.textContent)).toEqual([
      expect.stringContaining('No Network controller in the plan'),
      expect.stringContaining('No gateway in the plan'),
    ]);
    await user.click(buttons[0]!);
    buttons.forEach((b) => expect(b).toHaveAttribute('aria-pressed', 'true'));
    const finder = await screen.findByLabelText(/^What would fill /);
    await user.click(within(finder).getByRole('button', { name: 'Add The Gateway to the plan' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('The Gateway is the gateway.'),
    );
    expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('The Gateway runs UniFi Network.');
    expect(screen.queryByRole('button', { name: /Find a gateway/ })).not.toBeInTheDocument();
  });
});

describe('Running a controller elsewhere', () => {
  const setup = () => {
    const prods = [
      product({
        id: 'a',
        slug: 'ap',
        title: 'Access Point',
        type: 'WiFi',
        variants: [variant({ id: 'a', num: 1, sku: 'AP-1', price_cents: 15000 })],
      }),
      product({
        id: 'g',
        slug: 'gw',
        title: 'The Gateway',
        type: 'Gateways',
        variants: [variant({ id: 'g', num: 2, sku: 'GW-1', price_cents: 30000 })],
      }),
    ];
    const ds = [
      derived({ slug: 'ap', known, ports: [port({ count: 1 })], power: [{ kind: 'ac', poe_class: '', detail: 'AC' }] }),
      derived({
        slug: 'gw',
        known,
        ports: [port({ count: 4 })],
        metrics: [
          { name: 'ids_ips_throughput_mbps', value: 5000, unit: 'Mbps', at_least: false, raw: '' },
          { name: 'app_network', value: 1, unit: '', at_least: false, raw: '' },
        ],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: prods }) }, 'GET /v1/derived': { body: ds } });
    setPlan([line({ ref: 'us/ap', sku: 'AP-1', qty: 1, addedCents: 15000 })]);
  };

  it('self-hosts the Network controller from the finder, as an entry in the plan, and can remove it', async () => {
    setup();
    const user = userEvent.setup();
    renderRoute('/plan');
    await user.click((await screen.findAllByRole('button', { name: 'Find a gateway or controller' }))[0]!);
    const finder = await screen.findByLabelText(/^What would fill /);
    // The product's name is in the link, not repeated in the gray line under it.
    expect(within(finder).getAllByText(/The Gateway/)).toHaveLength(1);
    expect(finder).toHaveTextContent('5 Gbps gateway');
    await user.click(within(finder).getByRole('button', { name: 'Self-host UniFi Network' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('Self-hosted: you run UniFi Network yourself'),
    );
    expect(stored('hosting')).toEqual({ network: 'self' });
    // Only the gateway is still missing, and it can't be run elsewhere.
    expect(
      within(screen.getByLabelText(/^What would fill /)).queryByRole('button', { name: /Self-host/ }),
    ).not.toBeInTheDocument();
    // It is an entry in the plan, not just a note in the checks.
    expect(screen.getByLabelText('Plan')).toHaveTextContent('Self-hosted UniFi Network');
    await openRow('Self-hosted UniFi Network');
    await user.click(screen.getByRole('button', { name: 'Remove self-hosted UniFi Network from the plan' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('No Network controller in the plan'),
    );
  });
});

describe('Sharing a plan with a self-hosted controller', () => {
  it('shows the entry, counts it in the checks, and has no way to remove it from someone else’s plan', async () => {
    const ap = product({
      id: 'a',
      slug: 'ap',
      title: 'Access Point',
      type: 'WiFi',
      variants: [variant({ id: 'a', num: 1, sku: 'AP-1', price_cents: 15000 })],
    });
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: [ap] }) },
      'GET /v1/derived': { body: [derived({ slug: 'ap', known, ports: [port({ count: 1 })] })] },
    });
    const slug = encodePlan([line({ ref: 'us/ap', sku: 'AP-1', qty: 1, addedCents: null })], [ap], { network: 'self' });
    renderRoute(`/plan/${slug}`);
    expect(await screen.findByLabelText('Plan')).toHaveTextContent('Self-hosted UniFi Network');
    expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('Self-hosted: you run UniFi Network yourself');
    expect(screen.queryByRole('button', { name: /Remove self-hosted/ })).not.toBeInTheDocument();
  });
});

describe('Add product on the plan page', () => {
  it('puts the cursor in the search box, so you can type at once', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    await openAdd('UniFi products');
    expect(screen.getByRole('combobox', { name: 'Search products to add' })).toHaveFocus();
    await user.keyboard('ap-1');
    expect(searchOptions()).toHaveLength(1);
  });

  it('searches by name or SKU, and adds the result you click', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    await openAdd('UniFi products');
    await user.type(screen.getByRole('combobox', { name: 'Search products to add' }), 'ap-1');
    const options = searchOptions();
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('Access Point');
    await user.click(options[0]!);
    expect(stored('lines')).toEqual(['us/ap:AP-1:1:15000']);
    expect(lastAdded()).toHaveTextContent('Added Access Point');

    // What was typed is selected: Enter adds another, and typing looks for something else.
    await user.keyboard('{Enter}');
    expect(lastAdded()).toHaveTextContent('Added Access Point (2 in the plan)');
    await user.keyboard('sw-8');
    expect(screen.getByRole('combobox', { name: 'Search products to add' })).toHaveValue('sw-8');
    await user.keyboard('{Enter}');
    expect(lastAdded()).toHaveTextContent('Added PoE Switch');
    expect(stored('lines')).toEqual(['us/ap:AP-1:2:15000', 'us/switch:SW-8:1:20000']);
    await done();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('moves through the results with the arrow keys and adds the selected one with Enter', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    await openAdd('UniFi products');
    const box = screen.getByRole('combobox', { name: 'Search products to add' });
    await user.type(box, 'o'); // PoE Switch, Access Point, Sold Out Thing: in stock first
    expect(searchOptions().map((o) => o.textContent)).toEqual([
      expect.stringContaining('PoE Switch'),
      expect.stringContaining('Access Point'),
      expect.stringContaining('Sold Out Thing'),
    ]);
    expect(searchOptions()[0]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowDown}');
    expect(searchOptions()[1]).toHaveAttribute('aria-selected', 'true');
    expect(box).toHaveAttribute('aria-activedescendant', searchOptions()[1]!.id);
    await user.keyboard('{Enter}');
    expect(stored('lines')).toEqual(['us/ap:AP-1:1:15000']);
    await user.keyboard('{ArrowUp}{ArrowUp}{Enter}'); // wraps to the last
    expect(stored('lines')).toHaveLength(2);
  });

  it('says when nothing matches', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    await openAdd('UniFi products');
    await user.type(screen.getByRole('combobox', { name: 'Search products to add' }), 'zzzz');
    expect(screen.getByText('Nothing matches.')).toBeInTheDocument();
  });

  it('says so when the plan can take no more', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({ ref: 'us/ap', sku: 'AP-1', qty: MAX_QTY, addedCents: 15000 })]);
    renderRoute('/plan');
    await openAdd('UniFi products');
    await user.keyboard('ap-1{Enter}');
    expect(lastAdded()).toHaveTextContent(`Access Point wasn’t added: the plan has ${MAX_QTY}`);
  });
});

describe('The Add dialog', () => {
  it('puts the focus where to type on each tab, but leaves it on the tab for the arrow keys', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    await openAdd('Devices & drops');
    expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveFocus();
    await user.click(addTab('Third-party gear'));
    expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveFocus();
    await user.click(addTab('Access points'));
    expect(screen.getByRole('spinbutton', { name: 'Area to cover, in ft²' })).toHaveFocus();
    act(() => addTab('Access points').focus());
    await user.keyboard('{ArrowRight}');
    expect(addTab('Cameras')).toHaveFocus();
    expect(addTab('Cameras')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('spinbutton', { name: 'How many cameras' })).toBeVisible();
  });

  it('keeps what was typed in a tab while another is shown', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    await openAdd('Devices & drops');
    await user.keyboard('Attic NAS');
    await user.click(addTab('UniFi products'));
    await user.keyboard('ap-1{Enter}');
    await user.click(addTab('Devices & drops'));
    expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveValue('Attic NAS');
  });

  it('adds devices one after another, keeping the port and starting the name and number again', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    const dialog = await openAdd('Devices & drops');
    await user.selectOptions(within(dialog).getByLabelText('Speed'), '2.5 GbE');
    await user.type(within(dialog).getByRole('textbox', { name: /^Name/ }), 'Office');
    await user.clear(within(dialog).getByLabelText('How many'));
    await user.type(within(dialog).getByLabelText('How many'), '3{Enter}');
    expect(lastAdded()).toHaveTextContent('Added 3 × Office');
    expect(within(dialog).getByRole('textbox', { name: /^Name/ })).toHaveFocus();
    await user.keyboard('Den{Enter}');
    expect(lastAdded()).toHaveTextContent('Added Den');
    expect(stored('devices')).toEqual([
      expect.objectContaining({ name: 'Office', speedMbps: 2500, count: 3 }),
      expect.objectContaining({ name: 'Den', speedMbps: 2500, count: 1 }),
    ]);
  });

  it('adds no more devices or gear than a plan holds', async () => {
    catalog();
    setDevices(
      Array.from({ length: MAX_DEVICES }, (_, i) => ({
        kind: 'rack',
        id: `r${i}`,
        name: '',
        count: 1,
        units: 1,
        posts: 4,
      })),
    );
    renderRoute('/plan');
    const dialog = await openAdd('Devices & drops');
    expect(within(dialog).getByText(/this one is full/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Add' })).toBeDisabled();
    await userEvent.click(addTab('Third-party gear'));
    expect(within(dialog).getByRole('button', { name: 'Add' })).toBeDisabled();
  });

  it('gives way to importing from UniFi', async () => {
    catalog();
    renderRoute('/plan');
    const dialog = await openAdd('UniFi products');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Import from UniFi' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Import from UniFi' })).toBeInTheDocument();
  });

  it('opens by itself on a new plan, ready to type', async () => {
    catalog();
    setPlan([line({})]);
    renderRoute('/plan');
    await choose('New plan');
    await userEvent.keyboard('Second{Enter}');
    expect(screen.getByRole('dialog', { name: 'Add to the plan' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Search products to add' })).toHaveFocus();
    await userEvent.keyboard('ap-1{Enter}');
    expect(getPlan().map((l) => l.ref)).toEqual(['us/ap']);
  });
});

describe('PlanPage', () => {
  it('lists lines with live prices, adds up the total and flags what is not in stock', async () => {
    catalog();
    setPlan([
      line({ qty: 2 }),
      line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 }),
      line({ ref: 'us/gone-stock', sku: 'SO-1', addedCents: 5000 }),
    ]);
    renderRoute('/plan');
    const row = await waitFor(() => rowFor('PoE Switch'));
    expect(within(row).getByText('$200')).toBeInTheDocument();
    expect(within(row).getByText('$400')).toBeInTheDocument(); // 2 × 200
    const totals = screen.getByLabelText('Totals');
    expect(totals).toHaveTextContent('Total $600'); // 400 + 150 + 50
    expect(totals).not.toHaveTextContent('in stock');
    const checks = screen.getByLabelText('Does it add up?');
    expect(checks).toHaveTextContent("The following items aren't in stock:");
    expect(checks).toHaveTextContent('Sold Out Thing');
  });

  it('lists the lines that are not in stock under the stock check, dearest first, each with its status', async () => {
    catalog();
    setPlan([
      line({}),
      line({ ref: 'us/vanished', sku: 'X' }),
      line({ ref: 'us/gone-stock', sku: 'SO-1', addedCents: 5000 }),
    ]);
    renderRoute('/plan');
    const intro = await screen.findByText(/The following items aren't in stock:/);
    const items = within(intro.closest('li')!).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Sold Out Thing'); // priced, so ahead of the one with no price
    expect(items[0]).toHaveTextContent('Sold out');
    expect(items[0]).toHaveTextContent('$50');
    expect(items[1]).toHaveTextContent('us/vanished');
    expect(items[1]).toHaveTextContent('No longer tracked');
  });

  it('scrolls by however far a quantity box moved when its change resized what is above it', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({}), line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 })]);
    renderRoute('/plan');
    await waitFor(() => rowFor('PoE Switch'));
    const qty = screen.getByLabelText('Quantity of Access Point');
    // jsdom has no layout: the box is at 300 until the plan changes, and 420 after, as if the topology grew by 120.
    let top = 300;
    vi.spyOn(qty, 'getBoundingClientRect').mockImplementation(() => ({ top }) as DOMRect);
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    try {
      const unsubscribe = subscribePlan(() => (top = 420));
      await user.clear(qty);
      await user.type(qty, '3');
      unsubscribe();
      expect(scrollBy).toHaveBeenCalledWith({ top: 120, behavior: 'instant' });
      scrollBy.mockClear();
      await user.type(qty, '{backspace}'); // empty while typing: no change, so no scroll
      expect(scrollBy).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('changes a quantity and a variant, and removes a line', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({}), line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 })]);
    renderRoute('/plan');
    await waitFor(() => rowFor('PoE Switch'));

    const qty = screen.getByLabelText('Quantity of Access Point');
    await user.clear(qty);
    await user.type(qty, '3');
    expect(screen.getByLabelText('Totals')).toHaveTextContent('Total $650'); // 200 + 3 × 150
    await user.clear(qty); // an empty box is allowed while typing, and changes nothing
    expect(screen.getByLabelText('Totals')).toHaveTextContent('Total $650');
    await user.type(qty, '0'); // so is a number out of range
    expect(screen.getByLabelText('Totals')).toHaveTextContent('Total $650');
    await user.tab();
    expect(qty).toHaveValue(3); // leaving the box shows the real quantity

    await openRow('PoE Switch');
    await user.selectOptions(screen.getByLabelText('Variant of PoE Switch'), 'SW-16');
    expect(screen.getByLabelText('Totals')).toHaveTextContent('Total $800'); // 350 + 450
    expect(stored('lines')).toContain('us/switch:SW-16:1:35000');

    await openRow('Access Point');
    await user.click(screen.getByRole('button', { name: 'Remove Access Point from the plan' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Access Point' })).not.toBeInTheDocument());
    expect(screen.getByLabelText('Totals')).toHaveTextContent('Total $350');
  });

  it('says what is chosen in a row, and shows the choices when it is opened', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({ qty: 3, owned: 1 }), line({ ref: 'us/ap', sku: 'AP-1', owned: 1, addedCents: 15000 })]);
    renderRoute('/plan');
    const button = await screen.findByRole('button', { name: '8 port · 1 owned, options for PoE Switch' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('Variant of PoE Switch')).not.toBeInTheDocument();
    // One all of which is owned says so in the stock column alone.
    expect(rowFor('Access Point').textContent!.match(/owned/gi)).toHaveLength(1);

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const options = within(screen.getByRole('group', { name: 'Options for PoE Switch' }));
    await user.selectOptions(options.getByLabelText('How many of PoE Switch you already own'), '2');
    expect(button).toHaveTextContent('8 port · 2 owned');
    // Another variant is another line, but the row stays open.
    await user.selectOptions(options.getByLabelText('Variant of PoE Switch'), 'SW-16');
    expect(screen.getByLabelText('Variant of PoE Switch')).toHaveValue('SW-16');

    await openRow('PoE Switch');
    expect(screen.queryByRole('group', { name: 'Options for PoE Switch' })).not.toBeInTheDocument();
  });

  it('does not reopen a row that was removed while open and added again', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({}), line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 })]);
    renderRoute('/plan');
    await openRow('PoE Switch');
    await user.click(screen.getByRole('button', { name: 'Remove PoE Switch from the plan' }));
    act(() => setPlan([line({})]));
    expect(await screen.findByRole('button', { name: rowButton('PoE Switch') })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it("offers the products sold with another (a gateway's SSDs) as a choice that adds them to the plan", async () => {
    products = [
      product({
        id: '1',
        slug: 'gw',
        title: 'Gateway',
        variants: [variant({ id: 'a', num: 1, sku: 'GW', price_cents: 27900 })],
        linked: [
          { slug: 'ssd-2', label: '2 TB' },
          { slug: 'ssd-1', label: '1 TB' },
        ],
        linked_none: 'No Storage',
      }),
      product({
        id: '2',
        slug: 'ssd-1',
        title: 'SSD-1TB',
        variants: [variant({ id: 'b', num: 2, sku: 'SSD-1', price_cents: 39000 })],
      }),
      product({
        id: '3',
        slug: 'ssd-2',
        title: 'SSD-2TB',
        variants: [variant({ id: 'c', num: 3, sku: 'SSD-2', status: 'SoldOut', price_cents: 73000 })],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: [] } });
    setPlan([line({ ref: 'us/gw', sku: 'GW', qty: 2, addedCents: 27900 })]);
    const user = userEvent.setup();
    renderRoute('/plan');
    await openRow('Gateway');
    const choice = await screen.findByLabelText('Sold with Gateway');
    expect(
      within(choice)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['No Storage', '1 TB (+$390)', '2 TB (+$730) — sold out']);
    await user.selectOptions(choice, 'ssd-1');
    expect(stored('lines')).toEqual(['us/gw:GW:2:27900', 'us/ssd-1:SSD-1:2:39000']);
    await user.selectOptions(choice, 'ssd-2'); // replaces the other one
    expect(stored('lines')).toEqual(['us/gw:GW:2:27900', 'us/ssd-2:SSD-2:2:73000']);
    await user.selectOptions(choice, '');
    expect(stored('lines')).toEqual(['us/gw:GW:2:27900']);
  });

  it('shows a line sold with another directly under it, without changing the stored order', async () => {
    products = [
      product({
        id: '1',
        slug: 'gw',
        title: 'Gateway',
        variants: [variant({ id: 'a', num: 1, sku: 'GW', price_cents: 27900 })],
        linked: [{ slug: 'ssd-1', label: '1 TB' }],
      }),
      product({
        id: '2',
        slug: 'ssd-1',
        title: 'SSD-1TB',
        variants: [variant({ id: 'b', num: 2, sku: 'SSD-1', price_cents: 39000 })],
      }),
      product({
        id: '3',
        slug: 'ap',
        title: 'Access Point',
        variants: [variant({ id: 'c', num: 3, sku: 'AP-1', price_cents: 15000 })],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: [] } });
    setPlan([
      line({ ref: 'us/gw', sku: 'GW', addedCents: 27900 }),
      line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 }),
      line({ ref: 'us/ssd-1', sku: 'SSD-1', addedCents: 39000 }),
    ]);
    renderRoute('/plan');
    await screen.findByRole('link', { name: 'Gateway' });
    const shown = within(screen.getByLabelText('Plan'))
      .getAllByRole('link')
      .map((a) => a.textContent);
    expect(shown).toEqual(['Gateway', 'SSD-1TB', 'Access Point']);
    expect(rowFor('SSD-1TB')).toHaveTextContent('for Gateway');
    expect(rowFor('Access Point')).not.toHaveTextContent('↳');
    expect(stored('lines')).toEqual(['us/gw:GW:1:27900', 'us/ap:AP-1:1:15000', 'us/ssd-1:SSD-1:1:39000']);
  });

  it('lets the drives of an NVR with bays be chosen by size and number, one drive line for all the NVRs', async () => {
    products = [
      product({
        id: '1',
        slug: 'unvr',
        title: 'UNVR',
        category: 'physical-security-nvr',
        variants: [variant({ id: 'a', num: 1, sku: 'UNVR', price_cents: 29900 })],
      }),
      product({
        id: '2',
        slug: 'uacc-hdd-s-4tb',
        title: '4 TB drive',
        variants: [variant({ id: 'b', num: 2, sku: 'UACC-HDD-S-4TB', price_cents: 16500 })],
      }),
      product({
        id: '3',
        slug: 'uacc-hdd-e-16tb',
        title: '16 TB drive',
        variants: [variant({ id: 'c', num: 3, sku: 'UACC-HDD-E-16TB', price_cents: 72900 })],
      }),
      product({
        id: '4',
        slug: 'uacc-hdd-e-8tb',
        title: '8 TB drive',
        variants: [variant({ id: 'd', num: 4, sku: 'UACC-HDD-E-8TB', price_cents: 37900 })],
      }),
    ];
    const ds = [derived({ slug: 'unvr', known, metrics: [metric('nvr_cameras_4k', 18), metric('nvr_drive_bays', 4)] })];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: ds } });
    setPlan([line({ ref: 'us/unvr', sku: 'UNVR', qty: 2, addedCents: 29900 })]);
    const user = userEvent.setup();
    renderRoute('/plan');
    await openRow('UNVR');
    const size = await screen.findByLabelText('Drives for UNVR');
    expect(
      within(size)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['No drives', '4 TB drives (+$165 each)', '16 TB drives (+$729 each)']); // not the 8 TB
    await user.selectOptions(size, 'uacc-hdd-e-16tb'); // a full set in each of the two NVRs
    expect(stored('lines')).toEqual(['us/unvr:UNVR:2:29900', 'us/uacc-hdd-e-16tb:UACC-HDD-E-16TB:8:72900']);
    await user.selectOptions(screen.getByLabelText('Number of drives for UNVR'), '3');
    expect(stored('lines')).toEqual(['us/unvr:UNVR:2:29900', 'us/uacc-hdd-e-16tb:UACC-HDD-E-16TB:6:72900']);
    await user.selectOptions(size, '');
    expect(stored('lines')).toEqual(['us/unvr:UNVR:2:29900']);
  });

  it('takes the internet speed, warns of a gateway slower than it, and finds a faster one', async () => {
    const ps = [
      ['slow', 'Slow Gateway'],
      ['fast', 'Fast Gateway'],
    ].map(([slug, title], i) =>
      product({
        id: slug,
        slug: slug!,
        title: title!,
        type: 'Gateways',
        variants: [variant({ id: slug, num: i + 1, sku: slug!.toUpperCase() })],
      }),
    );
    const gateway = (slug: string, ids: number) =>
      derived({
        slug,
        known,
        ports: [port({ count: 4, max_speed_mbps: 10000 })],
        metrics: [metric('app_network', 1), metric('ids_ips_throughput_mbps', ids)],
      });
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: ps }) },
      'GET /v1/derived': { body: [gateway('slow', 1000), gateway('fast', 5000)] },
    });
    const lines = [line({ ref: 'us/slow', sku: 'SLOW' })];
    setPlan(lines);
    const user = userEvent.setup();
    const { unmount } = renderRoute('/plan');
    await openSettings();
    const box = await screen.findByLabelText('Internet speed');
    const checks = screen.getByLabelText('Does it add up?');
    expect(checks).not.toHaveTextContent('Internet speed: ');

    await user.type(box, '2');
    expect(checks).toHaveTextContent('enough for your 2 Mbps connection');
    await user.selectOptions(screen.getByLabelText('Unit of the internet speed'), 'Gbps');
    expect(stored('ispMbps')).toBe(2000);
    expect(screen.getByRole('button', { name: '2 Gbps internet, options for the whole plan' })).toBeInTheDocument();
    expect(checks).toHaveTextContent('up to 1 Gbps, slower than your 2 Gbps connection');

    await user.click(screen.getByRole('button', { name: 'Find a gateway' }));
    expect(screen.getByText(/at your 2 Gbps or faster are listed/)).toBeInTheDocument();
    const add = screen.getByRole('button', { name: 'Add Fast Gateway to the plan' });
    expect(add.closest('li')).toHaveTextContent(
      'Replaces Slow Gateway, which is slower than your internet connection.',
    );
    await user.click(add);
    expect(stored('lines')).toEqual([expect.stringContaining('us/fast')]);
    expect(checks).toHaveTextContent('enough for your 2 Gbps connection');
    unmount();

    // Somebody else's plan says its speed, with no way to change it.
    renderRoute(`/plan/${encodePlan(lines, ps, {}, {}, '', [], undefined, 2000)}`);
    expect(await screen.findByText(/slower than your 2 Gbps connection/)).toBeInTheDocument();
    expect(screen.getByText('2 Gbps internet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /options for the whole plan/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Internet speed')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Comes in on')).not.toBeInTheDocument();
  });

  it('takes the port the internet connection comes in on, and finds a gateway that has one', async () => {
    const ps = [
      ['copper', 'Copper Gateway'],
      ['fiber', 'Fiber Gateway'],
    ].map(([slug, title], i) =>
      product({
        id: slug,
        slug: slug!,
        title: title!,
        type: 'Gateways',
        variants: [variant({ id: slug, num: i + 1, sku: slug!.toUpperCase() })],
      }),
    );
    const gateway = (slug: string, ports: Port[]) =>
      derived({ slug, known, ports, metrics: [metric('app_network', 1), metric('ids_ips_throughput_mbps', 5000)] });
    const copper = port({ count: 4 });
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: ps }) },
      'GET /v1/derived': {
        body: [
          gateway('copper', [copper]),
          gateway('fiber', [copper, port({ count: 1, media: 'sfp+', max_speed_mbps: 10000 })]),
        ],
      },
    });
    const lines = [line({ ref: 'us/copper', sku: 'COPPER' })];
    setPlan(lines);
    const user = userEvent.setup();
    const { unmount } = renderRoute('/plan');
    await openSettings();
    const field = await screen.findByLabelText('Comes in on');
    const checks = screen.getByLabelText('Does it add up?');
    expect(checks).not.toHaveTextContent('Internet port: ');
    await user.selectOptions(field, 'SFP (fiber)');
    expect(stored('ispPort')).toBe('sfp');
    expect(checks).toHaveTextContent('Copper Gateway has no SFP port for your SFP connection.');

    await user.click(screen.getByRole('button', { name: 'Find a gateway' }));
    expect(screen.getByText(/Only gateways that have a port for your SFP connection are listed/)).toBeInTheDocument();
    const add = screen.getByRole('button', { name: 'Add Fiber Gateway to the plan' });
    expect(add.closest('li')).toHaveTextContent(
      'Replaces Copper Gateway, which has no suitable port for your internet connection.',
    );
    await user.click(add);
    expect(checks).toHaveTextContent('Fiber Gateway has a 10 GbE SFP+ port for your SFP connection.');
    await user.selectOptions(screen.getByLabelText('Comes in on'), 'Not given');
    expect(stored('ispPort')).toBeUndefined();
    unmount();

    renderRoute(`/plan/${encodePlan(lines, ps, {}, {}, '', [], undefined, undefined, 'sfp')}`);
    expect(await screen.findByText(/Copper Gateway has no SFP port/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Comes in on')).not.toBeInTheDocument();
  });

  it('takes a number of days of footage to keep, checks the storage against it, and carries it in the link', async () => {
    const nvrs = [
      product({
        id: '1',
        slug: 'unvr',
        title: 'UNVR',
        category: 'physical-security-nvr',
        variants: [variant({ id: 'a', num: 1, sku: 'UNVR' })],
      }),
      product({
        id: '2',
        slug: 'cam',
        title: 'Camera',
        category: 'physical-security-bullet',
        variants: [variant({ id: 'b', num: 2, sku: 'CAM' })],
      }),
    ];
    const ds = [
      derived({ slug: 'unvr', known, metrics: [metric('nvr_cameras_4k', 18), metric('nvr_drive_bays', 4)] }),
      derived({ slug: 'cam', known, metrics: [metric('camera_megapixels', 8.3)] }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: nvrs }) }, 'GET /v1/derived': { body: ds } });
    const lines = [line({ ref: 'us/unvr', sku: 'UNVR' }), line({ ref: 'us/cam', sku: 'CAM', qty: 4 })];
    setPlan(lines);
    const user = userEvent.setup();
    const { unmount } = renderRoute('/plan');
    await openSettings();
    const box = await screen.findByLabelText('Days of footage to keep');
    const checks = screen.getByLabelText('Does it add up?');
    expect(checks).not.toHaveTextContent('Days of footage:');

    await user.type(box, '30');
    expect(checks).toHaveTextContent('Days of footage: UNVR has no storage, short of the 30 days you want.');
    expect(stored('keepDays')).toBe(30);
    await user.type(box, '0'); // 300, then too many, which changes nothing
    await user.type(box, '0');
    expect(stored('keepDays')).toBe(300);
    await user.clear(box);
    expect(stored('keepDays')).toBeUndefined();
    expect(checks).not.toHaveTextContent('Days of footage:');
    unmount();

    // Somebody else's plan says its target in the check, with no box to change it.
    renderRoute(`/plan/${encodePlan(lines, nvrs, {}, {}, '', [], 30)}`);
    expect(await screen.findByText(/short of the 30 days you want/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Days of footage to keep')).not.toBeInTheDocument();
  });

  it("keeps the drives of two NVRs apart, so choosing one's leaves the other's", async () => {
    products = [
      product({
        id: '1',
        slug: 'unvr',
        title: 'UNVR',
        category: 'physical-security-nvr',
        variants: [variant({ id: 'a', num: 1, sku: 'UNVR', price_cents: 29900 })],
      }),
      product({
        id: '2',
        slug: 'unvr-pro',
        title: 'UNVR Pro',
        category: 'physical-security-nvr',
        variants: [variant({ id: 'b', num: 2, sku: 'UNVR-PRO', price_cents: 49900 })],
      }),
      product({
        id: '3',
        slug: 'uacc-hdd-s-4tb',
        title: '4 TB drive',
        variants: [variant({ id: 'c', num: 3, sku: 'UACC-HDD-S-4TB', price_cents: 16500 })],
      }),
      product({
        id: '4',
        slug: 'uacc-hdd-e-16tb',
        title: '16 TB drive',
        variants: [variant({ id: 'd', num: 4, sku: 'UACC-HDD-E-16TB', price_cents: 72900 })],
      }),
    ];
    const ds = [
      derived({ slug: 'unvr', known, metrics: [metric('nvr_cameras_4k', 18), metric('nvr_drive_bays', 4)] }),
      derived({ slug: 'unvr-pro', known, metrics: [metric('nvr_cameras_4k', 30), metric('nvr_drive_bays', 7)] }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: ds } });
    setPlan([
      line({ ref: 'us/unvr', sku: 'UNVR', addedCents: 29900 }),
      line({ ref: 'us/unvr-pro', sku: 'UNVR-PRO', addedCents: 49900 }),
    ]);
    const user = userEvent.setup();
    renderRoute('/plan');
    await openRow('UNVR');
    await openRow('UNVR Pro');
    await user.selectOptions(await screen.findByLabelText('Drives for UNVR'), 'uacc-hdd-s-4tb');
    await user.selectOptions(screen.getByLabelText('Drives for UNVR Pro'), 'uacc-hdd-s-4tb'); // one line for both
    expect(stored('lines')).toEqual([
      'us/unvr:UNVR:1:29900',
      'us/uacc-hdd-s-4tb:UACC-HDD-S-4TB:11:16500',
      'us/unvr-pro:UNVR-PRO:1:49900',
    ]); // stored after the first NVR
    expect(screen.getByLabelText('Number of drives for UNVR')).toHaveValue('4');
    expect(screen.getByLabelText('Number of drives for UNVR Pro')).toHaveValue('7');
    expect(rowFor('4 TB drive')).toHaveTextContent('for UNVR and UNVR Pro');

    await user.selectOptions(screen.getByLabelText('Drives for UNVR Pro'), 'uacc-hdd-e-16tb'); // the UNVR keeps its four
    expect(stored('lines')).toEqual([
      'us/unvr:UNVR:1:29900',
      'us/uacc-hdd-s-4tb:UACC-HDD-S-4TB:4:16500',
      'us/unvr-pro:UNVR-PRO:1:49900',
      'us/uacc-hdd-e-16tb:UACC-HDD-E-16TB:7:72900',
    ]);
    expect(screen.getByLabelText('Drives for UNVR')).toHaveValue('uacc-hdd-s-4tb');
    expect(rowFor('4 TB drive')).toHaveTextContent('for UNVR');
    expect(rowFor('4 TB drive')).not.toHaveTextContent('UNVR Pro');

    await user.selectOptions(screen.getByLabelText('Drives for UNVR'), '');
    expect(stored('lines')).toEqual([
      'us/unvr:UNVR:1:29900',
      'us/unvr-pro:UNVR-PRO:1:49900',
      'us/uacc-hdd-e-16tb:UACC-HDD-E-16TB:7:72900',
    ]);
  });

  it("lets a drive line change size in place, and the NVR's drive picker follows", async () => {
    products = [
      product({
        id: '1',
        slug: 'unvr',
        title: 'UNVR',
        category: 'physical-security-nvr',
        variants: [variant({ id: 'a', num: 1, sku: 'UNVR', price_cents: 29900 })],
      }),
      product({
        id: '2',
        slug: 'uacc-hdd-s-4tb',
        title: '4 TB drive',
        variants: [variant({ id: 'b', num: 2, sku: 'UACC-HDD-S-4TB', price_cents: 16500 })],
      }),
      product({
        id: '3',
        slug: 'uacc-hdd-e-16tb',
        title: '16 TB drive',
        variants: [variant({ id: 'c', num: 3, sku: 'UACC-HDD-E-16TB', price_cents: 72900 })],
      }),
      product({
        id: '4',
        slug: 'uacc-hdd-e-8tb',
        title: '8 TB drive',
        variants: [variant({ id: 'd', num: 4, sku: 'UACC-HDD-E-8TB', status: 'SoldOut', price_cents: 37900 })],
      }),
    ];
    const ds = [derived({ slug: 'unvr', known, metrics: [metric('nvr_cameras_4k', 18), metric('nvr_drive_bays', 4)] })];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: ds } });
    setPlan([
      line({ ref: 'us/unvr', sku: 'UNVR', qty: 1, addedCents: 29900 }),
      line({ ref: 'us/uacc-hdd-e-8tb', sku: 'UACC-HDD-E-8TB', qty: 2, owned: 1, addedCents: 37900 }),
    ]);
    const user = userEvent.setup();
    renderRoute('/plan');
    await openRow('8 TB drive');
    await openRow('UNVR');
    const size = await screen.findByLabelText('Size of 8 TB drive');
    // The 8 TB drive isn't offered to an NVR, but a line that has it keeps it as a choice.
    expect(
      within(size)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['4 TB (+$165 each)', '8 TB (+$379 each) — sold out', '16 TB (+$729 each)']);
    expect(size).toHaveValue('uacc-hdd-e-8tb');
    await user.selectOptions(size, 'uacc-hdd-e-16tb'); // same place and quantity; the owned 8 TB drive isn't a 16 TB one
    expect(stored('lines')).toEqual(['us/unvr:UNVR:1:29900', 'us/uacc-hdd-e-16tb:UACC-HDD-E-16TB:2:72900']);
    expect(await screen.findByLabelText('Size of 16 TB drive')).toHaveValue('uacc-hdd-e-16tb');
    expect(screen.getByLabelText('Drives for UNVR')).toHaveValue('uacc-hdd-e-16tb');
    expect(screen.getByLabelText('Number of drives for UNVR')).toHaveValue('2');

    await user.selectOptions(screen.getByLabelText('Drives for UNVR'), 'uacc-hdd-s-4tb'); // and the other way
    await openRow('4 TB drive');
    expect(await screen.findByLabelText('Size of 4 TB drive')).toHaveValue('uacc-hdd-s-4tb');
    expect(screen.queryByLabelText('Variant of 4 TB drive')).not.toBeInTheDocument();
  });

  it('lets the way a switch is powered be chosen, and puts the adapter it runs on in the plan', async () => {
    products = [
      product({
        id: '1',
        slug: 'flex',
        title: 'Flex PoE',
        type: 'Switches',
        variants: [variant({ id: 'a', num: 1, sku: 'FLEX', price_cents: 19900 })],
      }),
      product({
        id: '2',
        slug: 'uacc-adapter-ac-210w',
        title: 'AC Adapter 210W',
        type: 'Accessories',
        variants: [variant({ id: 'b', num: 2, sku: 'ADAPTER', price_cents: 7900 })],
      }),
    ];
    const ds = [
      derived({
        slug: 'flex',
        known,
        ports: [port({ count: 8, poe_class: 'PoE++', poe_direction: 'out' })],
        poe_budget: [
          { name: 'PoE+ input', watts: 16, selected: false },
          { name: '210W AC adapter input', watts: 196, selected: true },
        ],
        power: [{ kind: 'ac', poe_class: '', detail: '(1) AC/DC adapter (Excluded)' }],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: ds } });
    setPlan([line({ ref: 'us/flex', sku: 'FLEX', qty: 2, addedCents: 19900 })]);
    const user = userEvent.setup();
    renderRoute('/plan');
    const choice = await screen.findByLabelText('Power for Flex PoE');
    expect(choice).toHaveValue(''); // not chosen yet, so asked without opening the row
    await user.selectOptions(choice, screen.getByRole('option', { name: /210W AC adapter: 196 W/ }));
    expect(stored('lines')).toEqual(['us/flex:FLEX:2:19900', 'us/uacc-adapter-ac-210w:ADAPTER:2:7900']);
    expect(stored('powering')).toEqual({ 'us/flex:FLEX': expect.any(Number) });
    // Answered, it goes into the row's words, which take the focus.
    expect(screen.queryByLabelText('Power for Flex PoE')).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: rowButton('Flex PoE') });
    expect(button).toHaveTextContent('210W AC adapter');
    expect(button).toHaveFocus();
  });

  it('adds an adapter for each switch that runs on one, when two products use the same adapter', async () => {
    const budget = [
      { name: 'PoE+ input', watts: 16, selected: false },
      { name: '210W AC adapter input', watts: 196, selected: true },
    ];
    const ports = [port({ count: 8, poe_class: 'PoE++', poe_direction: 'out' })];
    const power = [{ kind: 'ac' as const, poe_class: '', detail: '(1) AC/DC adapter (Excluded)' }];
    products = [
      product({
        id: '1',
        slug: 'flex',
        title: 'Flex PoE',
        type: 'Switches',
        variants: [variant({ id: 'a', num: 1, sku: 'FLEX', price_cents: 19900 })],
      }),
      product({
        id: '2',
        slug: 'flex-xg',
        title: 'Flex XG',
        type: 'Switches',
        variants: [variant({ id: 'b', num: 2, sku: 'FLEX-XG', price_cents: 29900 })],
      }),
      product({
        id: '3',
        slug: 'uacc-adapter-ac-210w',
        title: 'AC Adapter 210W',
        type: 'Accessories',
        variants: [variant({ id: 'c', num: 3, sku: 'ADAPTER', price_cents: 7900 })],
      }),
    ];
    const ds = [
      derived({ slug: 'flex', known, ports, poe_budget: budget, power }),
      derived({ slug: 'flex-xg', known, ports, poe_budget: budget, power }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: ds } });
    setPlan([
      line({ ref: 'us/flex', sku: 'FLEX', qty: 2, addedCents: 19900 }),
      line({ ref: 'us/flex-xg', sku: 'FLEX-XG', addedCents: 29900 }),
    ]);
    const user = userEvent.setup();
    renderRoute('/plan');
    await user.selectOptions(
      await screen.findByLabelText('Power for Flex PoE'),
      screen.getAllByRole('option', { name: /210W AC adapter/ })[0]!,
    );
    await user.selectOptions(
      screen.getByLabelText('Power for Flex XG'),
      within(screen.getByLabelText('Power for Flex XG')).getByRole('option', { name: /210W AC adapter/ }),
    );
    expect(stored('lines')).toEqual([
      'us/flex:FLEX:2:19900',
      'us/flex-xg:FLEX-XG:1:29900',
      'us/uacc-adapter-ac-210w:ADAPTER:3:7900',
    ]);
    await openRow('Flex XG');
    await user.selectOptions(
      screen.getByLabelText('Power for Flex XG'),
      within(screen.getByLabelText('Power for Flex XG')).getByRole('option', { name: /210W AC adapter/ }),
    ); // again: no more
    expect(stored('lines')).toEqual([
      'us/flex:FLEX:2:19900',
      'us/flex-xg:FLEX-XG:1:29900',
      'us/uacc-adapter-ac-210w:ADAPTER:3:7900',
    ]);
  });

  it('makes a switch with a 60 W or 210 W adapter in the box a matter of which product it is, in place', async () => {
    const budget = [
      { name: 'PoE+ input', watts: 16, selected: false },
      { name: '60W AC adapter input', watts: 52, selected: false },
      { name: '210W AC adapter input', watts: 202, selected: true },
    ];
    products = [
      product({
        id: '1',
        slug: 'usw-ultra',
        title: 'Switch Ultra',
        type: 'Switches',
        collection: 'pro-ultra',
        variants: [variant({ id: 'a', num: 1, sku: 'U', price_cents: 12900 })],
      }),
      product({
        id: '2',
        slug: 'usw-ultra-60w',
        title: 'Switch Ultra 60W',
        type: 'Switches',
        collection: 'pro-ultra',
        variants: [variant({ id: 'b', num: 2, sku: 'U60', price_cents: 15900 })],
      }),
      product({
        id: '3',
        slug: 'ap',
        title: 'Access Point',
        type: 'WiFi',
        variants: [variant({ id: 'c', num: 3, sku: 'AP', price_cents: 15000 })],
      }),
    ];
    const ports = [port({ count: 8, poe_class: 'PoE+', poe_direction: 'out' })];
    const ds = [
      derived({
        slug: 'usw-ultra',
        known,
        ports,
        poe_budget: budget,
        power: [{ kind: 'ac', poe_class: '', detail: '(1) AC/DC adapter (Excluded)' }],
      }),
      derived({
        slug: 'usw-ultra-60w',
        known,
        ports,
        poe_budget: budget.map((s) => ({ ...s, selected: s.name.startsWith('60W') })),
        power: [{ kind: 'ac', poe_class: '', detail: '(1) AC/DC adapter (Included)' }],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: ds } });
    setPlan([
      line({ ref: 'us/usw-ultra', sku: 'U', qty: 2, addedCents: 12900 }),
      line({ ref: 'us/ap', sku: 'AP', qty: 1, addedCents: 15000 }),
    ]);
    const user = userEvent.setup();
    renderRoute('/plan');
    const choice = await screen.findByLabelText('Power for Switch Ultra');
    expect(
      within(choice)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      'Choose how it is powered',
      'PoE+: 16 W',
      '60W AC adapter: 52 W (as Switch Ultra 60W)',
      '210W AC adapter: 202 W (adapter added)',
    ]); // no 210 W product here, so that one is an adapter to buy
    await user.selectOptions(choice, screen.getByRole('option', { name: /60W AC adapter/ }));
    // The line becomes the product that comes with it, where it was and as many; no adapter is added.
    expect(stored('lines')).toEqual(['us/usw-ultra-60w:U60:2:15900', 'us/ap:AP:1:15000']);
  });

  it('shows a price that has changed since the line was added', async () => {
    catalog();
    setPlan([line({ addedCents: 25000 })]);
    renderRoute('/plan');
    expect(await screen.findByText('was $250 when added')).toBeInTheDocument();
  });

  it('marks a line on sale, unless all of it is already owned', async () => {
    const sale = (slug: string, title: string, sku: string) =>
      product({ id: slug, slug, title, variants: [variant({ sku, price_cents: 39900, regular_price_cents: 49900 })] });
    products = [sale('gw', 'Sale Gateway', 'GW'), sale('cam', 'Owned Camera', 'CAM'), product({ slug: 'full' })];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: [] } });
    setPlan([
      line({ ref: 'us/gw', sku: 'GW', qty: 2, owned: 1 }),
      line({ ref: 'us/cam', sku: 'CAM', owned: 1 }),
      line({ ref: 'us/full', sku: 'SKU-1' }),
    ]);
    renderRoute('/plan');
    await screen.findByRole('link', { name: 'Sale Gateway' });
    expect(within(rowFor('Sale Gateway')).getByText('On sale')).toBeInTheDocument();
    expect(within(rowFor('Owned Camera')).queryByText('On sale')).toBeNull();
    expect(within(rowFor('Widget')).queryByText('On sale')).toBeNull();
  });

  it('keeps a line whose product is no longer tracked, uncounted, rather than dropping it', async () => {
    catalog();
    setPlan([line({}), line({ ref: 'us/vanished', sku: 'X' })]);
    renderRoute('/plan');
    await screen.findAllByText('No longer tracked');
    const totals = screen.getByLabelText('Totals');
    expect(totals).toHaveTextContent('Total $200');
    expect(totals).toHaveTextContent("1 line has no price and isn't counted.");
    expect(screen.getByLabelText('Does it add up?')).toHaveTextContent("The following items aren't in stock:");
  });

  it('works out whether the PoE devices fit, from the derived specs', async () => {
    catalog();
    setPlan([line({}), line({ ref: 'us/ap', sku: 'AP-1', qty: 6, addedCents: 15000 })]);
    renderRoute('/plan');
    const checks = await screen.findByLabelText('Does it add up?');
    expect(checks).toHaveTextContent('Devices can draw up to 120 W, over the 100 W the plan supplies.');
    expect(checks).toHaveTextContent('6 PoE+ devices for 8 PoE+ ports.');
  });

  it('offers to find a switch when the plan lacks power or ports, and adds the one chosen', async () => {
    catalog();
    const user = userEvent.setup();
    // Six access points draw 120 W; the one switch in the plan supplies 100 W.
    setPlan([line({}), line({ ref: 'us/ap', sku: 'AP-1', qty: 6, addedCents: 15000 })]);
    renderRoute('/plan');
    await user.click(await screen.findByRole('button', { name: 'Find a switch' }));
    const finder = await screen.findByLabelText('Switches that would cover it');
    expect(finder).toHaveTextContent('Cheapest that fits');
    await user.click(within(finder).getByRole('button', { name: /^Add .*PoE Switch to the plan$/ }));
    await waitFor(() => expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('of the 200 W supplied'));
    expect(screen.queryByLabelText('Switches that would cover it')).not.toBeInTheDocument();
  });

  it('offers a PoE injector for the device the switch has no power left for, and adds the one chosen', async () => {
    catalog();
    const user = userEvent.setup();
    const injector = product({
      id: '9',
      slug: 'injector',
      title: 'PoE+ Injector',
      type: 'Accessories',
      variants: [variant({ id: 'i', num: 9, sku: 'INJ-30', price_cents: 1500 })],
    });
    const weak = product({
      id: '8',
      slug: 'weak',
      title: 'PoE Injector',
      type: 'Accessories',
      variants: [variant({ id: 'w', num: 8, sku: 'INJ-15', price_cents: 800 })],
    });
    const inj = (slug: string, cls: string, watts: number) =>
      derived({
        slug,
        known,
        ports: [
          port({ count: 1, source: 'injector' }),
          port({ count: 1, poe_class: cls, poe_direction: 'out', source: 'injector' }),
        ],
        metrics: [metric('poe_budget_w', watts)],
        power: [{ kind: 'ac', poe_class: '', detail: 'AC' }],
      });
    const ds = [
      derived({
        slug: 'switch',
        known,
        ports: [port({ count: 8, poe_class: 'PoE+', poe_direction: 'out' })],
        metrics: [metric('poe_budget_w', 100)],
        power: [{ kind: 'ac', poe_class: '', detail: 'AC' }],
      }),
      derived({
        slug: 'ap',
        known,
        ports: [port({ count: 1, poe_class: 'PoE+', poe_direction: 'in' })],
        metrics: [metric('power_draw_max_w', 20)],
      }),
      inj('injector', 'PoE+', 30),
      inj('weak', 'PoE', 15.4),
    ];
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: [...products, injector, weak] }) },
      'GET /v1/derived': { body: ds },
    });
    // Six access points draw 120 W of the switch's 100 W, and it has ports to spare.
    setPlan([line({}), line({ ref: 'us/ap', sku: 'AP-1', qty: 6, addedCents: 15000 })]);
    renderRoute('/plan');
    await user.click(await screen.findByRole('button', { name: 'Find a PoE injector' }));
    const finder = await screen.findByLabelText(/^PoE injectors that would power /);
    expect(finder).toHaveTextContent('Cheapest that fits');
    expect(finder).toHaveTextContent('PoE+ Injector');
    expect(finder).not.toHaveTextContent('1 × PoE Injector'); // too low a class for a PoE+ device
    await user.click(within(finder).getByRole('button', { name: 'Add PoE+ Injector to the plan' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent(
        'Devices draw up to 120 W of the 130 W supplied.',
      ),
    );
    expect(screen.queryByRole('button', { name: 'Find a PoE injector' })).not.toBeInTheDocument();
  });

  it('shows how each suggested switch is powered, with AC and PoE accepted and DC not by default', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({}), line({ ref: 'us/ap', sku: 'AP-1', qty: 6, addedCents: 15000 })]);
    renderRoute('/plan');
    await user.click(await screen.findByRole('button', { name: 'Find a switch' }));
    const finder = await screen.findByLabelText('Switches that would cover it');
    expect(within(finder).getByRole('checkbox', { name: 'AC' })).toBeChecked();
    expect(within(finder).getByRole('checkbox', { name: 'PoE' })).toBeChecked();
    expect(within(finder).getByRole('checkbox', { name: 'DC' })).not.toBeChecked();
    expect(finder).toHaveTextContent('Powered by AC');
    await user.click(within(finder).getByRole('checkbox', { name: 'AC' }));
    expect(finder).toHaveTextContent('No switch we track');
    expect(finder).toHaveTextContent('would work on others');
  });

  it('still offers a switch when the plan already has the power and ports, to leave ports free', async () => {
    catalog();
    setPlan([line({}), line({ ref: 'us/ap', sku: 'AP-1', qty: 2, addedCents: 15000 })]);
    renderRoute('/plan');
    await screen.findByLabelText('Does it add up?');
    // Nothing is short, so it is offered for the network as a whole and not under a check.
    const find = screen.getByRole('button', { name: 'Find a switch' });
    expect(find.closest('li')).toBeNull();
    expect(find.closest('section')).toHaveAccessibleName('Network');
    await userEvent.click(find);
    const finder = await screen.findByLabelText('Switches that would cover it');
    expect(finder).toHaveTextContent('The plan already has the PoE power and switch ports its devices need.');
    expect(finder).not.toHaveTextContent('No switch we track');
  });

  it('says so when the plan is empty', async () => {
    catalog();
    renderRoute('/plan');
    expect(await screen.findByText(/Nothing in the plan yet/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Does it add up?')).not.toBeInTheDocument();
  });

  it('clears the plan only after being asked twice', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({})]);
    renderRoute('/plan');
    await choose('Clear the plan');
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByRole('link', { name: 'PoE Switch' })).toBeInTheDocument();
    await choose('Clear the plan');
    await user.click(screen.getByRole('button', { name: 'Yes, clear the plan' }));
    expect(await screen.findByText(/Nothing in the plan yet/)).toBeInTheDocument();
    expect(stored('lines')).toEqual([]);
  });

  it('offers a link that carries the plan', async () => {
    catalog();
    setPlan([line({ qty: 2 })]);
    renderRoute('/plan');
    expect(screen.queryByLabelText('Link to this plan')).not.toBeInTheDocument(); // behind the share button
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Share this plan' }));
    const box = await screen.findByLabelText('Link to this plan');
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(box).toHaveValue(
      `${window.location.origin}/plan/${encodePlan([line({ qty: 2 })], products, {}, {}, 'My Plan')}`,
    );
  });
});

describe('the topology', () => {
  it('draws the gateway, what hangs from it and the devices on it, below the plan and shut when narrow', async () => {
    products = [
      product({
        id: '1',
        slug: 'gw',
        title: 'Gateway',
        type: 'Gateways',
        variants: [variant({ id: 'a', num: 1, sku: 'GW', price_cents: 20000 })],
      }),
      product({
        id: '2',
        slug: 'switch',
        title: 'PoE Switch',
        type: 'Switches',
        variants: [variant({ id: 'b', num: 2, sku: 'SW-8', price_cents: 20000 })],
      }),
      product({
        id: '3',
        slug: 'ap',
        title: 'Access Point',
        type: 'WiFi',
        variants: [variant({ id: 'c', num: 3, sku: 'AP-1', price_cents: 15000 })],
      }),
    ];
    const ds = [
      derived({ slug: 'gw', known, ports: [port({ count: 2, max_speed_mbps: 1000 })] }),
      derived({
        slug: 'switch',
        known,
        ports: [port({ count: 8, poe_class: 'PoE+', poe_direction: 'out' })],
        metrics: [metric('poe_budget_w', 100)],
      }),
      derived({
        slug: 'ap',
        known,
        ports: [port({ count: 1, poe_class: 'PoE+', poe_direction: 'in' })],
        metrics: [metric('power_draw_max_w', 20)],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: ds } });
    setPlan([line({ ref: 'us/gw', sku: 'GW' }), line({}), line({ ref: 'us/ap', sku: 'AP-1', qty: 3 })]);
    renderRoute('/plan');
    const tree = await screen.findByRole('list', { name: 'Device topology' });
    const top = within(tree).getAllByRole('listitem');
    expect(top[0]).toHaveTextContent('Gateway');
    expect(within(tree).getByText(/Access Point/)).toHaveTextContent('Access Point × 3');
    const section = screen.getByLabelText('Topology');
    expect(section.querySelector('details')).not.toHaveAttribute('open'); // no wide screen in a test
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toHaveTextContent('125%');
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toHaveTextContent('75%');
    await user.click(screen.getByRole('button', { name: 'Reset zoom' }));
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeDisabled();
    const labels = [
      ...document.querySelectorAll('[aria-label="Plan"],[aria-label="Topology"],[aria-label="Does it add up?"]'),
    ].map((e) => e.getAttribute('aria-label'));
    expect(labels).toEqual(['Plan', 'Topology', 'Does it add up?']);
  });
});

describe('marking what is owned', () => {
  const owned = () => getPlan().map((l) => [l.sku, l.owned ?? 0]);
  const box = (name: string | RegExp) => within(screen.getByRole('dialog')).getByRole('checkbox', { name });

  it('marks several lines at once, changing nothing until it is saved', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({ qty: 3 }), line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 })]);
    renderRoute('/plan');
    await choose('Mark what I own');
    const dialog = screen.getByRole('dialog', { name: 'Mark what you own' });
    expect(within(dialog).getByRole('status')).toHaveTextContent('Left to buy: $750');
    // Only a line of several has a count.
    expect(within(dialog).getAllByRole('combobox')).toHaveLength(1);

    await user.selectOptions(within(dialog).getByLabelText('How many of PoE Switch 8 port you already own'), '2');
    expect(box(/^PoE Switch/)).toBePartiallyChecked();
    expect(box('Everything')).toBePartiallyChecked();
    await user.click(box(/^Access Point/));
    expect(within(dialog).getByRole('status')).toHaveTextContent('Left to buy: $200');
    expect(owned()).toEqual([
      ['SW-8', 0],
      ['AP-1', 0],
    ]);

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(owned()).toEqual([
      ['SW-8', 2],
      ['AP-1', 1],
    ]);
    expect(screen.getByLabelText('Totals')).toHaveTextContent('Total $200');
  });

  it('marks everything, or nothing, and forgets it all when cancelled', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({ qty: 3, owned: 1 }), line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 })]);
    renderRoute('/plan');
    await choose('Mark what I own');
    await user.click(box('Everything'));
    expect(box(/^PoE Switch/)).toBeChecked();
    expect(box(/^Access Point/)).toBeChecked();
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('Nothing left to buy');
    await user.click(box('Everything'));
    expect(box(/^PoE Switch/)).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(owned()).toEqual([
      ['SW-8', 1],
      ['AP-1', 0],
    ]);

    await choose('Mark what I own');
    expect(box(/^PoE Switch/)).toBePartiallyChecked();
    await user.click(box('Everything'));
    // A line changed elsewhere meanwhile keeps to its quantity, and one that went stays gone.
    act(() => setPlan([line({ qty: 2 })]));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(owned()).toEqual([['SW-8', 2]]);
  });

  it('has nothing to mark in an empty plan', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    await screen.findByText(/Nothing in the plan yet/);
    await user.click(screen.getByRole('button', { name: 'Plan actions' }));
    expect(screen.getByRole('menuitem', { name: 'Mark what I own' })).toBeDisabled();
  });
});

describe('several plans', () => {
  it('starts with “My Plan”, which can be renamed', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    expect(await screen.findByRole('combobox', { name: 'Which plan' })).toHaveDisplayValue('My Plan');
    await choose('Rename');
    await user.keyboard('Office{Enter}');
    expect(screen.getByRole('combobox', { name: 'Which plan' })).toHaveDisplayValue('Office');
    expect(stored('name')).toBe('Office');
  });

  it('keeps each plan’s lines apart, and can start and delete them', async () => {
    catalog();
    setPlan([line({})]);
    const user = userEvent.setup();
    renderRoute('/plan');
    await choose('New plan');
    await user.keyboard('Second{Enter}');
    await done();
    expect(await screen.findByText(/Nothing in the plan yet/)).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Which plan' }), 'My Plan');
    expect(await screen.findByLabelText('Quantity of PoE Switch')).toBeInTheDocument();
    await choose('Delete');
    await user.click(
      within(screen.getByRole('dialog', { name: 'Delete this plan?' })).getByRole('button', { name: 'Delete' }),
    );
    expect(screen.getByRole('combobox', { name: 'Which plan' })).toHaveDisplayValue('Second');
    expect(screen.getByRole('combobox', { name: 'Which plan' }).querySelectorAll('option')).toHaveLength(1);
  });

  it('won’t take a name another plan has, and numbers the suggestion for a shared plan saved twice', async () => {
    catalog();
    const user = userEvent.setup();
    const { router } = renderRoute(`/plan/${encodePlan([line({})], products, {}, {}, 'Garage rack')}`);
    await user.click(await screen.findByRole('button', { name: 'Save as a new plan' }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/plan'));
    await router.navigate({
      to: '/plan/$slug',
      params: { slug: encodePlan([line({})], products, {}, {}, 'Garage rack') },
    });
    await user.click(await screen.findByRole('button', { name: 'Save as a new plan' }));
    expect(screen.getByRole('textbox')).toHaveValue('Garage rack (2)');
    await user.clear(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), 'garage RACK');
    expect(screen.getByRole('alert')).toHaveTextContent('already have a plan called');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: 'Save as a new plan' })).toBeInTheDocument();
  });

  it('lists the plans alphabetically, numbers in order', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute('/plan');
    for (const n of ['zebra', 'Plan 10', 'Plan 2', 'apple']) {
      await choose('New plan');
      await user.keyboard(`${n}{Enter}`);
      await done();
    }
    const names = within(screen.getByRole('combobox', { name: 'Which plan' }))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(names).toEqual(['apple', 'My Plan', 'Plan 2', 'Plan 10', 'zebra']);
  });

  it('keeps a name to 50 characters', async () => {
    catalog();
    renderRoute('/plan');
    await choose('Rename');
    expect(screen.getByRole('textbox')).toHaveAttribute('maxlength', '50');
  });
});

describe('a shared plan', () => {
  const link = (lines: PlanLine[], name = '') => `/plan/${encodePlan(lines, products, {}, {}, name)}`;

  it('is shown read-only, apart from the visitor’s own plan', async () => {
    catalog();
    setPlan([line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 })]);
    renderRoute(link([line({ qty: 3 })]));
    await screen.findByText(/someone shared with you/);
    await waitFor(() => expect(rowFor('PoE Switch')).toHaveTextContent('$600'));
    expect(screen.queryByRole('link', { name: 'Access Point' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Quantity of/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove |, options for / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Add to the plan|Plan actions)$/ })).not.toBeInTheDocument();
  });

  it('names the plan it carries, which the visitor sees', async () => {
    catalog();
    renderRoute(`/plan/${encodePlan([line({})], products, {}, {}, 'Garage rack')}`);
    expect(await screen.findByText('Garage rack')).toBeInTheDocument();
  });

  it('is saved as a new plan, under the name it came with, by one click and Enter, leaving the visitor’s own plan as it was', async () => {
    catalog();
    const user = userEvent.setup();
    setPlan([line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 })]);
    const { router } = renderRoute(link([line({ qty: 3 })], 'Garage rack'));
    await user.click(await screen.findByRole('button', { name: 'Save as a new plan' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as a new plan' });
    expect(within(dialog).getByRole('textbox')).toHaveValue('Garage rack');
    expect(within(dialog).getByRole('textbox')).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/plan'));
    expect(stored('lines')).toEqual(['us/switch:SW-8:3:20000']);
    expect(stored('name')).toBe('Garage rack');
    expect(await screen.findByLabelText('Quantity of PoE Switch')).toHaveValue(3);
    // The one she had is still there, under the switcher.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Which plan' }), 'My Plan');
    expect(await screen.findByRole('link', { name: 'Access Point' })).toBeInTheDocument();
  });

  it('can be saved under another name', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute(link([line({})], 'Garage rack'));
    await user.click(await screen.findByRole('button', { name: 'Save as a new plan' }));
    await user.keyboard('Shop{Enter}');
    await waitFor(() => expect(stored('name')).toBe('Shop'));
  });

  it('“back” leaves the visitor’s plan untouched', async () => {
    catalog();
    const user = userEvent.setup();
    renderRoute(link([line({})]));
    await user.click(await screen.findByRole('button', { name: 'Back to my plan' }));
    expect(await screen.findByText(/Nothing in the plan yet/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Which plan' }).querySelectorAll('option')).toHaveLength(1);
  });

  it('says so when the link holds no plan', async () => {
    catalog();
    renderRoute('/plan/!!!');
    expect(await screen.findByText(/doesn't hold a plan/)).toBeInTheDocument();
    expect(screen.queryByText(/someone shared/)).not.toBeInTheDocument();
  });

  it('says how many items it holds that are not tracked here', async () => {
    catalog();
    const stray = encodePlan(
      [line({}), line({ ref: 'us/x', sku: 'X' })],
      [product({ id: 'x', slug: 'x', variants: [variant({ num: 99, sku: 'X' })] }), ...products],
    );
    renderRoute(`/plan/${stray}`);
    expect(await screen.findByText(/1 item in it isn’t tracked here/)).toBeInTheDocument();
    await waitFor(() => expect(rowFor('PoE Switch')).toBeInTheDocument());
  });
});

describe('Converting to another region', () => {
  it('opens the plan as a new plan in the other region, and says what could not come along', async () => {
    const eu = (over: Parameters<typeof product>[0]) => product({ region: 'eu', ...over });
    const all = [
      product({
        id: '1',
        slug: 'switch',
        title: 'PoE Switch',
        variants: [variant({ id: 'a', num: 1, sku: 'SW-8', price_cents: 20000 })],
      }),
      product({
        id: '2',
        slug: 'ap',
        title: 'Access Point',
        variants: [variant({ id: 'c', num: 3, sku: 'AP-1', price_cents: 15000 })],
      }),
      eu({
        id: '1',
        slug: 'switch',
        title: 'PoE Switch',
        variants: [variant({ id: 'e', num: 11, sku: 'SW-8-EU', currency: 'EUR', price_cents: 18000 })],
      }),
    ];
    stubFetch({
      'GET /v1/products': { body: productsResponse({ regions: ['us', 'eu'], products: all }) },
      'GET /v1/derived': { body: [] },
    });
    setPlan([line({ qty: 2 }), line({ ref: 'us/ap', sku: 'AP-1', qty: 1, addedCents: 15000 })]);
    renderRoute('/plan');

    await choose('Convert to another region');
    const dialog = screen.getByRole('dialog', { name: 'Convert this plan' });
    expect(within(dialog).getByRole('combobox')).toHaveValue('eu'); // not the region it is in
    expect(within(dialog).getByText(/1 of 2 lines carry over to Europe/)).toBeInTheDocument();
    expect(within(dialog).getByText(/SW-8 → SW-8-EU/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Access Point is not sold there/)).toBeInTheDocument();

    const link = within(dialog).getByRole('link', { name: /Open the converted plan in a new tab/ });
    expect(link).toHaveAttribute('target', '_blank');
    const slug = link.getAttribute('href')!.replace('/plan/', '');
    expect(slug).toBe(
      encodePlan([{ ref: 'eu/switch', sku: 'SW-8-EU', qty: 2, addedCents: null }], all, {}, {}, 'My Plan'),
    );
    // Hers is untouched.
    expect(stored('lines')).toHaveLength(2);
  });
});

describe('A plan from another region than the picked one', () => {
  const eu = (over: Parameters<typeof product>[0]) => product({ region: 'eu', ...over });
  const all = () => [
    product({
      id: '1',
      slug: 'switch',
      title: 'PoE Switch',
      variants: [variant({ id: 'a', num: 1, sku: 'SW-8', price_cents: 20000 })],
    }),
    eu({
      id: '1',
      slug: 'switch',
      title: 'PoE Switch',
      variants: [variant({ id: 'e', num: 11, sku: 'SW-8-EU', currency: 'EUR', price_cents: 18000 })],
    }),
    eu({
      id: '2',
      slug: 'ap',
      title: 'Access Point',
      variants: [variant({ id: 'f', num: 12, sku: 'AP-1-EU', currency: 'EUR', price_cents: 15000 })],
    }),
  ];
  const serve = () =>
    stubFetch({
      'GET /v1/products': { body: productsResponse({ regions: ['us', 'eu'], products: all() }) },
      'GET /v1/derived': { body: [] },
    });

  it('says so, and offers to convert it to the picked region as the call to action', async () => {
    serve();
    setPlan([line({ ref: 'eu/switch', sku: 'SW-8-EU', qty: 1, addedCents: null })]);
    renderRoute('/plan');

    expect(
      await screen.findByText('This plan is made of Europe store products, but your region is set to United States.'),
    ).toBeInTheDocument();
    const buttons = within(screen.getByRole('status'))
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(buttons).toEqual(['Switch region to Europe', 'Convert plan to United States']); // the switch first, and not the call to action
    await userEvent.click(screen.getByRole('button', { name: 'Convert plan to United States' }));
    expect(within(screen.getByRole('dialog', { name: 'Convert this plan' })).getByRole('combobox')).toHaveValue('us');
  });

  it("switches the region to the plan's from the banner", async () => {
    serve();
    setPlan([line({ ref: 'eu/switch', sku: 'SW-8-EU', qty: 1, addedCents: null })]);
    renderRoute('/plan');
    await userEvent.click(await screen.findByRole('button', { name: 'Switch region to Europe' }));
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(localStorage.getItem('restock-radar.region')).toBe('eu');
  });

  it('says nothing when the plan is in the picked region', async () => {
    serve();
    setPlan([line({ qty: 1 })]);
    renderRoute('/plan');
    await screen.findByText('PoE Switch');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('says when it mixes stores, whichever is picked', async () => {
    serve();
    setPlan([line({ qty: 1 }), line({ ref: 'eu/ap', sku: 'AP-1-EU', qty: 1, addedCents: null })]);
    renderRoute('/plan');
    expect(
      await screen.findByText(/This plan mixes stores: 1 line from United States, 1 line from Europe\./),
    ).toBeInTheDocument();
  });
});

describe('Adding to a plan from another region than the picked one', () => {
  const eu = (over: Parameters<typeof product>[0]) => product({ region: 'eu', ...over });
  const all = () => [
    product({
      id: '1',
      slug: 'switch',
      title: 'PoE Switch',
      variants: [variant({ id: 'a', num: 1, sku: 'SW-8', price_cents: 20000 })],
    }),
    product({
      id: '2',
      slug: 'ap',
      title: 'Access Point',
      variants: [variant({ id: 'c', num: 3, sku: 'AP-1', price_cents: 15000 })],
    }),
    eu({
      id: '1',
      slug: 'switch',
      title: 'PoE Switch',
      variants: [variant({ id: 'e', num: 11, sku: 'SW-8-EU', currency: 'EUR', price_cents: 18000 })],
    }),
    eu({
      id: '2',
      slug: 'ap',
      title: 'Access Point',
      variants: [variant({ id: 'f', num: 12, sku: 'AP-1-EU', currency: 'EUR', price_cents: 15000 })],
    }),
  ];
  const serve = () =>
    stubFetch({
      'GET /v1/products': { body: productsResponse({ regions: ['us', 'eu'], products: all() }) },
      'GET /v1/derived': { body: [] },
    });

  it("warns in the add dialog, and switches to the plan's region on request", async () => {
    serve();
    setPlan([line({ ref: 'eu/switch', sku: 'SW-8-EU', addedCents: null })]);
    const user = userEvent.setup();
    renderRoute('/plan');
    const dialog = await openAdd('UniFi products');
    expect(
      within(dialog).getByText(
        /Your region is set to United States, so what you add here comes from its store\. Most of this plan is from Europe\./,
      ),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Switch to Europe' }));
    await waitFor(() => expect(within(dialog).queryByText(/Your region is set to/)).not.toBeInTheDocument());
    expect(localStorage.getItem('restock-radar.region')).toBe('eu');
    expect(screen.getByRole('combobox', { name: 'Search products to add' })).toHaveFocus();
  });

  it('does not warn when the plan agrees with the picker, or is empty', async () => {
    serve();
    setPlan([]);
    renderRoute('/plan');
    await openAdd('UniFi products');
    expect(screen.queryByText(/Your region is set to/)).not.toBeInTheDocument();
  });

  it("offers to replace a line from another store with the main store's equivalent, in a plan that mixes them", async () => {
    serve();
    setPlan([
      line({}),
      line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 }),
      line({ ref: 'eu/ap', sku: 'AP-1-EU', addedCents: null }),
    ]);
    const user = userEvent.setup();
    renderRoute('/plan');
    // Only the line that isn't the plan's main region's has it.
    const link = await screen.findByRole('button', { name: 'Replace with United States equivalent' });
    expect(screen.getAllByRole('button', { name: /^Replace with/ })).toHaveLength(1);
    await user.click(link);
    await waitFor(() => expect(stored('lines')).toHaveLength(2));
    expect(screen.queryByRole('button', { name: /^Replace with/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Quantity of Access Point')).toHaveValue(2); // folded into the line it already had
  });

  it('offers no replacement where the main store has no equivalent', async () => {
    stubFetch({
      'GET /v1/products': {
        body: productsResponse({
          regions: ['us', 'eu'],
          products: [
            ...all().slice(0, 3),
            eu({
              id: '9',
              slug: 'exclusive',
              title: 'Exclusive',
              variants: [variant({ id: 'x', num: 20, sku: 'EX-1', currency: 'EUR', price_cents: 1000 })],
            }),
          ],
        }),
      },
      'GET /v1/derived': { body: [] },
    });
    setPlan([
      line({}),
      line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 }),
      line({ ref: 'eu/exclusive', sku: 'EX-1', addedCents: null }),
    ]);
    renderRoute('/plan');
    await screen.findByRole('link', { name: 'Exclusive' });
    expect(screen.queryByRole('button', { name: /^Replace with/ })).not.toBeInTheDocument();
  });
});

describe('replacing a switch', () => {
  const switches = () => {
    const sw = (id: string, num: number, title: string, price_cents: number) =>
      product({
        id,
        slug: id,
        title,
        type: 'Switches',
        variants: [variant({ id, num, sku: id.toUpperCase(), price_cents })],
      });
    const prods = [
      sw('old', 1, 'Old Switch', 30000),
      sw('new', 2, 'New Switch', 20000),
      product({
        id: 'ap',
        slug: 'ap',
        title: 'Access Point',
        type: 'WiFi',
        variants: [variant({ id: 'c', num: 3, sku: 'AP-1', price_cents: 15000 })],
      }),
    ];
    const poeSwitch = (slug: string) =>
      derived({
        slug,
        known,
        ports: [port({ count: 8, poe_class: 'PoE+', poe_direction: 'out' })],
        metrics: [metric('poe_budget_w', 100)],
        power: [{ kind: 'ac', poe_class: '', detail: 'AC' }],
      });
    const ds = [
      poeSwitch('old'),
      poeSwitch('new'),
      derived({
        slug: 'ap',
        known,
        ports: [port({ count: 1, poe_class: 'PoE+', poe_direction: 'in' })],
        metrics: [metric('power_draw_max_w', 20)],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: prods }) }, 'GET /v1/derived': { body: ds } });
  };
  const ap = line({ ref: 'us/ap', sku: 'AP-1', addedCents: 15000 });

  it('finds others as if the switch were not in the plan, and puts the chosen one where it was', async () => {
    switches();
    const user = userEvent.setup();
    setPlan([line({ ref: 'us/old', sku: 'OLD', addedCents: 30000 }), ap]);
    renderRoute('/plan');

    await openRow('Old Switch');
    await user.click(await screen.findByRole('button', { name: 'Replace Old Switch' }));
    const finder = within(await screen.findByLabelText(/^Switches to replace /));
    expect(finder.getByRole('heading', { name: 'Switches to replace Old Switch' })).toBeInTheDocument();
    expect(finder.queryByRole('link', { name: 'Old Switch' })).not.toBeInTheDocument();
    await openRow('Access Point');
    expect(screen.queryByRole('button', { name: 'Replace Access Point' })).not.toBeInTheDocument();

    await user.click(finder.getByRole('button', { name: 'Replace Old Switch with New Switch' }));
    await waitFor(() => expect(stored('lines')).toEqual(['us/new:NEW:1:20000', 'us/ap:AP-1:1:15000']));
    expect(screen.queryByLabelText(/^Switches to replace /)).not.toBeInTheDocument();
  });

  it('lets a row say what it plugs into, keeps that when the switch is replaced, and forgets it when it is removed', async () => {
    switches();
    const user = userEvent.setup();
    const old = line({ ref: 'us/old', sku: 'OLD', addedCents: 30000 });
    setPlan([old, ap]);
    setDevices([
      {
        kind: 'switch',
        id: 'garage',
        name: 'Garage switch',
        ports: [{ count: 8, media: 'rj45', speedMbps: 1000, poe: '' }],
        rackUnits: 0,
        count: 1,
      },
      { kind: 'device', id: 'nas', name: 'NAS', media: 'rj45', speedMbps: 1000, poe: '', count: 1 },
    ]);
    renderRoute('/plan');
    const checks = await screen.findByLabelText('Does it add up?');
    await openRow('Access Point');
    await openRow('Old Switch');
    await openRow('NAS');
    const pick = await screen.findByRole('combobox', { name: 'What Access Point plugs into' });
    expect(pick).toHaveDisplayValue('Automatic');
    expect(
      within(pick)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Automatic', 'Old Switch', 'Garage switch']);
    expect(screen.queryByRole('combobox', { name: 'What Old Switch plugs into' })).not.toBeInTheDocument();

    await user.selectOptions(pick, 'Garage switch'); // which gives no PoE
    await waitFor(() => expect(checks).toHaveTextContent(/Garage switch has no PoE port .* left for 1 × Access Point/));
    await user.selectOptions(pick, 'Old Switch');
    await waitFor(() => expect(checks).not.toHaveTextContent('Garage switch has no PoE port'));
    await user.selectOptions(screen.getByRole('combobox', { name: 'What NAS plugs into' }), 'Old Switch');
    expect(stored('plugs')).toEqual({ 'us/ap:AP-1': 'us/old:OLD', '/device-nas:device': 'us/old:OLD' });

    await user.click(screen.getByRole('button', { name: 'Replace Old Switch' }));
    await user.click(await screen.findByRole('button', { name: 'Replace Old Switch with New Switch' }));
    await waitFor(() =>
      expect(stored('plugs')).toEqual({ 'us/ap:AP-1': 'us/new:NEW', '/device-nas:device': 'us/new:NEW' }),
    );
    expect(screen.getByRole('combobox', { name: 'What NAS plugs into' })).toHaveDisplayValue('New Switch');

    await openRow('New Switch');
    await user.click(screen.getByRole('button', { name: 'Remove New Switch from the plan' }));
    await waitFor(() => expect(stored('plugs')).toBeUndefined());
    // One switch left is no choice.
    expect(screen.queryByRole('combobox', { name: 'What NAS plugs into' })).not.toBeInTheDocument();
  });

  it('says when nothing else needs a switch', async () => {
    switches();
    const user = userEvent.setup();
    setPlan([line({ ref: 'us/old', sku: 'OLD', addedCents: 30000 })]);
    renderRoute('/plan');
    await openRow('Old Switch');
    await user.click(await screen.findByRole('button', { name: 'Replace Old Switch' }));
    expect(await screen.findByText(/Nothing else in the plan needs a switch/)).toBeInTheDocument();
  });
});

describe('replacing other kinds of product', () => {
  const item = (slug: string, num: number, title: string, type: string, price_cents: number, category = '') =>
    product({
      id: slug,
      slug,
      title,
      type,
      category,
      variants: [variant({ id: slug, num, sku: slug.toUpperCase(), price_cents })],
    });
  const net = port({ count: 4 });
  const nvr = [metric('nvr_cameras_hd', 60), metric('nvr_cameras_2k', 30), metric('nvr_cameras_4k', 18)];
  const injectorPorts = [
    port({ count: 1, source: 'injector' }),
    port({ count: 1, poe_class: 'PoE+', poe_direction: 'out', source: 'injector' }),
  ];
  const serve = () => {
    const prods = [
      item('sw', 1, 'Plain Switch', 'Switches', 10000),
      item('gw-a', 2, 'Gateway A', 'Gateways', 20000),
      item('gw-b', 3, 'Gateway B', 'Gateways', 25000),
      item('nvr-a', 4, 'Recorder A', 'Cameras & Security', 30000, 'physical-security-nvr'),
      item('nvr-b', 5, 'Recorder B', 'Cameras & Security', 35000, 'physical-security-nvr'),
      item('cam', 6, 'Dome Camera', 'Cameras & Security', 15000, 'physical-security-dome-turret'),
      item('console', 7, 'Big Console', 'Gateways', 50000),
      item('inj-a', 8, 'Injector A', 'Accessories', 1500),
      item('inj-b', 9, 'Injector B', 'Accessories', 1200),
      item('ap', 10, 'Access Point', 'WiFi', 15000),
      item('key', 11, 'Controller Key', 'Cloud Keys', 18000),
      item('router', 12, 'Router Only', 'Gateways', 9000),
    ];
    const gateway = (slug: string, more: ReturnType<typeof metric>[] = []) =>
      derived({ slug, known, ports: [net], metrics: [metric('app_network', 1), ...more] });
    const injector = (slug: string) =>
      derived({
        slug,
        known,
        ports: injectorPorts,
        metrics: [metric('poe_budget_w', 30)],
        power: [{ kind: 'ac', poe_class: '', detail: 'AC' }],
      });
    const ds = [
      derived({ slug: 'sw', known, ports: [net] }),
      gateway('gw-a'),
      gateway('gw-b'),
      derived({ slug: 'nvr-a', known, metrics: nvr }),
      derived({ slug: 'nvr-b', known, metrics: nvr }),
      derived({
        slug: 'cam',
        known,
        metrics: [metric('camera_megapixels', 8), metric('power_draw_max_w', 8)],
        power: [{ kind: 'poe', poe_class: 'PoE', detail: 'PoE' }],
      }),
      gateway('console', nvr),
      derived({ slug: 'key', known, ports: [port({ count: 1 })], metrics: [metric('app_network', 1)] }),
      derived({ slug: 'router', known, ports: [net] }),
      injector('inj-a'),
      injector('inj-b'),
      derived({
        slug: 'ap',
        known,
        ports: [port({ count: 1, poe_class: 'PoE+', poe_direction: 'in' })],
        metrics: [metric('power_draw_max_w', 20)],
      }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products: prods }) }, 'GET /v1/derived': { body: ds } });
  };
  const held = (slug: string, price: number) => line({ ref: `us/${slug}`, sku: slug.toUpperCase(), addedCents: price });
  const refs = () => (stored('lines') as string[]).map((l) => l.split(':')[0]);
  const open = async (plan: PlanLine[], title: string) => {
    serve();
    const user = userEvent.setup();
    setPlan(plan);
    renderRoute('/plan');
    await openRow(title);
    await user.click(screen.getByRole('button', { name: `Replace ${title}` }));
    return user;
  };

  it('swaps a gateway for another', async () => {
    const user = await open([held('gw-a', 20000), held('sw', 10000)], 'Gateway A');
    const finder = within(await screen.findByLabelText(/^What could replace /));
    expect(finder.queryByRole('link', { name: 'Gateway A' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^NVRs to replace /)).not.toBeInTheDocument();
    await user.click(finder.getAllByRole('button', { name: 'Replace Gateway A with Gateway B' })[0]!);
    await waitFor(() => expect(refs()).toEqual(['us/gw-b', 'us/sw']));
  });

  it('keeps the gateway line when self-hosting does not cover everything it does', async () => {
    const user = await open([held('gw-a', 20000), held('sw', 10000)], 'Gateway A');
    const finder = within(await screen.findByLabelText(/^What could replace /));
    await user.click(finder.getByRole('button', { name: 'Self-host UniFi Network' }));
    // The gateway role is still to be filled, so the line and the finder stay.
    expect(refs()).toEqual(['us/gw-a', 'us/sw']);
    expect(screen.getByLabelText(/^What could replace /)).toBeInTheDocument();
  });

  it('removes a controller that is self-hosted instead', async () => {
    const user = await open([held('router', 9000), held('key', 18000), held('sw', 10000)], 'Controller Key');
    const finder = within(await screen.findByLabelText(/^What could replace /));
    await user.click(finder.getByRole('button', { name: 'Self-host UniFi Network' }));
    await waitFor(() => expect(refs()).toEqual(['us/router', 'us/sw']));
  });

  it('swaps an NVR for another', async () => {
    const user = await open([held('cam', 15000), held('nvr-a', 30000)], 'Recorder A');
    const finder = within(await screen.findByLabelText(/^NVRs to replace /));
    expect(finder.queryByRole('link', { name: 'Recorder A' })).not.toBeInTheDocument();
    await user.click(finder.getAllByRole('button', { name: 'Replace Recorder A with Recorder B' })[0]!);
    await waitFor(() => expect(refs()).toEqual(['us/cam', 'us/nvr-b']));
  });

  it('opens both finders for a console doing both jobs', async () => {
    await open([held('console', 50000), held('cam', 15000), held('sw', 10000)], 'Big Console');
    expect(await screen.findByLabelText(/^What could replace /)).toBeInTheDocument();
    expect(screen.getByLabelText(/^NVRs to replace /)).toBeInTheDocument();
  });

  it('swaps a PoE injector for another', async () => {
    const user = await open([held('sw', 10000), held('ap', 15000), held('inj-a', 1500)], 'Injector A');
    const finder = within(await screen.findByLabelText(/^PoE injectors to replace /));
    expect(finder.queryByRole('link', { name: 'Injector A' })).not.toBeInTheDocument();
    await user.click(finder.getAllByRole('button', { name: 'Replace Injector A with Injector B' })[0]!);
    await waitFor(() => expect(refs()).toEqual(['us/sw', 'us/ap', 'us/inj-b']));
  });
});

describe('Devices and drops', () => {
  const setup = () => {
    const sw = product({
      id: 's',
      slug: 'sw',
      title: 'Small Switch',
      type: 'Switches',
      variants: [variant({ id: 's', num: 1, sku: 'SW-5', price_cents: 5000 })],
    });
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: [sw] }) },
      'GET /v1/derived': {
        body: [
          derived({
            slug: 'sw',
            known,
            ports: [port({ count: 5, max_speed_mbps: 1000 })],
            power: [{ kind: 'ac', poe_class: '', detail: 'AC' }],
          }),
        ],
      },
    });
    setPlan([line({ ref: 'us/sw', sku: 'SW-5', qty: 1, addedCents: 5000 })]);
    return sw;
  };

  it('adds one from a preset, counts its ports in the checks, and can change and remove it', async () => {
    setup();
    const user = userEvent.setup();
    renderRoute('/plan');
    const dialog = await openAdd('Devices & drops');
    await user.click(within(dialog).getByRole('button', { name: 'Wall drop' }));
    const count = within(dialog).getByLabelText('How many');
    await user.clear(count);
    await user.type(count, '8');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));

    const plan = screen.getByLabelText('Plan');
    expect(plan).toHaveTextContent('Wall drops');
    expect(plan).toHaveTextContent('RJ45 1 GbE; your own, not a store product');
    // Five ports, one of them the switch's uplink, can't take eight drops.
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent(
        /4 of 9 ports needed can't be had \(Wall drops\)/,
      ),
    );
    expect(stored('devices')).toEqual([
      expect.objectContaining({ name: 'Wall drops', media: 'rj45', speedMbps: 1000, count: 8 }),
    ]);

    await openRow('Wall drops');
    await user.click(screen.getByRole('button', { name: 'Change Wall drops' }));
    const edit = screen.getByRole('dialog', { name: 'Change device' });
    await user.clear(within(edit).getByLabelText('How many'));
    await user.type(within(edit).getByLabelText('How many'), '2');
    await user.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent(
        '2 devices (Wall drops) and 1 switch uplink need a port',
      ),
    );

    await user.click(screen.getByRole('button', { name: 'Remove Wall drops from the plan' }));
    await waitFor(() => expect(screen.getByLabelText('Plan')).not.toHaveTextContent('Wall drops'));
    expect(stored('devices')).toBeUndefined();
  });

  it('asks for the draw only of a PoE device, and no more than its class allows', async () => {
    setup();
    const user = userEvent.setup();
    renderRoute('/plan');
    const dialog = await openAdd('Devices & drops');
    expect(within(dialog).queryByLabelText(/Draw, watts/)).not.toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('Powered by PoE'), 'PoE');
    await user.type(within(dialog).getByLabelText(/Draw, watts/), '20');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('A PoE device draws at most 12.95 W.');
    expect(within(dialog).getByRole('button', { name: 'Add' })).toBeDisabled();
    // A cage takes no PoE.
    await user.selectOptions(within(dialog).getByLabelText('Port'), 'sfp+');
    expect(within(dialog).queryByLabelText('Powered by PoE')).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Speed')).toBeDisabled();
  });

  it('travels in a share link, shown but not editable there', async () => {
    const sw = setup();
    const slug = encodePlan([line({ ref: 'us/sw', sku: 'SW-5', qty: 1, addedCents: null })], [sw], {}, {}, '', [
      { kind: 'device', id: 'x', name: 'NAS', media: 'rj45', speedMbps: 10000, poe: '', count: 1 },
    ]);
    renderRoute(`/plan/${slug}`);
    expect(await screen.findByLabelText('Plan')).toHaveTextContent('NAS');
    expect(screen.getByLabelText('Does it add up?')).toHaveTextContent('NAS (runs at 1 GbE)');
    expect(screen.queryByRole('button', { name: /Remove NAS/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to the plan' })).not.toBeInTheDocument();
  });
});

describe('Third-party gear', () => {
  it('adds a switch with PoE ports, counts it in the checks, and changes it', async () => {
    const ap = product({
      id: 'a',
      slug: 'ap',
      title: 'Access Point',
      type: 'WiFi',
      variants: [variant({ id: 'a', num: 1, sku: 'AP-1', price_cents: 15000 })],
    });
    stubFetch({
      'GET /v1/products': { body: productsResponse({ products: [ap] }) },
      'GET /v1/derived': {
        body: [
          derived({
            slug: 'ap',
            known,
            ports: [port({ count: 1, poe_class: 'PoE+', poe_direction: 'in' })],
            metrics: [metric('power_draw_max_w', 20)],
          }),
        ],
      },
    });
    setPlan([line({ ref: 'us/ap', sku: 'AP-1', qty: 3, addedCents: 15000 })]);
    const user = userEvent.setup();
    renderRoute('/plan');
    const dialog = await openAdd('Third-party gear');
    await user.type(within(dialog).getByLabelText(/^Name/), 'MikroTik');
    const first = within(dialog).getByRole('group', { name: 'Ports 1' });
    await user.selectOptions(within(first).getByLabelText('PoE out'), 'PoE+');
    await user.type(within(dialog).getByLabelText('PoE budget, watts'), '50');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));

    expect(screen.getByLabelText('Plan')).toHaveTextContent(
      'Third-party switch: 8 × RJ45 1 GbE PoE+, 2 × SFP+ 10 GbE; 50 W PoE budget; 1U rack-mount',
    );
    // Three 20 W access points on a 50 W budget.
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent(
        'Devices can draw up to 60 W, over the 50 W the plan supplies.',
      ),
    );
    expect(stored('devices')).toEqual([expect.objectContaining({ kind: 'switch', name: 'MikroTik', budgetW: 50 })]);

    await openRow('MikroTik');
    await user.click(screen.getByRole('button', { name: 'Change MikroTik' }));
    const edit = screen.getByRole('dialog', { name: 'Change switch' });
    expect(within(edit).queryByLabelText('What it is')).not.toBeInTheDocument();
    await user.clear(within(edit).getByLabelText('PoE budget, watts'));
    await user.type(within(edit).getByLabelText('PoE budget, watts'), '90');
    await user.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Does it add up?')).toHaveTextContent(
        'Devices draw up to 60 W of the 90 W supplied.',
      ),
    );
  });

  it('adds a switch powered by PoE, with its own draw and no more to pass on than its class allows', async () => {
    catalog();
    setPlan([line({})]);
    const user = userEvent.setup();
    renderRoute('/plan');
    const dialog = await openAdd('Third-party gear');
    const add = within(dialog).getByRole('button', { name: 'Add' });
    expect(within(dialog).queryByLabelText('Own draw, watts')).not.toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('Powered by'), 'PoE+');
    await user.type(within(dialog).getByLabelText('Own draw, watts'), '30');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('A PoE+ switch draws at most 25.5 W.');
    expect(add).toBeDisabled();
    await user.clear(within(dialog).getByLabelText('Own draw, watts'));
    await user.type(within(dialog).getByLabelText('Own draw, watts'), '5.5');
    await user.selectOptions(
      within(within(dialog).getByRole('group', { name: 'Ports 1' })).getByLabelText('PoE out'),
      'PoE',
    );
    await user.type(within(dialog).getByLabelText('PoE budget, watts'), '21');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('On PoE+ it can pass on at most 20 W.');
    await user.clear(within(dialog).getByLabelText('PoE budget, watts'));
    await user.type(within(dialog).getByLabelText('PoE budget, watts'), '20');
    await user.click(add);
    expect(screen.getByLabelText('Plan')).toHaveTextContent('20 W PoE budget; powered by PoE+ (5.5 W); 1U rack-mount');
    expect(stored('devices')).toEqual([
      expect.objectContaining({ kind: 'switch', poeIn: 'PoE+', drawW: 5.5, budgetW: 20 }),
    ]);
  });

  it('asks only a switch what powers it', async () => {
    catalog();
    setPlan([line({})]);
    const user = userEvent.setup();
    renderRoute('/plan');
    const dialog = await openAdd('Third-party gear');
    expect(within(dialog).getByLabelText('Powered by')).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('What it is'), 'gateway');
    expect(within(dialog).queryByLabelText('Powered by')).not.toBeInTheDocument();
  });

  it('adds a rack, which asks for its height, width, posts and depth instead of ports', async () => {
    catalog();
    setPlan([line({})]);
    const user = userEvent.setup();
    renderRoute('/plan');
    const dialog = await openAdd('Third-party gear');
    await user.selectOptions(within(dialog).getByLabelText('What it is'), 'rack');
    expect(within(dialog).queryByRole('group', { name: 'Ports 1' })).not.toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('Height, U'));
    await user.type(within(dialog).getByLabelText('Height, U'), '9');
    await user.selectOptions(within(dialog).getByLabelText('Rack width'), '10-inch');
    await user.type(within(dialog).getByLabelText('Mounting depth, mm'), '450');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(screen.getByLabelText('Plan')).toHaveTextContent('Third-party rack: 9U, 10-inch, 4-post, up to 450 mm deep');
    expect(stored('devices')).toEqual([
      expect.objectContaining({ kind: 'rack', units: 9, widthIn: 10, posts: 4, depthMm: 450 }),
    ]);
  });

  it('adds an access point, whose coverage counts toward an area, and changes it', async () => {
    catalog();
    setPlan([line({})]);
    const user = userEvent.setup();
    renderRoute('/plan');
    const dialog = await openAdd('Third-party gear');
    await user.selectOptions(within(dialog).getByLabelText('What it is'), 'Access point');
    expect(within(dialog).queryByRole('group', { name: 'Ports 1' })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Mounting')).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/^Name/), 'Omada');
    await user.type(within(dialog).getByLabelText('Draw, watts'), '30');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('A PoE+ access point draws at most 25.5 W.');
    expect(within(dialog).getByRole('button', { name: 'Add' })).toBeDisabled();
    await user.clear(within(dialog).getByLabelText('Draw, watts'));
    await user.type(within(dialog).getByLabelText('Draw, watts'), '12.5');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(screen.getByLabelText('Plan')).toHaveTextContent(
      'Third-party access point: RJ45 1 GbE, PoE+ (12.5 W); indoor; coverage not given',
    );

    await openAdd('Access points');
    const finder = await screen.findByLabelText('Access points to add');
    await user.type(within(finder).getByRole('spinbutton', { name: 'Area to cover, in ft²' }), '3000');
    expect(finder).toHaveTextContent('Not counted from the plan, as what one covers isn’t known: Omada.');

    await openRow('Omada');
    await user.click(screen.getByRole('button', { name: 'Change Omada' }));
    const edit = screen.getByRole('dialog', { name: 'Change access point' });
    expect(within(edit).getByLabelText('Draw, watts')).toHaveValue(12.5);
    await user.type(within(edit).getByLabelText('One covers, ft²'), '2000');
    await user.click(within(edit).getByRole('button', { name: 'Save' }));
    expect(stored('devices')).toEqual([
      expect.objectContaining({ kind: 'ap', watts: 12.5, coverage: { size: 2000, metric: 'coverage_sqft' } }),
    ]);
    await waitFor(() =>
      expect(finder).toHaveTextContent('Counted from the plan: Omada. That leaves about 1,500 ft² to cover.'),
    );
  });
});

describe('a shadow mode pair', () => {
  const pairCatalog = () => {
    products = [
      product({
        id: '1',
        slug: 'udm',
        title: 'Dream Machine',
        type: 'Gateways',
        variants: [variant({ id: 'a', num: 1, sku: 'UDM', price_cents: 50000 })],
      }),
      product({
        id: '2',
        slug: 'usw-wan',
        title: 'WAN Switch',
        type: 'Switches',
        category: 'switching-wan',
        variants: [variant({ id: 'b', num: 2, sku: 'USW-WAN', price_cents: 20000 })],
      }),
      product({
        id: '3',
        slug: 'uacc-hdd-s-4tb',
        title: '4 TB drive',
        variants: [variant({ id: 'c', num: 3, sku: 'UACC-HDD-S-4TB', price_cents: 16500 })],
      }),
      product({
        id: '4',
        slug: 'udm-max',
        title: 'Dream Machine Max',
        type: 'Gateways',
        variants: [variant({ id: 'd', num: 4, sku: 'UDM-MAX', price_cents: 70000 })],
      }),
      product({
        id: '5',
        slug: 'small',
        title: 'Small Gateway',
        type: 'Gateways',
        variants: [variant({ id: 'e', num: 5, sku: 'SMALL', price_cents: 10000 })],
      }),
      product({
        id: '6',
        slug: 'desk',
        title: 'Desk Switch',
        type: 'Switches',
        variants: [variant({ id: 'f', num: 6, sku: 'DESK', price_cents: 3000 })],
      }),
    ];
    const sfp = port({ count: 2, media: 'sfp+', max_speed_mbps: 10000 });
    const ds = [
      derived({
        slug: 'udm',
        known,
        ports: [port({ count: 8 }), sfp],
        metrics: [metric('shadow_mode', 1), metric('nvr_cameras_4k', 8), metric('nvr_drive_bays', 2)],
      }),
      derived({
        slug: 'udm-max',
        known,
        ports: [port({ count: 8 }), sfp],
        metrics: [metric('shadow_mode', 1), metric('app_network', 1)],
      }),
      derived({ slug: 'small', known, ports: [port({ count: 4 })], metrics: [metric('app_network', 1)] }),
      derived({ slug: 'desk', known, ports: [port({ count: 5 })] }),
      derived({ slug: 'usw-wan', known, ports: [port({ count: 1 }), { ...sfp, count: 3 }] }),
    ];
    stubFetch({ 'GET /v1/products': { body: productsResponse({ products }) }, 'GET /v1/derived': { body: ds } });
  };
  const udm = (qty: number) => line({ ref: 'us/udm', sku: 'UDM', qty, addedCents: 50000 });
  // Something for the gateway to be there for, which a replacement is matched against.
  const desk = line({ ref: 'us/desk', sku: 'DESK', addedCents: 3000 });

  it('is drawn as a pair, and offers a WAN switch, which goes above it once added', async () => {
    pairCatalog();
    setPlan([udm(2)]);
    const user = userEvent.setup();
    renderRoute('/plan');
    const pair = await screen.findByRole('group', { name: 'Shadow mode pair' });
    expect(pair).toHaveTextContent(/Primary.*Shadow/);
    const checks = screen.getByLabelText('Does it add up?');
    expect(checks).toHaveTextContent('A WAN switch is recommended');

    await user.click(screen.getByRole('button', { name: 'Find a WAN switch' }));
    const finder = screen.getByRole('region', { name: 'WAN switches' });
    expect(finder).toHaveTextContent('Connects to the gateways at up to 10 GbE, over SFP+.');
    await user.click(within(finder).getByRole('button', { name: 'Add WAN Switch to the plan' }));

    expect(checks).toHaveTextContent('WAN Switch splits your internet connection between the two gateways.');
    expect(screen.queryByRole('button', { name: 'Find a WAN switch' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'WAN switches' })).not.toBeInTheDocument();
    const root = within(screen.getByRole('list', { name: 'Device topology' })).getAllByRole('listitem')[0]!;
    expect(root).toHaveTextContent(/^WAN Switch/);
    expect(within(root).getByRole('group', { name: 'Shadow mode pair' })).toBeInTheDocument();
  });

  const pairsBox = () => screen.getByRole('checkbox', { name: 'Shadow Mode HA Pairs only' });

  it('is replaced by another, with the box for that checked until it is changed', async () => {
    pairCatalog();
    setPlan([udm(2), desk]);
    const user = userEvent.setup();
    renderRoute('/plan');
    await openRow('Dream Machine');
    await user.click(await screen.findByRole('button', { name: 'Replace Dream Machine' }));
    expect(pairsBox()).toBeChecked();
    expect(
      screen.getByRole('button', { name: 'Replace Dream Machine with 2 × Dream Machine Max' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /with Small Gateway/ })).not.toBeInTheDocument();

    await user.click(pairsBox());
    expect(pairsBox()).not.toBeChecked();
    expect(screen.getAllByRole('button', { name: 'Replace Dream Machine with Small Gateway' })).not.toHaveLength(0);
    await user.click(pairsBox());
    await user.click(screen.getByRole('button', { name: 'Replace Dream Machine with 2 × Dream Machine Max' }));
    expect(stored('lines')).toEqual(['us/udm-max:UDM-MAX:2:70000', 'us/desk:DESK:1:3000']);
  });

  it('is what a gateway beside a WAN switch is replaced by, but not one without', async () => {
    pairCatalog();
    setPlan([udm(1), line({ ref: 'us/usw-wan', sku: 'USW-WAN', addedCents: 20000 })]);
    const user = userEvent.setup();
    const { unmount } = renderRoute('/plan');
    expect(await screen.findByLabelText('Does it add up?')).toHaveTextContent('A second Dream Machine would make one.');
    await openRow('Dream Machine');
    await user.click(screen.getByRole('button', { name: 'Replace Dream Machine' }));
    expect(pairsBox()).toBeChecked();
    // Clearing the filters clears this one too.
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(pairsBox()).not.toBeChecked();
    unmount();

    setPlan([udm(1), desk]);
    renderRoute('/plan');
    await openRow('Dream Machine');
    await user.click(await screen.findByRole('button', { name: 'Replace Dream Machine' }));
    expect(pairsBox()).not.toBeChecked();
  });

  it('takes drives for the primary only', async () => {
    pairCatalog();
    setPlan([udm(2)]);
    const user = userEvent.setup();
    renderRoute('/plan');
    await openRow('Dream Machine');
    await user.selectOptions(await screen.findByLabelText('Drives for Dream Machine'), 'uacc-hdd-s-4tb');
    expect(stored('lines')).toEqual(['us/udm:UDM:2:50000', 'us/uacc-hdd-s-4tb:UACC-HDD-S-4TB:2:16500']);
    expect(screen.getByLabelText('Number of drives for Dream Machine')).toHaveValue('2');
  });
});
