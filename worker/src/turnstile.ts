import { HttpError } from './http';

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

// The widget's action for registering, which the web app must pass when it
// renders Turnstile, so a token made for anything else doesn't count.
export const REGISTER_ACTION = 'register';

// verifyTurnstile checks a Turnstile token with Cloudflare. A token is good for
// one check only.
export async function verifyTurnstile(secret: string, token: unknown, ip: string | null): Promise<void> {
  if (typeof token !== 'string' || token === '' || token.length > 2048) {
    throw new HttpError(400, 'turnstile_required', 'Registering needs a Turnstile token.');
  }
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (ip) {
    form.append('remoteip', ip);
  }
  let result: { success?: boolean; action?: string; metadata?: { result_with_testing_key?: boolean } };
  try {
    const res = await fetch(SITEVERIFY, { method: 'POST', body: form });
    if (!res.ok) {
      throw new Error(`siteverify answered ${res.status}`);
    }
    result = await res.json();
  } catch (err) {
    console.error('turnstile siteverify failed', err);
    throw new HttpError(503, 'turnstile_unavailable', "Couldn't check the Turnstile token; try again.");
  }
  // Cloudflare's testing secrets (local development's .dev.vars) answer with no
  // action at all. A testing secret passes every token anyway, so this lets
  // nothing through that it didn't already.
  const action = result.metadata?.result_with_testing_key === true ? REGISTER_ACTION : result.action;
  if (result.success !== true || action !== REGISTER_ACTION) {
    throw new HttpError(403, 'turnstile_failed', "The Turnstile check didn't pass.");
  }
}
