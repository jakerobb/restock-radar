import { HttpError } from './http'

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

// The widget's action for registering, which the web app must pass when it
// renders Turnstile, so a token made for anything else doesn't count.
export const REGISTER_ACTION = 'register'

// verifyTurnstile checks a Turnstile token with Cloudflare. A token is good for
// one check only.
export async function verifyTurnstile(secret: string, token: unknown, ip: string | null): Promise<void> {
  if (typeof token !== 'string' || token === '' || token.length > 2048) {
    throw new HttpError(400, 'turnstile_required', 'Registering needs a Turnstile token.')
  }
  const form = new FormData()
  form.append('secret', secret)
  form.append('response', token)
  if (ip) form.append('remoteip', ip)
  let result: { success?: boolean; action?: string }
  try {
    const res = await fetch(SITEVERIFY, { method: 'POST', body: form })
    if (!res.ok) throw new Error(`siteverify answered ${res.status}`)
    result = await res.json()
  } catch (err) {
    console.error('turnstile siteverify failed', err)
    throw new HttpError(503, 'turnstile_unavailable', "Couldn't check the Turnstile token; try again.")
  }
  if (result.success !== true || result.action !== REGISTER_ACTION) {
    throw new HttpError(403, 'turnstile_failed', "The Turnstile check didn't pass.")
  }
}
