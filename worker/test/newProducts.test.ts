import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { FORGET_DELETIONS_AFTER, maintain } from '../src/maintenance';
import { now } from '../src/time';
import { HOME, PRODUCT, call, feed, head, registered } from './helpers';

interface NewProducts {
  id: string;
  region: string | null;
  created_at: string;
  updated_at: string;
}

async function turnOn(id: string, body: Record<string, unknown> = { region: 'us' }) {
  return call('/api/v1/new-products', { method: 'PUT', id, body });
}

async function stored(id: string): Promise<NewProducts | null | undefined> {
  return (await (await call('/api/v1/subscriber', { id })).json<{ new_products?: NewProducts | null }>()).new_products;
}

describe('new-product alerts', () => {
  it('are off until turned on, for a region or any', async () => {
    const id = await registered();
    expect(await stored(id)).toBeNull();
    const res = await turnOn(id);
    expect(res.status).toBe(201);
    const on = await res.json<NewProducts>();
    expect(on).toMatchObject({ region: 'us' });
    expect(await stored(id)).toEqual(on);

    const again = await turnOn(id, { region: null });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id: on.id, region: null });
    expect((await turnOn(id, {})).status).toBe(200);
    expect(await stored(id)).toMatchObject({ id: on.id, region: null });
  });

  it('validate their settings', async () => {
    const id = await registered();
    for (const body of [{ region: 'USA' }, { region: 1 }, { region: 'us', categories: [] }]) {
      expect((await turnOn(id, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('are turned off, and by removing every alert', async () => {
    const id = await registered();
    await turnOn(id);
    expect((await call('/api/v1/new-products', { method: 'DELETE', id })).status).toBe(204);
    expect((await call('/api/v1/new-products', { method: 'DELETE', id })).status).toBe(404);
    expect(await stored(id)).toBeNull();

    await turnOn(id);
    expect((await call('/api/v1/subscriptions', { method: 'POST', id, body: { product: PRODUCT } })).status).toBe(201);
    expect((await call('/api/v1/subscriptions', { method: 'DELETE', id })).status).toBe(204);
    expect(await stored(id)).toBeNull();
  });

  it("are each ID's own", async () => {
    const id = await registered();
    const other = await registered();
    await turnOn(id);
    expect(await stored(other)).toBeNull();
    expect((await call('/api/v1/new-products', { method: 'DELETE', id: other })).status).toBe(404);
    expect(await stored(id)).toMatchObject({ region: 'us' });
  });

  it('allow PUT from the store apps', async () => {
    const res = await call('/api/v1/new-products', {
      method: 'OPTIONS',
      headers: { Origin: 'capacitor://localhost' },
    });
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('PUT');
  });

  it('reach the feed with their subscriber, and their deletion as null', async () => {
    const start = await head();
    const id = await registered();
    const on = await (await turnOn(id, { region: 'eu' })).json<NewProducts>();
    const page = await feed(start);
    expect(page.changes).toMatchObject([
      { kind: 'new_products', id: on.id, new_products: { region: 'eu', created_at: on.created_at } },
    ]);
    expect(typeof page.changes[0]?.new_products?.subscriber).toBe('string');
    expect(JSON.stringify(page)).not.toContain(id);

    await turnOn(id, { region: null });
    const changed = await feed(page.next);
    expect(changed.changes).toMatchObject([{ kind: 'new_products', id: on.id, new_products: { region: null } }]);

    await call('/api/v1/subscriber', { method: 'DELETE', id });
    expect((await feed(changed.next)).changes).toMatchObject([{ kind: 'new_products', id: on.id, new_products: null }]);
  });

  it('have their old deletions forgotten by maintenance', async () => {
    const id = await registered();
    await turnOn(id);
    const start = await head();
    await call('/api/v1/new-products', { method: 'DELETE', id });
    expect((await feed(start)).changes).toMatchObject([{ kind: 'new_products', new_products: null }]);
    await maintain(env, now() + FORGET_DELETIONS_AFTER + 60);
    expect((await call(`/api/v1/sync/changes?since=${start}`, { token: HOME })).status).toBe(410);
  });
});
