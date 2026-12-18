/**
 * The subscriber ID that holds a visitor's alerts on the subscriber service (worker/). It is made here, on the device,
 * and is a bearer secret: whoever has it can read and change the alerts. It is kept in browser storage and leaves the
 * device only in the Authorization header, or in a recovery link the visitor chooses to keep.
 */

const KEY = 'restock-radar.subscriber';

/** RFC 4648 base32, lower case, as the Worker takes it. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** A subscriber ID is at least 128 bits as base32: 26 characters. */
const VALID = /^[a-z2-7]{26,64}$/;

/** A new ID: 160 random bits, 32 characters. */
export function newSubscriberId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

export function isSubscriberId(s: string): boolean {
  return VALID.test(s);
}

const listeners = new Set<() => void>();
let cached: string | null | undefined;

/** The ID kept on this device, or null when it has none. */
export function readSubscriberId(): string | null {
  if (cached !== undefined) {
    return cached;
  }
  try {
    const v = localStorage.getItem(KEY);
    cached = v && isSubscriberId(v) ? v : null;
  } catch {
    cached = null;
  }
  return cached;
}

/** Keeps id on this device, or forgets the one kept with null. */
export function storeSubscriberId(id: string | null): void {
  cached = id;
  try {
    if (id) {
      localStorage.setItem(KEY, id);
    } else {
      localStorage.removeItem(KEY);
    }
  } catch {
    // Storage is off (a private window, say): the ID lasts as long as the page.
  }
  listeners.forEach((l) => l());
}

export function onSubscriberIdChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Forgets what was read, for tests. */
export function resetSubscriberId(): void {
  cached = undefined;
}

/**
 * The link that adopts id on another device. The ID is in the fragment, which browsers don't send to the server, so
 * it is never in a log.
 */
export function recoveryLink(id: string, origin: string = window.location.origin): string {
  return `${origin}/alerts#id=${id}`;
}

/** The ID a recovery link's fragment carries, or null. */
export function idFromHash(hash: string): string | null {
  const id = new URLSearchParams(hash.replace(/^#/, '')).get('id');
  return id && isSubscriberId(id) ? id : null;
}
