import { ApiError } from './errors';
import { checkForNewSnapshot, onNewSnapshot, readSnapshot, resetSnapshot, snapshotPath } from './snapshot';

/** A published bucket: latest.json naming snapshot `id`, whose index puts each file under the snapshot holding it. */
function bucket(id: string, holders: Record<string, Record<string, unknown>>) {
  const files: Record<string, unknown> = {
    '/latest.json': { schema: 1, snapshot: id, generated_at: '2026-12-15T00:00:00Z', index: `snap/${id}/index.json` },
    [`/snap/${id}/index.json`]: {
      schema: 1,
      snapshot: id,
      files: Object.fromEntries(Object.entries(holders).map(([h, f]) => [h, Object.keys(f)])),
    },
  };
  for (const [holder, fs] of Object.entries(holders)) {
    for (const [path, body] of Object.entries(fs)) {
      files[`/snap/${holder}/${path}`] = body;
    }
  }
  return files;
}

function serve(files: () => Record<string, unknown>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const body = files()[String(input)];
    return body === undefined ? new Response('not found', { status: 404 }) : new Response(JSON.stringify(body));
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetSnapshot();
});

describe('snapshotPath', () => {
  it.each([
    ['/v1/products', 'v1/products.json'],
    ['/v1/status', 'v1/status.json'],
    ['/v1/derived', 'v1/derived.json'],
    ['/v1/specs/gaps', 'v1/specs/gaps.json'],
    ['/v1/unifi-devices', 'v1/unifi-devices.json'],
    ['/v1/products/us/u6-lr/specs', 'v1/products/us/u6-lr/specs.json'],
    ['/v1/history?days=30', 'v1/history-30.json'],
  ])('%s is %s', (api, file) => {
    expect(snapshotPath(api)).toBe(file);
  });

  it.each(['/v1/history', '/v1/history?days=x', '/v1/overrides/history?region=us&slug=x', '/health'])(
    '%s has no file',
    (api) => {
      expect(snapshotPath(api)).toBeUndefined();
    },
  );
});

describe('readSnapshot', () => {
  it('reads each file from the snapshot that holds it', async () => {
    serve(() => bucket('B', { A: { 'v1/products.json': { from: 'A' } }, B: { 'v1/status.json': { from: 'B' } } }));
    await expect(readSnapshot('/v1/products')).resolves.toEqual({ from: 'A' });
    await expect(readSnapshot('/v1/status')).resolves.toEqual({ from: 'B' });
  });

  it('reads latest.json once for the first reads of a page', async () => {
    const fetch = serve(() => bucket('A', { A: { 'v1/products.json': {}, 'v1/status.json': {} } }));
    await Promise.all([readSnapshot('/v1/products'), readSnapshot('/v1/status'), checkForNewSnapshot()]);
    expect(fetch.mock.calls.filter(([url]) => url === '/latest.json')).toHaveLength(1);
  });

  it("answers 404 for what the snapshot doesn't have", async () => {
    serve(() => bucket('A', { A: { 'v1/products.json': {} } }));
    const err = await readSnapshot('/v1/overrides').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
  });

  it('stays on one snapshot until told to look for a newer one', async () => {
    let files = bucket('A', { A: { 'v1/products.json': { from: 'A' } } });
    const fetch = serve(() => files);
    const moved = vi.fn();
    onNewSnapshot(moved);
    await expect(readSnapshot('/v1/products')).resolves.toEqual({ from: 'A' });

    // B is published; A is still there.
    files = { ...files, ...bucket('B', { B: { 'v1/products.json': { from: 'B' } } }) };
    await expect(readSnapshot('/v1/products')).resolves.toEqual({ from: 'A' });
    expect(fetch.mock.calls.filter(([url]) => url === '/latest.json')).toHaveLength(1);

    await expect(checkForNewSnapshot()).resolves.toBe(true);
    expect(moved).toHaveBeenCalledOnce();
    await expect(readSnapshot('/v1/products')).resolves.toEqual({ from: 'B' });
  });

  it("doesn't move back to an older snapshot, or tell anyone when nothing changed", async () => {
    let files = bucket('B', { B: { 'v1/products.json': { from: 'B' } } });
    serve(() => files);
    const moved = vi.fn();
    onNewSnapshot(moved);
    await readSnapshot('/v1/products');

    await expect(checkForNewSnapshot()).resolves.toBe(false);
    // An edge that still has the older pointer, while both snapshots are there.
    files = { ...files, ...bucket('A', { A: { 'v1/products.json': { from: 'A' } } }) };
    await expect(checkForNewSnapshot()).resolves.toBe(false);
    await expect(readSnapshot('/v1/products')).resolves.toEqual({ from: 'B' });
    expect(moved).not.toHaveBeenCalled();
  });

  it('moves to the newest snapshot when the one it was reading has been pruned', async () => {
    let files = bucket('A', { A: { 'v1/products.json': { from: 'A' }, 'v1/status.json': { from: 'A' } } });
    serve(() => files);
    const moved = vi.fn();
    onNewSnapshot(moved);
    await readSnapshot('/v1/products');

    // B is published, and A pruned.
    files = bucket('B', { B: { 'v1/products.json': { from: 'B' }, 'v1/status.json': { from: 'B' } } });
    await expect(readSnapshot('/v1/status')).resolves.toEqual({ from: 'B' });
    expect(moved).toHaveBeenCalledOnce();
  });
});
