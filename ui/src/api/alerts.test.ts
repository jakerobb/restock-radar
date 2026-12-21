import { addSubscription, AlertsError, deleteSubscription, getSubscriber, register } from './alerts';

const ID = 'abcdefghijklmnopqrstuvwxyz234567';

function stub(status: number, body?: unknown) {
  const fn = vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('the subscriber service client', () => {
  it('sends the ID as a bearer token, never in the URL', async () => {
    const fn = stub(200, {
      created_at: 'x',
      limits: { targets: 10, subscriptions: 100 },
      targets: [],
      subscriptions: [],
    });
    await getSubscriber(ID);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/subscriber');
    expect(init.headers).toEqual({ Authorization: `Bearer ${ID}` });
  });

  it('sends bodies as JSON', async () => {
    const fn = stub(201, { created: true });
    await register(ID, 'token');
    const [, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"turnstile":"token"}');
    expect(init.headers).toEqual({ Authorization: `Bearer ${ID}`, 'Content-Type': 'application/json' });
  });

  it('answers null for 204', async () => {
    stub(204);
    expect(await deleteSubscription(ID, 's1')).toBeNull();
  });

  it("turns a refusal into an AlertsError with the service's code", async () => {
    stub(409, { error: 'subscription_limit', message: 'At most 100.' });
    const err = await addSubscription(ID, {
      product: 'p',
      sku: null,
      region: null,
      events: {
        restock: true,
        price_drop: false,
        sold_out: false,
        other_status: false,
        price_increase: false,
        date_change: false,
      },
      price_drop_min: null,
      paused: false,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AlertsError);
    expect(err).toMatchObject({ status: 409, code: 'subscription_limit', message: 'At most 100.' });
  });

  it('says so when the service is out of reach', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );
    await expect(getSubscriber(ID)).rejects.toMatchObject({ code: 'network' });
  });
});
