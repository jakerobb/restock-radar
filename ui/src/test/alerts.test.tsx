import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AlertSubscription, AlertTarget, NewProductAlerts, PlanWatch } from '../api/alerts';
import type * as Snapshot from '../api/snapshot';
import type * as PlanStore from '../lib/planStore';
import type * as Subscriber from '../lib/subscriber';
import { VAPID_PUBLIC_KEY } from '../lib/push';
import { historyResponse, product, productsResponse, variant, derived } from './fixtures';
import type * as Render from './render';

// Subscribing and managing alerts, as the public build does it: the snapshot for the data, the subscriber service at
// /api/ (a fake one here, in memory), and the browser's notifications, push manager and Turnstile (stand-ins).
let renderRoute: typeof Render.renderRoute;
let resetSnapshot: typeof Snapshot.resetSnapshot;
let subscriber: typeof Subscriber;
let planStore: typeof PlanStore;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('../api/site', async (original: () => Promise<object>) => ({ ...(await original()), PUBLIC: true }));
  ({ renderRoute } = await import('./render'));
  ({ resetSnapshot } = await import('../api/snapshot'));
  subscriber = await import('../lib/subscriber');
  planStore = await import('../lib/planStore');
});

afterAll(() => {
  vi.doUnmock('../api/site');
  vi.resetModules();
});

const ID = 'abcdefghijklmnopqrstuvwxyz234567';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/this-device';

const widget = product({
  id: 'p1',
  slug: 'widget',
  title: 'Widget',
  variants: [variant({ sku: 'W-BLK', title: 'Black' }), variant({ id: 'v2', num: 2, sku: 'W-WHT', title: 'White' })],
});

function snapshotFiles(): Record<string, unknown> {
  const files: Record<string, unknown> = {
    'v1/products.json': productsResponse({ products: [widget] }),
    'v1/derived.json': [],
    'v1/specs/gaps.json': { products: [], not_expected: [] },
    'v1/products/us/widget/specs.json': {
      region: 'us',
      id: 'p1',
      slug: 'widget',
      title: 'Widget',
      category: '',
      specs: [],
      overrides: [],
      derived: derived(),
    },
    ...Object.fromEntries([7, 30, 90, 365].map((d) => [`v1/history-${d}.json`, historyResponse()])),
  };
  return {
    '/latest.json': { schema: 1, snapshot: 'A', generated_at: '2026-12-15T12:00:00Z', index: 'snap/A/index.json' },
    '/snap/A/index.json': { schema: 1, snapshot: 'A', files: { A: Object.keys(files) } },
    ...Object.fromEntries(Object.entries(files).map(([path, body]) => [`/snap/A/${path}`, body])),
  };
}

/** The subscriber service, in memory: what each ID holds. */
interface Held {
  targets: AlertTarget[];
  subscriptions: AlertSubscription[];
  plans?: PlanWatch[];
  new_products?: NewProductAlerts | null;
}
let service: Map<string, Held>;
let calls: { key: string; auth?: string; body?: unknown }[];

function api(key: string, auth: string | undefined, body: unknown): { status: number; body?: unknown } {
  const id = auth?.replace('Bearer ', '') ?? '';
  const held = service.get(id);
  if (key === 'POST /api/v1/subscriber') {
    if (held) {
      return { status: 200, body: { created: false } };
    }
    if ((body as { turnstile?: string }).turnstile !== 'token-1') {
      return { status: 403, body: { error: 'turnstile_failed', message: 'no' } };
    }
    service.set(id, { targets: [], subscriptions: [] });
    return { status: 201, body: { created: true } };
  }
  if (!held) {
    return { status: 401, body: { error: 'unknown_id', message: 'unknown' } };
  }
  if (key === 'GET /api/v1/subscriber') {
    return {
      status: 200,
      body: {
        created_at: '2026-12-16T00:00:00Z',
        limits: { targets: 10, subscriptions: 100, plans: 20 },
        ...held,
        plans: held.plans ?? [],
        new_products: held.new_products ?? null,
      },
    };
  }
  if (key === 'POST /api/v1/plans') {
    const b = body as PlanWatch;
    const was = held.plans?.find((p) => p.key === b.key);
    const p = { ...b, id: was?.id ?? `w${(held.plans?.length ?? 0) + 1}`, created_at: 'x', updated_at: 'x' };
    held.plans = [...(held.plans ?? []).filter((x) => x.key !== b.key), p];
    return { status: was ? 200 : 201, body: p };
  }
  if (key.startsWith('PATCH /api/v1/plans/')) {
    const p = held.plans!.find((x) => x.id === key.split('/').pop())!;
    Object.assign(p, body);
    return { status: 200, body: p };
  }
  if (key.startsWith('DELETE /api/v1/plans/')) {
    held.plans = held.plans!.filter((p) => p.id !== key.split('/').pop());
    return { status: 204 };
  }
  if (key === 'PUT /api/v1/new-products') {
    const was = held.new_products;
    held.new_products = {
      id: was?.id ?? 'n1',
      region: (body as { region: string | null }).region,
      created_at: 'x',
      updated_at: 'x',
    };
    return { status: was ? 200 : 201, body: held.new_products };
  }
  if (key === 'DELETE /api/v1/new-products') {
    if (!held.new_products) {
      return { status: 404, body: { error: 'not_found', message: 'off' } };
    }
    held.new_products = null;
    return { status: 204 };
  }
  if (key === 'DELETE /api/v1/subscriber') {
    service.delete(id);
    return { status: 204 };
  }
  if (key === 'POST /api/v1/targets') {
    const t = {
      id: `t${held.targets.length + 1}`,
      kind: 'webpush',
      endpoint: (body as { endpoint: string }).endpoint,
      created_at: '2026-12-16T00:00:00Z',
    };
    held.targets = [...held.targets.filter((x) => x.endpoint !== t.endpoint), t];
    return { status: 201, body: t };
  }
  if (key.startsWith('DELETE /api/v1/targets/')) {
    held.targets = held.targets.filter((t) => t.id !== key.split('/').pop());
    return { status: 204 };
  }
  if (key === 'POST /api/v1/subscriptions') {
    const b = body as AlertSubscription;
    const s = { ...b, id: `s${held.subscriptions.length + 1}`, created_at: 'x', updated_at: 'x' };
    held.subscriptions = [
      ...held.subscriptions.filter((x) => !(x.product === b.product && x.sku === b.sku && x.region === b.region)),
      s,
    ];
    return { status: 201, body: s };
  }
  if (key.startsWith('PATCH /api/v1/subscriptions/')) {
    const s = held.subscriptions.find((x) => x.id === key.split('/').pop())!;
    Object.assign(s, body);
    return { status: 200, body: s };
  }
  if (key.startsWith('DELETE /api/v1/subscriptions/')) {
    held.subscriptions = held.subscriptions.filter((s) => s.id !== key.split('/').pop());
    return { status: 204 };
  }
  throw new Error(`unexpected ${key}`);
}

/** The browser's side: notification permission, and the service worker registration's push manager. */
let permission: NotificationPermission;
let pushSub: PushSubscription | null;

function keyBuffer(): ArrayBuffer {
  const raw = atob(VAPID_PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/') + '=');
  return Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer;
}

function fakeSubscription(): PushSubscription {
  const sub = {
    endpoint: ENDPOINT,
    options: { applicationServerKey: keyBuffer(), userVisibleOnly: true },
    toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: 'pk', auth: 'au' } }),
    unsubscribe: async () => {
      pushSub = null;
      return true;
    },
  };
  return sub as unknown as PushSubscription;
}

beforeEach(() => {
  service = new Map();
  calls = [];
  permission = 'default';
  pushSub = null;
  const bucket = snapshotFiles();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const key = `${init?.method ?? 'GET'} ${url}`;
      if (url.startsWith('/api/')) {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        const body = init?.body ? JSON.parse(init.body as string) : undefined;
        calls.push({ key, auth, body });
        const r = api(key, auth, body);
        return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
      }
      const body = bucket[url];
      return body === undefined ? new Response('not found', { status: 404 }) : new Response(JSON.stringify(body));
    }),
  );
  vi.stubGlobal('Notification', {
    get permission() {
      return permission;
    },
    requestPermission: vi.fn(async () => (permission = 'granted')),
  });
  vi.stubGlobal('PushManager', function PushManager() {});
  const registration = {
    pushManager: {
      getSubscription: async () => pushSub,
      subscribe: vi.fn(async () => (pushSub = fakeSubscription())),
    },
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn(async () => registration), getRegistration: vi.fn(async () => registration) },
  });
  vi.stubGlobal('turnstile', {
    render: (_el: HTMLElement, opts: { callback: (t: string) => void; action: string }) => {
      expect(opts.action).toBe('register');
      setTimeout(() => opts.callback('token-1'), 0);
      return 'w1';
    },
    remove: vi.fn(),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  // @ts-expect-error removing the stand-in
  delete navigator.serviceWorker;
  resetSnapshot();
  // This file's copy of the module, loaded again for the public build, isn't the one the test setup resets.
  subscriber.resetSubscriberId();
  planStore.resetPlanStore();
});

/** The changes sent to the service, in order (the reads the pages make as they go left out). */
const changes = () => calls.filter((c) => c.key !== 'GET /api/v1/subscriber');
const apiCalls = () => changes().map((c) => c.key);

describe('alerts on the public site', () => {
  it('subscribe a new visitor: an ID registered with Turnstile, this device, then the subscription', async () => {
    const user = userEvent.setup();
    renderRoute('/p/us/widget');
    await user.click(await screen.findByRole('button', { name: /Get alerts/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Alerts for Widget' });
    expect(within(dialog).getByRole('link', { name: 'What alerts store' })).toHaveAttribute('href', '/about/privacy');
    const turnOn = within(dialog).getByRole('button', { name: 'Turn on alerts' });
    await waitFor(() => expect(turnOn).toBeEnabled());
    await user.click(turnOn);

    expect(await within(dialog).findByText(/Alerts are on/)).toBeInTheDocument();
    expect(apiCalls()).toEqual(['POST /api/v1/subscriber', 'POST /api/v1/targets', 'POST /api/v1/subscriptions']);
    const id = subscriber.readSubscriberId()!;
    expect(id).toMatch(/^[a-z2-7]{32}$/);
    expect(calls.every((c) => c.auth === `Bearer ${id}`)).toBe(true);
    const [register, target, subscription] = changes();
    expect(register!.body).toEqual({ turnstile: 'token-1' });
    expect(target!.body).toEqual({ endpoint: ENDPOINT, keys: { p256dh: 'pk', auth: 'au' } });
    expect(subscription!.body).toEqual({
      product: 'p1',
      sku: null,
      region: 'us',
      events: {
        restock: true,
        price_drop: true,
        sold_out: false,
        other_status: false,
        price_increase: false,
        date_change: false,
      },
      price_drop_min: null,
      paused: false,
    });
    // The first time, it offers the link that keeps the alerts.
    await user.click(within(dialog).getByRole('button', { name: 'Show my recovery link' }));
    expect(within(dialog).getByRole('textbox', { name: 'Recovery link' })).toHaveValue(
      `${window.location.origin}/alerts#id=${id}`,
    );
    expect(within(dialog).getByRole('img', { name: 'Recovery link as a QR code' })).toBeInTheDocument();
  });

  it('subscribes to one variant in any store, with a minimum drop, with no new ID or check the second time', async () => {
    service.set(ID, { targets: [], subscriptions: [] });
    subscriber.storeSubscriberId(ID);
    permission = 'granted';
    const user = userEvent.setup();
    renderRoute('/p/us/widget');
    await user.click(await screen.findByRole('button', { name: /Get alerts/ }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByRole('combobox'), 'W-WHT');
    await user.click(within(dialog).getByRole('radio', { name: 'Any store' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Sold out or pre-orders full' }));
    // A price limit needs one store's currency, so it isn't offered for any store.
    expect(within(dialog).queryByRole('spinbutton', { name: /Price, in/ })).not.toBeInTheDocument();
    const pct = within(dialog).getByRole('spinbutton', { name: 'Smallest drop, in percent' });
    await user.clear(pct);
    await user.type(pct, '15');
    await user.click(within(dialog).getByRole('button', { name: 'Turn on alerts' }));
    expect(await within(dialog).findByText('Saved.')).toBeInTheDocument();
    expect(apiCalls()).toEqual(['POST /api/v1/targets', 'POST /api/v1/subscriptions']);
    expect(changes().at(-1)!.body).toMatchObject({
      sku: 'W-WHT',
      region: null,
      events: { sold_out: true },
      price_drop_min: { percent: 15 },
    });
    expect(screen.queryByRole('button', { name: 'Show my recovery link' })).not.toBeInTheDocument();
  });

  it("says so, and sends nothing, when notifications aren't allowed", async () => {
    service.set(ID, { targets: [], subscriptions: [] });
    subscriber.storeSubscriberId(ID);
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: async () => 'denied' });
    const user = userEvent.setup();
    renderRoute('/p/us/widget');
    await user.click(await screen.findByRole('button', { name: /Get alerts/ }));
    await user.click(await screen.findByRole('button', { name: 'Turn on alerts' }));
    expect(await screen.findByText(/Notifications are blocked/)).toBeInTheDocument();
    expect(apiCalls()).toEqual([]);
  });

  it('tells iPhone visitors in Safari to add the site to the home screen first', async () => {
    const ua = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari');
    const user = userEvent.setup();
    renderRoute('/p/us/widget');
    await user.click(await screen.findByRole('button', { name: /Get alerts/ }));
    expect(await screen.findByText(/Add to Home Screen/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on alerts' })).not.toBeInTheDocument();
    ua.mockRestore();
  });

  it('lists, pauses and removes alerts on the Alerts page', async () => {
    service.set(ID, {
      targets: [{ id: 't1', kind: 'webpush', endpoint: ENDPOINT, created_at: '2026-12-16T00:00:00Z' }],
      subscriptions: [
        {
          id: 's1',
          product: 'p1',
          sku: 'W-BLK',
          region: 'us',
          events: {
            restock: true,
            price_drop: true,
            sold_out: false,
            other_status: false,
            price_increase: false,
            date_change: false,
          },
          price_drop_min: { percent: 10 },
          paused: false,
          created_at: 'x',
          updated_at: 'x',
        },
      ],
    });
    subscriber.storeSubscriberId(ID);
    permission = 'granted';
    pushSub = fakeSubscription();
    const user = userEvent.setup();
    renderRoute('/alerts');
    const list = await screen.findByRole('region', { name: 'Your alerts' });
    expect(await within(list).findByRole('link', { name: 'Widget' })).toHaveAttribute('href', '/p/us/widget');
    expect(within(list).getByText(/Black · United States store/)).toBeInTheDocument();
    expect(
      within(list).getByText('Back in stock or open for pre-order · Price drops of at least 10%'),
    ).toBeInTheDocument();
    expect(await screen.findByText('Your alerts come to this device.')).toBeInTheDocument();

    await user.click(within(list).getByRole('button', { name: 'Pause' }));
    expect(await within(list).findByText('Paused')).toBeInTheDocument();
    expect(calls.find((c) => c.key === 'PATCH /api/v1/subscriptions/s1')?.body).toEqual({ paused: true });

    await user.click(within(list).getByRole('button', { name: 'Remove' }));
    expect(await within(list).findByText(/None\. Open a product/)).toBeInTheDocument();
  });

  it('stops alerts on this device, taking it off the ID and out of the browser', async () => {
    service.set(ID, {
      targets: [{ id: 't1', kind: 'webpush', endpoint: ENDPOINT, created_at: '2026-12-16T00:00:00Z' }],
      subscriptions: [],
    });
    subscriber.storeSubscriberId(ID);
    permission = 'granted';
    pushSub = fakeSubscription();
    const user = userEvent.setup();
    renderRoute('/alerts');
    await user.click(await screen.findByRole('button', { name: 'Stop alerts here' }));
    expect(await screen.findByText("Your alerts don't come to this device.")).toBeInTheDocument();
    expect(apiCalls()).toContain('DELETE /api/v1/targets/t1');
    expect(pushSub).toBeNull();
  });

  it('adopts the alerts of a recovery link, and takes the ID out of the address', async () => {
    service.set(OTHER, { targets: [], subscriptions: [] });
    const user = userEvent.setup();
    const { router } = renderRoute(`/alerts#id=${OTHER}`);
    await user.click(await screen.findByRole('button', { name: 'Use them here' }));
    await waitFor(() => expect(subscriber.readSubscriberId()).toBe(OTHER));
    expect(router.state.location.hash).toBe('');
    expect(await screen.findByText("Your alerts don't come to this device.")).toBeInTheDocument();
  });

  it("says when a recovery link's alerts are gone", async () => {
    const user = userEvent.setup();
    renderRoute(`/alerts#id=${OTHER}`);
    await user.click(await screen.findByRole('button', { name: 'Use them here' }));
    expect(await screen.findByText("The alerts in this link don't exist any more.")).toBeInTheDocument();
    expect(subscriber.readSubscriberId()).toBeNull();
  });

  it('forgets an ID the service no longer knows', async () => {
    subscriber.storeSubscriberId(ID);
    renderRoute('/alerts');
    expect(await screen.findByText('You have no alerts yet')).toBeInTheDocument();
    expect(subscriber.readSubscriberId()).toBeNull();
  });

  it('deletes everything, after asking', async () => {
    service.set(ID, { targets: [], subscriptions: [] });
    subscriber.storeSubscriberId(ID);
    const user = userEvent.setup();
    renderRoute('/alerts');
    await user.click(await screen.findByRole('button', { name: 'Delete everything' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete all your alerts?' });
    await user.click(within(confirm).getByRole('button', { name: 'Delete everything' }));
    expect(await screen.findByText('You have no alerts yet')).toBeInTheDocument();
    expect(service.has(ID)).toBe(false);
    expect(subscriber.readSubscriberId()).toBeNull();
  });

  it('says what alerts store, on a page linked from the Alerts page', async () => {
    const user = userEvent.setup();
    renderRoute('/alerts');
    await user.click(await screen.findByRole('link', { name: 'What alerts store' }));
    expect(await screen.findByRole('heading', { name: 'Deleting it all' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getAllByRole('link', { name: 'Alerts page' })[0]).toHaveAttribute('href', '/alerts');
  });

  describe('new-product alerts', () => {
    it('turns them on for a new visitor from the switch on the Alerts page, asking which store', async () => {
      const user = userEvent.setup();
      renderRoute('/alerts');
      const card = await screen.findByRole('region', { name: 'New products' });
      const toggle = within(card).getByRole('switch', { name: 'Alerts for new products' });
      expect(toggle).not.toBeChecked();
      await user.click(toggle);

      const dialog = await screen.findByRole('dialog', { name: 'Alerts for new products' });
      expect(within(dialog).getByRole('radio', { name: 'The United States store' })).toBeChecked();
      const turnOn = within(dialog).getByRole('button', { name: 'Turn on alerts' });
      await waitFor(() => expect(turnOn).toBeEnabled());
      await user.click(turnOn);

      expect(await within(dialog).findByText(/New-product alerts are on/)).toBeInTheDocument();
      expect(apiCalls()).toEqual(['POST /api/v1/subscriber', 'POST /api/v1/targets', 'PUT /api/v1/new-products']);
      expect(changes().at(-1)!.body).toEqual({ region: 'us' });
      // The dialog stays open while the page takes up the new ID, to offer the link that keeps the alerts.
      await user.click(within(dialog).getByRole('button', { name: 'Show my recovery link' }));
      await user.click(within(dialog).getByRole('button', { name: 'Done' }));

      const after = await screen.findByRole('region', { name: 'New products' });
      await waitFor(() => expect(within(after).getByRole('switch')).toBeChecked());
      expect(within(after).getByText('On, for the United States store.')).toBeInTheDocument();
    });

    it('changes their store, and turns them off with the switch', async () => {
      service.set(ID, {
        targets: [{ id: 't1', kind: 'webpush', endpoint: ENDPOINT, created_at: '2026-12-16T00:00:00Z' }],
        subscriptions: [],
        new_products: { id: 'n1', region: null, created_at: 'x', updated_at: 'x' },
      });
      subscriber.storeSubscriberId(ID);
      permission = 'granted';
      pushSub = fakeSubscription();
      const user = userEvent.setup();
      renderRoute('/alerts');
      const card = await screen.findByRole('region', { name: 'New products' });
      expect(await within(card).findByText('On, for any store.')).toBeInTheDocument();

      await user.click(within(card).getByRole('button', { name: 'Change' }));
      const dialog = await screen.findByRole('dialog', { name: 'Alerts for new products' });
      expect(within(dialog).getByRole('radio', { name: 'Any store' })).toBeChecked();
      await user.click(within(dialog).getByRole('radio', { name: 'The United States store' }));
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      expect(await within(dialog).findByText('Saved.')).toBeInTheDocument();
      expect(changes().at(-1)).toMatchObject({ key: 'PUT /api/v1/new-products', body: { region: 'us' } });
      await user.click(within(dialog).getByRole('button', { name: 'Done' }));
      expect(await within(card).findByText('On, for the United States store.')).toBeInTheDocument();

      await user.click(within(card).getByRole('switch', { name: 'Alerts for new products' }));
      await waitFor(() => expect(within(card).getByRole('switch')).not.toBeChecked());
      expect(changes().at(-1)!.key).toBe('DELETE /api/v1/new-products');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('plan watches', () => {
    /** One plan on this device: three of the black widget, one of them owned already. */
    function storePlan(qty = 3) {
      localStorage.setItem(
        'restock-radar.plans',
        JSON.stringify({
          active: 'plan1',
          plans: [{ id: 'plan1', name: 'Office', lines: [`us/widget:W-BLK:${qty}:10900:1`] }],
        }),
      );
    }
    const watch = (over: Partial<PlanWatch> = {}): PlanWatch => ({
      id: 'w1',
      key: 'plan1',
      name: 'Office',
      lines: [{ product: 'p1', sku: 'W-BLK', region: 'us', qty: 2 }],
      events: { buyable: true, line_back: false, line_price_drop: false },
      paused: false,
      created_at: 'x',
      updated_at: 'x',
      ...over,
    });

    it('watches the plan: what is still to buy, with the default events', async () => {
      storePlan();
      const user = userEvent.setup();
      renderRoute('/plan');
      await user.click(await screen.findByRole('button', { name: /Watch this plan/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Alerts for Office' });
      expect(within(dialog).getByText(/Watches the item still to buy/)).toBeInTheDocument();
      const go = within(dialog).getByRole('button', { name: 'Watch this plan' });
      await waitFor(() => expect(go).toBeEnabled());
      await user.click(go);
      expect(await within(dialog).findByText(/This plan is watched/)).toBeInTheDocument();
      expect(apiCalls()).toEqual(['POST /api/v1/subscriber', 'POST /api/v1/targets', 'POST /api/v1/plans']);
      expect(changes().at(-1)!.body).toEqual({
        key: 'plan1',
        name: 'Office',
        lines: [{ product: 'p1', sku: 'W-BLK', region: 'us', qty: 2 }],
        events: { buyable: true, line_back: false, line_price_drop: false },
        paused: false,
      });
      await user.click(within(dialog).getByRole('button', { name: 'Done' }));
      expect(await screen.findByRole('button', { name: /Watching/ })).toBeInTheDocument();
    });

    it('follows the plan as it changes, and goes when the plan is deleted here', async () => {
      storePlan(5);
      localStorage.setItem('restock-radar.watched-plans', JSON.stringify(['plan1', 'gone']));
      service.set(ID, {
        targets: [],
        subscriptions: [],
        plans: [
          watch(),
          watch({ id: 'w2', key: 'gone', name: 'Old' }),
          watch({ id: 'w3', key: 'elsewhere', name: 'Theirs' }),
        ],
      });
      subscriber.storeSubscriberId(ID);
      permission = 'granted';
      renderRoute('/plan');
      await waitFor(() => expect(apiCalls()).toEqual(['POST /api/v1/plans', 'DELETE /api/v1/plans/w2']), {
        timeout: 4000,
      });
      expect(changes()[0]!.body).toMatchObject({
        key: 'plan1',
        lines: [{ product: 'p1', sku: 'W-BLK', region: 'us', qty: 4 }],
      });
      // A watch of a plan another device keeps is left alone.
      expect(service.get(ID)!.plans!.map((p) => p.key)).toEqual(['elsewhere', 'plan1']);
    });

    it('lists, pauses and removes plan watches on the Alerts page', async () => {
      storePlan();
      service.set(ID, {
        targets: [],
        subscriptions: [],
        plans: [watch(), watch({ id: 'w2', key: 'elsewhere', name: 'Theirs' })],
      });
      subscriber.storeSubscriberId(ID);
      permission = 'granted';
      const user = userEvent.setup();
      renderRoute('/alerts');
      const card = await screen.findByRole('region', { name: 'Plans you watch' });
      expect(within(card).getByRole('link', { name: 'Office' })).toHaveAttribute('href', '/plan?open=plan1');
      expect(within(card).getByText(/kept on another device/)).toBeInTheDocument();
      const [office] = within(card).getAllByRole('listitem');
      await user.click(within(office!).getByRole('button', { name: 'Pause' }));
      expect(await within(card).findByText('Paused')).toBeInTheDocument();
      await user.click(within(office!).getByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(within(card).queryByText('Office')).not.toBeInTheDocument());
      expect(apiCalls()).toEqual(['PATCH /api/v1/plans/w1', 'DELETE /api/v1/plans/w1']);
    });
  });
});
