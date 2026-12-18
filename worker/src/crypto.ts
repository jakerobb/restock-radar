const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

// base32 encodes bytes as RFC 4648 base32, lower case, without padding.
export function base32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32[(value << (5 - bits)) & 31];
  }
  return out;
}

// newSubscriberID makes an ID as a device would: 160 random bits, 32 characters.
export function newSubscriberID(): string {
  return base32(crypto.getRandomValues(new Uint8Array(20)));
}

// newKey makes a random key for a row (a subscriber's sid, a target, a
// subscription): 128 bits, 26 characters.
export function newKey(): string {
  return base32(crypto.getRandomValues(new Uint8Array(16)));
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export async function hmac(key: string, text: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text)));
}

// sameSecret compares two strings in constant time.
export function sameSecret(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.byteLength !== eb.byteLength) {
    return false;
  }
  return crypto.subtle.timingSafeEqual(ea, eb);
}
