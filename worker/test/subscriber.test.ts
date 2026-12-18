import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newSubscriberID, sha256 } from '../src/crypto';
import { REGISTRATIONS_PER_HOUR } from '../src/device';
import { call, mockTurnstile, registered } from './helpers';

afterEach(() => vi.restoreAllMocks());

describe('registering', () => {
  it('registers a new ID once Turnstile passes, and stores only its hash', async () => {
    const spy = mockTurnstile();
    const id = newSubscriberID();
    const res = await call('/api/v1/subscriber', {
      method: 'POST',
      id,
      body: { turnstile: 'tok' },
      headers: { 'CF-Connecting-IP': '203.0.113.7' },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ created: true });
    const sent = spy.mock.calls[0]?.[1]?.body as FormData;
    expect(sent.get('response')).toBe('tok');
    expect(sent.get('remoteip')).toBe('203.0.113.7');

    const row = await env.DB.prepare('SELECT * FROM subscribers WHERE id_hash = ?')
      .bind(await sha256(id))
      .first();
    expect(row).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain(id);
  });

  it('is idempotent and needs no Turnstile for an ID that exists', async () => {
    const id = await registered();
    const spy = mockTurnstile();
    const res = await call('/api/v1/subscriber', { method: 'POST', id });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ created: false });
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses without a token, a failed check, or a token for another action', async () => {
    mockTurnstile();
    let res = await call('/api/v1/subscriber', { method: 'POST', id: newSubscriberID(), body: {} });
    expect(res.status).toBe(400);
    expect((await res.json<{ error: string }>()).error).toBe('turnstile_required');

    vi.restoreAllMocks();
    mockTurnstile({ success: false });
    res = await call('/api/v1/subscriber', { method: 'POST', id: newSubscriberID(), body: { turnstile: 't' } });
    expect(res.status).toBe(403);

    vi.restoreAllMocks();
    mockTurnstile({ success: true, action: 'login' });
    res = await call('/api/v1/subscriber', { method: 'POST', id: newSubscriberID(), body: { turnstile: 't' } });
    expect(res.status).toBe(403);

    // A testing secret's answer has no action; a real one with none is refused.
    vi.restoreAllMocks();
    mockTurnstile({ success: true });
    res = await call('/api/v1/subscriber', { method: 'POST', id: newSubscriberID(), body: { turnstile: 't' } });
    expect(res.status).toBe(403);
    vi.restoreAllMocks();
    mockTurnstile({ success: true, hostname: 'example.com', metadata: { result_with_testing_key: true } });
    res = await call('/api/v1/subscriber', { method: 'POST', id: newSubscriberID(), body: { turnstile: 't' } });
    expect(res.status).toBe(201);
  });

  it('answers 503 when siteverify fails, and registers nothing', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('down'));
    const id = newSubscriberID();
    const res = await call('/api/v1/subscriber', { method: 'POST', id, body: { turnstile: 't' } });
    expect(res.status).toBe(503);
    const row = await env.DB.prepare('SELECT 1 FROM subscribers WHERE id_hash = ?')
      .bind(await sha256(id))
      .first();
    expect(row).toBeNull();
  });

  it('limits new IDs per address per hour, counting an IPv6 /64 as one address', async () => {
    mockTurnstile();
    const register = (ip: string) =>
      call('/api/v1/subscriber', {
        method: 'POST',
        id: newSubscriberID(),
        body: { turnstile: 't' },
        headers: { 'CF-Connecting-IP': ip },
      });
    for (let i = 0; i < REGISTRATIONS_PER_HOUR; i++) {
      expect((await register(`2001:db8:1:2::${i + 1}`)).status).toBe(201);
    }
    const res = await register('2001:db8:1:2:aaaa::9');
    expect(res.status).toBe(429);
    expect((await register('2001:db8:1:3::1')).status).toBe(201);
  });

  it('refuses IDs that are too short or not base32', async () => {
    for (const id of ['abc', 'A'.repeat(32), '0'.repeat(32), 'a'.repeat(25)]) {
      const res = await call('/api/v1/subscriber', { method: 'POST', id, body: { turnstile: 't' } });
      expect(res.status).toBe(401);
    }
    expect((await call('/api/v1/subscriber', { method: 'POST' })).status).toBe(401);
  });
});

describe('an ID', () => {
  it('is unknown until registered', async () => {
    const res = await call('/api/v1/subscriber', { id: newSubscriberID() });
    expect(res.status).toBe(401);
    expect((await res.json<{ error: string }>()).error).toBe('unknown_id');
  });

  it('reads back what is stored for it', async () => {
    const id = await registered();
    const res = await call('/api/v1/subscriber', { id });
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(body).toMatchObject({ targets: [], subscriptions: [], limits: { targets: 10, subscriptions: 100 } });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('rotates: the old ID stops working and the new one sees the same data', async () => {
    const id = await registered();
    await call('/api/v1/subscriptions', {
      method: 'POST',
      id,
      body: { product: 'd309d375-e84e-41f1-8f21-5ff63968910f', region: 'us' },
    });
    const res = await call('/api/v1/subscriber/rotate', { method: 'POST', id });
    expect(res.status).toBe(200);
    const { id: fresh } = await res.json<{ id: string }>();
    expect(fresh).toMatch(/^[a-z2-7]{32}$/);
    expect((await call('/api/v1/subscriber', { id })).status).toBe(401);
    const body = await (await call('/api/v1/subscriber', { id: fresh })).json<{ subscriptions: unknown[] }>();
    expect(body.subscriptions).toHaveLength(1);
  });

  it('deletes everything stored for it', async () => {
    const id = await registered();
    await call('/api/v1/subscriptions', {
      method: 'POST',
      id,
      body: { product: 'd309d375-e84e-41f1-8f21-5ff63968910f' },
    });
    expect((await call('/api/v1/subscriber', { method: 'DELETE', id })).status).toBe(204);
    expect((await call('/api/v1/subscriber', { id })).status).toBe(401);
    const left = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM subscriptions WHERE sid NOT IN (SELECT sid FROM subscribers)',
    ).first<number>('n');
    expect(left).toBe(0);
  });
});

describe('routing', () => {
  it('answers 404 and 405 as JSON', async () => {
    expect((await call('/api/v1/nope')).status).toBe(404);
    const res = await call('/api/v1/subscriber/rotate');
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });

  it('answers CORS for the store apps only, and not on sync routes', async () => {
    let res = await call('/api/v1/subscriber', { method: 'OPTIONS', headers: { Origin: 'capacitor://localhost' } });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('capacitor://localhost');
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');

    res = await call('/api/v1/subscriber', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();

    res = await call('/api/v1/sync/changes', { method: 'OPTIONS', headers: { Origin: 'https://localhost' } });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('refuses bodies over 16 KB', async () => {
    const id = await registered();
    const res = await call('/api/v1/targets', { method: 'POST', id, body: { pad: 'x'.repeat(17000) } });
    expect(res.status).toBe(413);
  });
});
