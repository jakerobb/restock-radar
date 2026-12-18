import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The service worker (pwa/sw.js) is plain JavaScript published as is, so it's run here against a stand-in for its
// global scope.
const source = readFileSync(join(__dirname, '../../pwa/sw.js'), 'utf8');

/** A window of the site the worker controls: where it was sent, and whether it was brought forward. */
type FakeWindow = {
  url: string;
  focused: boolean;
  focus: () => Promise<FakeWindow>;
  navigate: (url: string) => Promise<FakeWindow>;
};

function fakeWindow(url: string, { navigates = true } = {}): FakeWindow {
  const w: FakeWindow = {
    url,
    focused: false,
    focus: async () => ((w.focused = true), w),
    navigate: async (to: string) => {
      if (!navigates) {
        throw new TypeError('not controlled');
      }
      w.url = to;
      return w;
    },
  };
  return w;
}

function load(windows: FakeWindow[] = []) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const shown: { title: string; options: NotificationOptions & { renotify?: boolean; actions?: unknown[] } }[] = [];
  const opened: string[] = [];
  const self = {
    location: new URL('https://restock-radar.dev/sw.js'),
    addEventListener: (type: string, f: (event: unknown) => void) => (handlers[type] = f),
    skipWaiting: () => Promise.resolve(),
    registration: { showNotification: async (title: string, options: never) => void shown.push({ title, options }) },
    clients: {
      claim: () => Promise.resolve(),
      matchAll: async () => windows,
      openWindow: async (url: string) => void opened.push(url),
    },
  };
  new Function('self', source)(self);
  const waits: Promise<unknown>[] = [];
  const fire = async (type: string, event: object) => {
    handlers[type]!({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  return { fire, shown, opened };
}

const data = (payload: unknown) => ({ json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload) });

describe('the service worker', () => {
  it("shows a push as the home server's payload says", async () => {
    const sw = load();
    await sw.fire('push', {
      data: data({
        v: 1,
        kind: 'restock',
        title: 'Widget is in stock',
        body: '$109',
        url: 'https://store.ui.com/us/en/products/widget',
        tag: 'rABC',
        region: 'us',
        product: 'p1',
        slug: 'widget',
        subscriptions: ['s1'],
        at: '2026-12-16T12:00:00Z',
      }),
    });
    expect(sw.shown).toHaveLength(1);
    const { title, options } = sw.shown[0]!;
    expect(title).toBe('Widget is in stock');
    expect(options).toMatchObject({
      body: '$109',
      tag: 'rABC',
      renotify: true,
      icon: '/icon-192.png',
      timestamp: Date.parse('2026-12-16T12:00:00Z'),
    });
    expect(options.data).toEqual({
      url: 'https://store.ui.com/us/en/products/widget',
      region: 'us',
      slug: 'widget',
      plan: '',
      kind: 'restock',
      subscriptions: ['s1'],
    });
  });

  it('opens the watched plan when its alert is tapped', async () => {
    const sw = load();
    await sw.fire('push', {
      data: data(
        JSON.stringify({
          kind: 'plan',
          title: 'Office: everything is available',
          url: '',
          plan: 'abc123',
          subscriptions: ['w1'],
        }),
      ),
    });
    await sw.fire('notificationclick', {
      notification: { close: () => {}, data: sw.shown[0]!.options.data },
      action: '',
    });
    expect(sw.opened).toEqual(['https://restock-radar.dev/plan?open=abc123']);
  });

  it("still shows something for a payload it can't read", async () => {
    const sw = load();
    await sw.fire('push', { data: data('not json') });
    await sw.fire('push', { data: null });
    expect(sw.shown.map((s) => s.title)).toEqual(['Restock Radar', 'Restock Radar']);
    expect(sw.shown[0]!.options.tag).toBeUndefined();
  });

  it("opens the product's page on this site when tapped, and the alerts page for its action", async () => {
    const sw = load();
    const notification = (data: object) => ({
      close: () => {},
      data: { url: 'https://store.ui.com/us/en/products/widget', ...data },
    });
    await sw.fire('notificationclick', { notification: notification({ region: 'us', slug: 'widget' }), action: '' });
    await sw.fire('notificationclick', { notification: notification({ region: 'ca', slug: 'a b/c' }), action: '' });
    await sw.fire('notificationclick', {
      notification: notification({ region: 'us', slug: 'widget' }),
      action: 'manage',
    });
    expect(sw.opened).toEqual([
      'https://restock-radar.dev/p/us/widget',
      'https://restock-radar.dev/p/ca/a%20b%2Fc',
      'https://restock-radar.dev/alerts',
    ]);
  });

  it("opens the store's page for an alert that isn't about one product, as alerts sent before slugs did", async () => {
    const sw = load();
    const notification = (data: object) => ({ close: () => {}, data });
    await sw.fire('notificationclick', {
      notification: notification({ url: 'https://store.ui.com/us/en/products/widget' }),
      action: '',
    });
    await sw.fire('notificationclick', {
      notification: notification({ url: 'https://store.ui.com/x', region: 'us', slug: '' }),
      action: '',
    });
    await sw.fire('notificationclick', { notification: notification({ url: 'javascript:alert(1)' }), action: '' });
    await sw.fire('notificationclick', { notification: notification({}), action: '' });
    expect(sw.opened).toEqual([
      'https://store.ui.com/us/en/products/widget',
      'https://store.ui.com/x',
      'https://restock-radar.dev/alerts',
      'https://restock-radar.dev/alerts',
    ]);
  });

  it('sends an open window of the site to the page rather than opening another', async () => {
    const open = fakeWindow('https://restock-radar.dev/find');
    const sw = load([open]);
    await sw.fire('notificationclick', {
      notification: { close: () => {}, data: { region: 'us', slug: 'widget' } },
      action: '',
    });
    expect(sw.opened).toEqual([]);
    expect(open).toMatchObject({ url: 'https://restock-radar.dev/p/us/widget', focused: true });
  });

  it("opens a new window when the open one can't be sent there", async () => {
    const stuck = fakeWindow('https://restock-radar.dev/find', { navigates: false });
    const sw = load([stuck]);
    await sw.fire('notificationclick', {
      notification: { close: () => {}, data: { region: 'us', slug: 'widget' } },
      action: '',
    });
    expect(sw.opened).toEqual(['https://restock-radar.dev/p/us/widget']);
    expect(stuck.url).toBe('https://restock-radar.dev/find');
  });
});
