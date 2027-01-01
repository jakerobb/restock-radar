import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { maintain, EXPIRE_AFTER, FORGET_DELETIONS_AFTER } from '../src/maintenance';
import { now } from '../src/time';
import { HOME, PRODUCT, call, feed, head, pushTarget, registered } from './helpers';

afterEach(() => vi.restoreAllMocks());

async function subscribe(id: string, body: Record<string, unknown> = {}) {
  const res = await call('/api/v1/subscriptions', {
    method: 'POST',
    id,
    body: { product: PRODUCT, region: 'us', ...body },
  });
  return res.json<{ id: string; created_at: string }>();
}

async function addTarget(id: string, n: number) {
  return (await call('/api/v1/targets', { method: 'POST', id, body: pushTarget(n) })).json<{ id: string }>();
}

describe('sync auth', () => {
  it('needs the home token', async () => {
    expect((await call('/api/v1/sync/changes')).status).toBe(401);
    expect((await call('/api/v1/sync/changes', { token: 'wrong' })).status).toBe(401);
    expect((await call('/api/v1/sync/changes', { id: await registered() })).status).toBe(401);
    expect((await call('/api/v1/sync/changes', { token: HOME })).status).toBe(200);
  });

  it('answers 503 until the token is set', async () => {
    const saved = env.HOME_TOKEN;
    env.HOME_TOKEN = undefined;
    try {
      expect((await call('/api/v1/sync/changes', { token: HOME })).status).toBe(503);
    } finally {
      env.HOME_TOKEN = saved;
    }
  });
});

describe('the change feed', () => {
  it('serves targets and subscriptions with their keys and subscriber, each once at its latest', async () => {
    const start = await head();
    const id = await registered();
    const t = await addTarget(id, 301);
    const s = await subscribe(id);
    await call(`/api/v1/subscriptions/${s.id}`, {
      method: 'PATCH',
      id,
      body: { paused: true, events: { date_change: true } },
    });

    const page = await feed(start);
    expect(page.changes.map((c) => [c.kind, c.id])).toEqual([
      ['target', t.id],
      ['subscription', s.id],
    ]);
    const target = page.changes[0]?.target as Record<string, unknown>;
    expect(target).toMatchObject({ kind: 'webpush', endpoint: pushTarget(301).endpoint, keys: pushTarget(301).keys });
    const sub = page.changes[1]?.subscription as Record<string, unknown>;
    expect(sub).toMatchObject({ product: PRODUCT, sku: null, region: 'us', paused: true });
    expect(sub.events).toMatchObject({ restock: true, date_change: true });
    expect(sub.created_at).toBe(s.created_at);
    expect(sub.subscriber).toBe(target.subscriber);
    // The subscriber is its stable key, never the ID or its hash.
    expect(JSON.stringify(page)).not.toContain(id);
    expect(page.next).toBe(page.changes[1]?.seq);
    expect(page.more).toBe(false);

    // Nothing new: an empty page at the same position.
    expect(await feed(page.next)).toEqual({ changes: [], next: page.next, more: false });
  });

  it('pages in order without losing anything', async () => {
    const start = await head();
    const id = await registered();
    const made: string[] = [];
    for (let i = 0; i < 7; i++) {
      made.push((await subscribe(id, { sku: `PAGE-${i}` })).id);
    }
    const seen: string[] = [];
    let since = start;
    for (;;) {
      const page = await feed(since, 3);
      seen.push(...page.changes.map((c) => c.id));
      since = page.next;
      if (!page.more) {
        break;
      }
    }
    expect(seen).toEqual(made);
  });

  it('shows deletions, cascaded ones included, as null rows', async () => {
    const id = await registered();
    const t = await addTarget(id, 302);
    const s = await subscribe(id);
    const start = await head();
    await call('/api/v1/subscriber', { method: 'DELETE', id });
    const page = await feed(start);
    const byId = Object.fromEntries(page.changes.map((c) => [c.id, c]));
    expect(byId[t.id]?.target).toBeNull();
    expect(byId[s.id]?.subscription).toBeNull();
  });

  it("doesn't change when an ID is rotated", async () => {
    const id = await registered();
    await subscribe(id);
    const start = await head();
    await call('/api/v1/subscriber/rotate', { method: 'POST', id });
    expect((await feed(start)).changes).toEqual([]);
  });

  it('validates since and limit', async () => {
    for (const q of ['since=-1', 'since=abc', 'limit=0', 'limit=1001']) {
      expect((await call(`/api/v1/sync/changes?${q}`, { token: HOME })).status, q).toBe(400);
    }
  });
});

describe('reports', () => {
  it('deletes dead targets and records use', async () => {
    const id = await registered();
    const t = await addTarget(id, 303);
    const start = await head();
    const subscriber = (
      (await feed(0, 1000)).changes.find((c) => c.id === t.id)?.target as { subscriber: string } | undefined
    )?.subscriber;
    expect(subscriber).toBeDefined();
    const at = new Date((now() + 60) * 1000).toISOString();
    const res = await call('/api/v1/sync/reports', {
      method: 'POST',
      token: HOME,
      body: { dead_targets: [t.id, 'nosuchtarget'], used: [{ subscriber, at }] },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ deleted_targets: 1, deleted_subscriptions: 0, used: 1 });
    expect((await feed(start)).changes).toMatchObject([{ id: t.id, target: null }]);
    const used = await env.DB.prepare('SELECT last_used_at FROM subscribers WHERE sid = ?')
      .bind(subscriber)
      .first<number>('last_used_at');
    // A time in the future is taken as now.
    expect(used).toBeLessThanOrEqual(now());
  });

  it('deletes subscriptions to dropped products', async () => {
    const id = await registered();
    const gone = await subscribe(id);
    const kept = await subscribe(id, { sku: 'KEPT-1' });
    const start = await head();
    const res = await call('/api/v1/sync/reports', {
      method: 'POST',
      token: HOME,
      body: { dead_subscriptions: [gone.id, 'nosuchsubscription'] },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ deleted_targets: 0, deleted_subscriptions: 1 });
    expect((await feed(start)).changes).toMatchObject([{ id: gone.id, subscription: null }]);
    const left = await (await call('/api/v1/subscriber', { id })).json<{ subscriptions: { id: string }[] }>();
    expect(left.subscriptions.map((s) => s.id)).toEqual([kept.id]);
  });

  it('validates the report', async () => {
    for (const body of [
      { dead_targets: 'x' },
      { dead_targets: [1] },
      { used: [{ subscriber: 's' }] },
      { used: {} },
      { dead_subscriptions: 'x' },
      { dead_subscriptions: [1] },
    ]) {
      expect((await call('/api/v1/sync/reports', { method: 'POST', token: HOME, body })).status).toBe(400);
    }
  });
});

describe('maintenance', () => {
  it('expires IDs with no devices and no use, and keeps the rest', async () => {
    const idle = await registered();
    const withDevice = await registered();
    await addTarget(withDevice, 304);
    const s = await subscribe(idle);
    const r = await maintain(env, now() + EXPIRE_AFTER + 60);
    expect(r.expired).toBeGreaterThanOrEqual(1);
    expect((await call('/api/v1/subscriber', { id: idle })).status).toBe(401);
    expect((await call('/api/v1/subscriber', { id: withDevice })).status).toBe(200);
    // Its subscription went with it. (That the feed shows a cascaded deletion is
    // tested above; here the jump in time has already forgotten it.)
    const left = await env.DB.prepare('SELECT 1 FROM subscriptions WHERE id = ?').bind(s.id).first();
    expect(left).toBeNull();
  });

  it('compacts the feed and, after a while, forgets deletions and says to start again', async () => {
    const id = await registered();
    const s = await subscribe(id);
    await call(`/api/v1/subscriptions/${s.id}`, { method: 'PATCH', id, body: { paused: true } });
    const before = await head();
    await call(`/api/v1/subscriptions/${s.id}`, { method: 'DELETE', id });
    const deletedAt = await head();

    const r = await maintain(env);
    expect(r.compacted).toBeGreaterThanOrEqual(2);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM changes WHERE kind = 'subscription' AND key = ?")
        .bind(s.id)
        .first<number>('n'),
    ).toBe(1);
    // A reader that hasn't seen the deletion still gets it.
    expect((await feed(before)).changes).toMatchObject([{ id: s.id, subscription: null }]);

    await maintain(env, now() + FORGET_DELETIONS_AFTER + 60);
    const gone = await call(`/api/v1/sync/changes?since=${before}`, { token: HOME });
    expect(gone.status).toBe(410);
    expect((await gone.json<{ error: string }>()).error).toBe('resync');
    // From the floor on, and from 0, all is well.
    expect((await call(`/api/v1/sync/changes?since=${deletedAt}`, { token: HOME })).status).toBe(200);
    const all = await feed(0, 1000);
    expect(all.changes.some((c) => c.id === s.id)).toBe(false);
  });
});
