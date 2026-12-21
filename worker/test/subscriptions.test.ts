import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_SUBSCRIPTIONS } from '../src/device';
import { PRODUCT, call, registered } from './helpers';

afterEach(() => vi.restoreAllMocks());

interface Sub {
  id: string;
  product: string;
  sku: string | null;
  region: string | null;
  events: Record<string, boolean>;
  price_drop_min: unknown;
  paused: boolean;
}

describe('subscriptions', () => {
  it('subscribes to a product with the default events', async () => {
    const id = await registered();
    const res = await call('/api/v1/subscriptions', { method: 'POST', id, body: { product: PRODUCT, region: 'us' } });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      product: PRODUCT,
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
  });

  it('treats subscribing again to the same thing as changing it', async () => {
    const id = await registered();
    const body = { product: PRODUCT, sku: 'UACC-DAC-QSFP28-0.5M', region: null };
    const first = await (await call('/api/v1/subscriptions', { method: 'POST', id, body })).json<Sub>();
    const res = await call('/api/v1/subscriptions', {
      method: 'POST',
      id,
      body: { ...body, events: { sold_out: true }, price_drop_min: { percent: 10 } },
    });
    expect(res.status).toBe(200);
    const again = await res.json<Sub>();
    expect(again.id).toBe(first.id);
    expect(again.events.sold_out).toBe(true);
    expect(again.price_drop_min).toEqual({ percent: 10 });
    // A variant in any region and the same variant in one region are different subscriptions.
    const us = await call('/api/v1/subscriptions', { method: 'POST', id, body: { ...body, region: 'us' } });
    expect(us.status).toBe(201);
  });

  it('validates what is subscribed to', async () => {
    const id = await registered();
    for (const body of [
      {},
      { product: 'not-a-uuid' },
      { product: PRODUCT, region: 'USA' },
      { product: PRODUCT, sku: '' },
      { product: PRODUCT, sku: 'a\nb' },
      { product: PRODUCT, events: { restock: 'yes' } },
      { product: PRODUCT, events: { teleport: true } },
      { product: PRODUCT, price_drop_min: { percent: 0 } },
      { product: PRODUCT, price_drop_min: { percent: 10, below: 100 } },
      { product: PRODUCT, price_drop_min: { below: 19900 } },
      { product: PRODUCT, region: 'us', price_drop_min: { below: 1.5 } },
    ]) {
      expect((await call('/api/v1/subscriptions', { method: 'POST', id, body })).status, JSON.stringify(body)).toBe(
        400,
      );
    }
    const ok = await call('/api/v1/subscriptions', {
      method: 'POST',
      id,
      body: { product: PRODUCT, region: 'us', price_drop_min: { below: 19900 } },
    });
    expect(ok.status).toBe(201);
  });

  it('changes events, the minimum and pausing, and nothing else', async () => {
    const id = await registered();
    const s = await (
      await call('/api/v1/subscriptions', {
        method: 'POST',
        id,
        body: { product: PRODUCT, region: 'eu', price_drop_min: { below: 5000 } },
      })
    ).json<Sub>();
    let res = await call(`/api/v1/subscriptions/${s.id}`, {
      method: 'PATCH',
      id,
      body: {
        events: { price_drop: false, date_change: true },
        paused: true,
        product: '00000000-0000-0000-0000-000000000000',
      },
    });
    expect(res.status).toBe(200);
    let got = await res.json<Sub>();
    expect(got).toMatchObject({ product: PRODUCT, paused: true, price_drop_min: { below: 5000 } });
    expect(got.events).toMatchObject({ restock: true, price_drop: false, date_change: true });

    res = await call(`/api/v1/subscriptions/${s.id}`, { method: 'PATCH', id, body: { price_drop_min: null } });
    got = await res.json<Sub>();
    expect(got.price_drop_min).toBeNull();
  });

  it("can't be read, changed or removed by another ID", async () => {
    const a = await registered();
    const b = await registered();
    const s = await (
      await call('/api/v1/subscriptions', { method: 'POST', id: a, body: { product: PRODUCT } })
    ).json<Sub>();
    expect(
      (await call(`/api/v1/subscriptions/${s.id}`, { method: 'PATCH', id: b, body: { paused: true } })).status,
    ).toBe(404);
    expect((await call(`/api/v1/subscriptions/${s.id}`, { method: 'DELETE', id: b })).status).toBe(404);
    expect((await call(`/api/v1/subscriptions/${s.id}`, { method: 'DELETE', id: a })).status).toBe(204);
  });

  it(`allows ${MAX_SUBSCRIPTIONS} per ID, and removing them all`, async () => {
    const id = await registered();
    const regions = ['us', 'ca', 'eu', 'uk', 'jp'];
    for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
      const sku = `SKU-${Math.floor(i / regions.length)}`;
      const res = await call('/api/v1/subscriptions', {
        method: 'POST',
        id,
        body: { product: PRODUCT, sku, region: regions[i % regions.length] },
      });
      expect(res.status).toBe(201);
    }
    const over = await call('/api/v1/subscriptions', { method: 'POST', id, body: { product: PRODUCT } });
    expect(over.status).toBe(409);
    expect((await over.json<{ error: string }>()).error).toBe('subscription_limit');
    // Changing one it has is fine at the cap.
    const again = await call('/api/v1/subscriptions', {
      method: 'POST',
      id,
      body: { product: PRODUCT, sku: 'SKU-0', region: 'us' },
    });
    expect(again.status).toBe(200);

    expect((await call('/api/v1/subscriptions', { method: 'DELETE', id })).status).toBe(204);
    const body = await (await call('/api/v1/subscriber', { id })).json<{ subscriptions: unknown[] }>();
    expect(body.subscriptions).toHaveLength(0);
  });
});
