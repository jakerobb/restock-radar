import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import worker from '../src/index';
import { newSubscriberID } from '../src/crypto';

export const HOME = 'test-home-token-0123456789abcdef';

export interface Call {
  method?: string;
  id?: string | null;
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export async function call(path: string, c: Call = {}): Promise<Response> {
  const headers: Record<string, string> = { ...c.headers };
  if (c.id) {
    headers.Authorization = `Bearer ${c.id}`;
  }
  if (c.token) {
    headers.Authorization = `Bearer ${c.token}`;
  }
  if (c.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const request = new Request(`https://restock-radar.dev${path}`, {
    method: c.method ?? 'GET',
    headers,
    body: c.body === undefined ? undefined : JSON.stringify(c.body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

// mockTurnstile answers siteverify as Cloudflare would, passing unless told
// otherwise, and returns the spy.
export function mockTurnstile(result: Record<string, unknown> = { success: true, action: 'register' }) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://challenges.cloudflare.com/')) {
      return Response.json(result);
    }
    throw new Error(`unexpected fetch to ${url}`);
  });
}

let ipCounter = 0;

// registered makes and registers a new ID, from an address of its own.
export async function registered(): Promise<string> {
  const id = newSubscriberID();
  mockTurnstile();
  const res = await call('/api/v1/subscriber', {
    method: 'POST',
    id,
    body: { turnstile: 'token' },
    headers: { 'CF-Connecting-IP': `198.51.100.${++ipCounter % 250}` },
  });
  vi.restoreAllMocks();
  if (res.status !== 201) {
    throw new Error(`register: ${res.status} ${await res.text()}`);
  }
  return id;
}

export const PRODUCT = 'd309d375-e84e-41f1-8f21-5ff63968910f';

export function pushTarget(n = 1) {
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`,
    // 65 and 16 bytes, base64url.
    keys: { p256dh: 'B' + 'A'.repeat(86), auth: 'A'.repeat(22) },
  };
}

export interface Feed {
  changes: Array<{
    seq: number;
    kind: string;
    id: string;
    target?: Record<string, unknown> | null;
    subscription?: Record<string, unknown> | null;
    plan?: Record<string, unknown> | null;
    new_products?: Record<string, unknown> | null;
  }>;
  next: number;
  more: boolean;
}

export async function feed(since = 0, limit?: number): Promise<Feed> {
  const q = limit === undefined ? `since=${since}` : `since=${since}&limit=${limit}`;
  const res = await call(`/api/v1/sync/changes?${q}`, { token: HOME });
  if (res.status !== 200) {
    throw new Error(`feed: ${res.status} ${await res.text()}`);
  }
  return res.json();
}

// head is the feed's position now: changes after it are new.
export async function head(): Promise<number> {
  let since = 0;
  for (;;) {
    const page = await feed(since, 1000);
    since = page.next;
    if (!page.more) {
      return since;
    }
  }
}
