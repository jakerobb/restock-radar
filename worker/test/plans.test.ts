import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_PLANS } from '../src/device';
import { maintain, FORGET_DELETIONS_AFTER } from '../src/maintenance';
import { now } from '../src/time';
import { MAX_PLAN_LINES } from '../src/validate';
import { HOME, PRODUCT, call, feed, head, registered } from './helpers';

afterEach(() => vi.restoreAllMocks());

const OTHER = '0b7c6a2e-1f4d-4e8a-9c3b-2d5e6f7a8b9c';

function plan(body: Record<string, unknown> = {}) {
  return {
    key: 'abc123',
    name: 'Office',
    lines: [
      { product: PRODUCT, sku: 'U7-PRO', region: 'us', qty: 2 },
      { product: OTHER, sku: 'USW-24', region: 'us', qty: 1 },
    ],
    ...body,
  };
}

async function watch(id: string, body: Record<string, unknown> = {}) {
  return call('/api/v1/plans', { method: 'POST', id, body: plan(body) });
}

interface Plan {
  id: string;
  created_at: string;
  key: string;
  name: string;
  lines: unknown[];
  events: Record<string, boolean>;
  paused: boolean;
}

async function plansOf(id: string): Promise<Plan[]> {
  return (await (await call('/api/v1/subscriber', { id })).json<{ plans: Plan[] }>()).plans;
}

describe('plan watches', () => {
  it('watches a plan with the default events', async () => {
    const id = await registered();
    const res = await watch(id);
    expect(res.status).toBe(201);
    const p = await res.json<Plan>();
    expect(p).toMatchObject({
      key: 'abc123',
      name: 'Office',
      lines: plan().lines,
      events: { buyable: true, line_back: false, line_price_drop: false },
      paused: false,
    });
    expect(await plansOf(id)).toMatchObject([{ id: p.id }]);
    const sub = await (await call('/api/v1/subscriber', { id })).json<{ limits: Record<string, number> }>();
    expect(sub.limits.plans).toBe(MAX_PLANS);
  });

  it('takes the plan again under the same key as a change to it', async () => {
    const id = await registered();
    const first = await (await watch(id)).json<Plan>();
    const lines = [{ product: OTHER, sku: 'USW-24', region: 'eu', qty: 3 }];
    const res = await watch(id, { name: 'Office v2', lines, events: { line_back: true }, paused: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: first.id,
      name: 'Office v2',
      lines,
      events: { buyable: true, line_back: true, line_price_drop: false },
      paused: true,
    });
    expect(await plansOf(id)).toHaveLength(1);
  });

  it('validates the plan', async () => {
    const id = await registered();
    const line = { product: PRODUCT, sku: 'U7-PRO', region: 'us', qty: 1 };
    for (const body of [
      { key: 'Has Spaces' },
      { key: '' },
      { name: '' },
      { name: 'x'.repeat(51) },
      { name: 'two\nlines' },
      { lines: [] },
      { lines: Array.from({ length: MAX_PLAN_LINES + 1 }, (_, i) => ({ ...line, sku: `S-${i}` })) },
      { lines: [line, line] },
      { lines: [{ ...line, product: 'nope' }] },
      { lines: [{ ...line, sku: '' }] },
      { lines: [{ ...line, region: 'USA' }] },
      { lines: [{ ...line, qty: 0 }] },
      { lines: [{ ...line, qty: 1.5 }] },
      { events: { restock: true } },
      { events: { buyable: 'yes' } },
      { paused: 'no' },
    ]) {
      expect((await watch(id, body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
  });

  it('changes events and pausing, and is removed', async () => {
    const id = await registered();
    const p = await (await watch(id)).json<Plan>();
    const res = await call(`/api/v1/plans/${p.id}`, {
      method: 'PATCH',
      id,
      body: { events: { line_price_drop: true }, paused: true },
    });
    expect(await res.json()).toMatchObject({
      events: { buyable: true, line_back: false, line_price_drop: true },
      paused: true,
    });
    expect(
      (await call(`/api/v1/plans/${p.id}`, { method: 'PATCH', id, body: { events: { nope: true } } })).status,
    ).toBe(400);
    expect((await call(`/api/v1/plans/${p.id}`, { method: 'DELETE', id })).status).toBe(204);
    expect((await call(`/api/v1/plans/${p.id}`, { method: 'DELETE', id })).status).toBe(404);
    expect(await plansOf(id)).toEqual([]);
  });

  it("can't be changed or removed by another ID", async () => {
    const id = await registered();
    const other = await registered();
    const p = await (await watch(id)).json<Plan>();
    expect((await call(`/api/v1/plans/${p.id}`, { method: 'PATCH', id: other, body: { paused: true } })).status).toBe(
      404,
    );
    expect((await call(`/api/v1/plans/${p.id}`, { method: 'DELETE', id: other })).status).toBe(404);
    // The same key under another ID is another watch.
    expect((await watch(other)).status).toBe(201);
  });

  it(`allows ${MAX_PLANS} per ID, apart from subscriptions, and removing every alert removes them`, async () => {
    const id = await registered();
    for (let i = 0; i < MAX_PLANS; i++) {
      expect((await watch(id, { key: `k${i}` })).status).toBe(201);
    }
    const res = await watch(id, { key: 'onemore' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'plan_limit' });
    // Sending one it has again still works at the limit.
    expect((await watch(id, { key: 'k0', name: 'Renamed' })).status).toBe(200);
    expect((await call('/api/v1/subscriptions', { method: 'POST', id, body: { product: PRODUCT } })).status).toBe(201);
    expect((await call('/api/v1/subscriptions', { method: 'DELETE', id })).status).toBe(204);
    expect(await plansOf(id)).toEqual([]);
  });

  it('reaches the feed with its subscriber, and its deletion as null', async () => {
    const start = await head();
    const id = await registered();
    const p = await (await watch(id, { events: { line_back: true } })).json<Plan>();
    const page = await feed(start);
    expect(page.changes).toMatchObject([
      {
        kind: 'plan',
        id: p.id,
        plan: {
          key: 'abc123',
          name: 'Office',
          lines: plan().lines,
          created_at: p.created_at,
          events: { buyable: true, line_back: true, line_price_drop: false },
          paused: false,
        },
      },
    ]);
    expect(typeof page.changes[0]?.plan?.subscriber).toBe('string');
    expect(JSON.stringify(page)).not.toContain(id);
    await call('/api/v1/subscriber', { method: 'DELETE', id });
    expect((await feed(page.next)).changes).toMatchObject([{ kind: 'plan', id: p.id, plan: null }]);
  });

  it('has its old deletions forgotten by maintenance', async () => {
    const id = await registered();
    const p = await (await watch(id)).json<Plan>();
    const start = await head();
    await call(`/api/v1/plans/${p.id}`, { method: 'DELETE', id });
    expect((await feed(start)).changes).toMatchObject([{ id: p.id, plan: null }]);
    await maintain(env, now() + FORGET_DELETIONS_AFTER + 60);
    expect((await call(`/api/v1/sync/changes?since=${start}`, { token: HOME })).status).toBe(410);
  });
});
