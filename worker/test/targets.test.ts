import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_TARGETS } from '../src/device';
import { call, pushTarget, registered } from './helpers';

afterEach(() => vi.restoreAllMocks());

describe('targets', () => {
  it('adds a web push subscription, and adding it again updates it', async () => {
    const id = await registered();
    let res = await call('/api/v1/targets', { method: 'POST', id, body: pushTarget() });
    expect(res.status).toBe(200);
    const first = await res.json<{ id: string; endpoint: string }>();
    expect(first.endpoint).toBe(pushTarget().endpoint);
    expect(first).not.toHaveProperty('keys');

    res = await call('/api/v1/targets', {
      method: 'POST',
      id,
      body: { ...pushTarget(), keys: { ...pushTarget().keys, auth: 'B'.repeat(22) } },
    });
    expect((await res.json<{ id: string }>()).id).toBe(first.id);
    const body = await (await call('/api/v1/subscriber', { id })).json<{ targets: unknown[] }>();
    expect(body.targets).toHaveLength(1);
  });

  it('moves an endpoint to the ID that adds it last', async () => {
    const a = await registered();
    const b = await registered();
    await call('/api/v1/targets', { method: 'POST', id: a, body: pushTarget(7) });
    await call('/api/v1/targets', { method: 'POST', id: b, body: pushTarget(7) });
    const ta = await (await call('/api/v1/subscriber', { id: a })).json<{ targets: unknown[] }>();
    const tb = await (await call('/api/v1/subscriber', { id: b })).json<{ targets: unknown[] }>();
    expect(ta.targets).toHaveLength(0);
    expect(tb.targets).toHaveLength(1);
  });

  it(`allows ${MAX_TARGETS} per ID`, async () => {
    const id = await registered();
    for (let i = 0; i < MAX_TARGETS; i++) {
      expect((await call('/api/v1/targets', { method: 'POST', id, body: pushTarget(100 + i) })).status).toBe(200);
    }
    const res = await call('/api/v1/targets', { method: 'POST', id, body: pushTarget(999) });
    expect(res.status).toBe(409);
    // Updating one it has is still fine.
    expect((await call('/api/v1/targets', { method: 'POST', id, body: pushTarget(100) })).status).toBe(200);
  });

  it('accepts only push services, over https', async () => {
    const id = await registered();
    const bad = [
      'https://example.com/push',
      'http://fcm.googleapis.com/fcm/send/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://fcm.googleapis.com:8443/x',
      'https://user:pw@fcm.googleapis.com/x',
      'https://192.168.1.1/x',
      'not a url',
    ];
    for (const endpoint of bad) {
      const res = await call('/api/v1/targets', { method: 'POST', id, body: { ...pushTarget(), endpoint } });
      expect(res.status, endpoint).toBe(400);
    }
    for (const endpoint of [
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/QGx',
      'https://wns2-by3p.notify.windows.com/w/?token=x',
    ]) {
      const res = await call('/api/v1/targets', { method: 'POST', id, body: { ...pushTarget(), endpoint } });
      expect(res.status, endpoint).toBe(200);
    }
  });

  it('checks the keys and the kind', async () => {
    const id = await registered();
    const t = pushTarget();
    for (const body of [
      { ...t, keys: { ...t.keys, p256dh: 'short' } },
      { ...t, keys: { ...t.keys, auth: 'A'.repeat(30) } },
      { ...t, keys: { ...t.keys, auth: '!'.repeat(22) } },
      { endpoint: t.endpoint },
      { ...t, kind: 'apns' },
    ]) {
      expect((await call('/api/v1/targets', { method: 'POST', id, body })).status).toBe(400);
    }
  });

  it("removes its own targets and no one else's", async () => {
    const a = await registered();
    const b = await registered();
    const t = await (
      await call('/api/v1/targets', { method: 'POST', id: a, body: pushTarget(55) })
    ).json<{ id: string }>();
    expect((await call(`/api/v1/targets/${t.id}`, { method: 'DELETE', id: b })).status).toBe(404);
    expect((await call(`/api/v1/targets/${t.id}`, { method: 'DELETE', id: a })).status).toBe(204);
    expect((await call(`/api/v1/targets/${t.id}`, { method: 'DELETE', id: a })).status).toBe(404);
  });
});
