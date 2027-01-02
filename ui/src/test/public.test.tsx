import { screen, within } from '@testing-library/react';
import type * as Snapshot from '../api/snapshot';
import type { ProductSpecsResponse, StatusResponse } from '../api/types';
import { derived, historyResponse, product, productsResponse } from './fixtures';
import type * as Render from './render';

// The whole app as the public build is: reading the published snapshot, never the API. The test setup has already
// loaded the app's modules as the LAN build, so they are loaded again with the flag set.
let renderRoute: typeof Render.renderRoute;
let checkForNewSnapshot: typeof Snapshot.checkForNewSnapshot;
let resetSnapshot: typeof Snapshot.resetSnapshot;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('../api/site', async (original: () => Promise<object>) => ({ ...(await original()), PUBLIC: true }));
  ({ renderRoute } = await import('./render'));
  ({ checkForNewSnapshot, resetSnapshot } = await import('../api/snapshot'));
});

afterAll(() => {
  vi.doUnmock('../api/site');
  vi.resetModules();
});

const status: StatusResponse = {
  now: '2026-12-15T12:00:00Z',
  products: 1,
  variants: 1,
  last_sync: '2026-12-15T11:55:00Z',
  oldest_check: '2026-12-15T11:00:00Z',
  last_poll: '2026-12-15T11:55:00Z',
  regions: { us: 1 },
  by_region: [],
  categories: [],
  uncategorized: 0,
  specs: { with: 1, without: 0, not_checked: 0 },
  techspecs_url: { with: 1, without: 0, not_checked: 0 },
  never_detailed: 0,
  variants_by_status: { Available: 1 },
  watched_from_config: 0,
  watched_from_ui: 0,
  pending_items: 0,
  events_24h: 0,
  events_7d: 0,
  pending_events: 0,
  latest_event: null,
  db_bytes: 0,
};

const specs: ProductSpecsResponse = {
  region: 'us',
  id: 'p1',
  slug: 'widget',
  title: 'Widget',
  category: 'cameras',
  specs: [],
  overrides: [],
  derived: derived(),
};

/** The bucket as the server publishes snapshot `id`, every file under it, for these products. */
function snapshot(id: string, title: string) {
  const files: Record<string, unknown> = {
    'v1/products.json': productsResponse({ products: [product({ id: 'p1', slug: 'widget', title })] }),
    'v1/status.json': status,
    'v1/derived.json': [],
    'v1/specs/gaps.json': { products: [], not_expected: [] },
    'v1/products/us/widget/specs.json': specs,
    ...Object.fromEntries([7, 30, 90, 365].map((d) => [`v1/history-${d}.json`, historyResponse()])),
  };
  return {
    '/latest.json': { schema: 1, snapshot: id, generated_at: '2026-12-15T12:00:00Z', index: `snap/${id}/index.json` },
    [`/snap/${id}/index.json`]: { schema: 1, snapshot: id, files: { [id]: Object.keys(files) } },
    ...Object.fromEntries(Object.entries(files).map(([path, body]) => [`/snap/${id}/${path}`, body])),
  };
}

let bucket: Record<string, unknown>;
const requests: string[] = [];

beforeEach(() => {
  bucket = snapshot('A', 'Camera G6');
  requests.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push(`${init?.method ?? 'GET'} ${url}`);
      const body = bucket[url];
      return body === undefined ? new Response('not found', { status: 404 }) : new Response(JSON.stringify(body));
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetSnapshot();
});

/** Nothing went to the API, and nothing but reads went anywhere. */
function expectOnlySnapshotReads() {
  expect(requests.filter((r) => !r.startsWith('GET /latest.json') && !r.startsWith('GET /snap/'))).toEqual([]);
}

describe('the public site', () => {
  it('lists the products from the published snapshot', async () => {
    renderRoute('/catalog');
    expect(await screen.findByText('Camera G6')).toBeInTheDocument();
    expectOnlySnapshotReads();
  });

  it('reads everything again from a newer snapshot', async () => {
    renderRoute('/catalog');
    await screen.findByText('Camera G6');
    bucket = { ...bucket, ...snapshot('B', 'Camera G6 Pro') };
    await checkForNewSnapshot();
    expect(await screen.findByText('Camera G6 Pro')).toBeInTheDocument();
    expect(requests).toContain('GET /snap/B/v1/products.json');
  });

  it('offers no control that changes anything on a product', async () => {
    renderRoute('/p/us/widget');
    const page = await screen.findByRole('main');
    expect(await within(page).findByRole('heading', { name: 'Specification' })).toBeInTheDocument();
    for (const name of ['Make corrections', 'Refresh from store', 'No specs expected for this']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expectOnlySnapshotReads();
  });

  it('leaves the spec overrides and the tools out of the status page', async () => {
    renderRoute('/status');
    expect(await screen.findByRole('tab', { name: 'Stats' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Spec overrides' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Tools' })).not.toBeInTheDocument();
    expectOnlySnapshotReads();
  });
});
