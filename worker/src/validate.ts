import { HttpError } from './http';

function bad(message: string): HttpError {
  return new HttpError(400, 'invalid', message);
}

// A subscriber ID is made on the device: at least 128 random bits as RFC 4648
// base32, lower case, unpadded (26 characters or more).
const ID_PATTERN = /^[a-z2-7]{26,64}$/;

export function isSubscriberID(id: string): boolean {
  return ID_PATTERN.test(id);
}

// Push services the home server will send to. A target's endpoint is a URL
// the home server POSTs to from the home network, so it must be one of these
// and nothing else.
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];
const PUSH_HOST_SUFFIXES = ['.notify.windows.com'];

export function isPushEndpoint(raw: string): boolean {
  if (raw.length > 2048) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') {
    return false;
  }
  const host = url.hostname;
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

function base64urlBytes(value: string): number | null {
  const v = value.replace(/=+$/, '');
  if (!/^[A-Za-z0-9_-]+$/.test(v)) {
    return null;
  }
  return Math.floor((v.length * 6) / 8);
}

export interface TargetInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

// parseTarget reads a web push subscription as PushSubscription.toJSON()
// gives it: { endpoint, keys: { p256dh, auth } }, with an optional
// kind: "webpush".
export function parseTarget(body: Record<string, unknown>): TargetInput {
  if (body.kind !== undefined && body.kind !== 'webpush') {
    throw bad('kind must be "webpush".');
  }
  const { endpoint, keys } = body;
  if (typeof endpoint !== 'string' || !isPushEndpoint(endpoint)) {
    throw bad("endpoint must be an https URL of a browser's push service.");
  }
  if (typeof keys !== 'object' || keys === null) {
    throw bad('keys must hold p256dh and auth.');
  }
  const { p256dh, auth } = keys as Record<string, unknown>;
  if (typeof p256dh !== 'string' || base64urlBytes(p256dh) !== 65) {
    throw bad('keys.p256dh must be a P-256 public key, base64url.');
  }
  if (typeof auth !== 'string' || base64urlBytes(auth) !== 16) {
    throw bad('keys.auth must be 16 bytes, base64url.');
  }
  return { endpoint, p256dh, auth };
}

export interface Events {
  restock: boolean;
  price_drop: boolean;
  sold_out: boolean;
  other_status: boolean;
  price_increase: boolean;
  /** A restock or pre-order launch date set or moved. */
  date_change: boolean;
}

// A new subscription's events, unless it says otherwise.
export const DEFAULT_EVENTS: Events = {
  restock: true,
  price_drop: true,
  sold_out: false,
  other_status: false,
  price_increase: false,
  date_change: false,
};

// A price drop alerts only past this: a percentage, or a price (minor units in
// the region's currency, so only for a subscription to one region).
export type PriceDropMin = { percent: number } | { below: number } | null;

export interface SubscriptionInput {
  product: string;
  sku: string | null;
  region: string | null;
  events: Events;
  price_drop_min: PriceDropMin;
  paused: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REGION = /^[a-z]{2}$/;
const SKU = /^[\x20-\x7e]{1,64}$/;

export function parseEvents(value: unknown, base: Events): Events {
  if (value === undefined) {
    return { ...base };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw bad('events must be an object.');
  }
  const out = { ...base };
  for (const [k, v] of Object.entries(value)) {
    if (!(k in out)) {
      throw bad(`events.${k} isn't an event.`);
    }
    if (typeof v !== 'boolean') {
      throw bad(`events.${k} must be true or false.`);
    }
    out[k as keyof Events] = v;
  }
  return out;
}

export function parsePriceDropMin(value: unknown, region: string | null): PriceDropMin {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw bad('price_drop_min must be an object or null.');
  }
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v);
  if (keys.length === 1 && typeof v.percent === 'number') {
    if (!(v.percent > 0 && v.percent <= 100)) {
      throw bad('price_drop_min.percent must be over 0 and at most 100.');
    }
    return { percent: v.percent };
  }
  if (keys.length === 1 && typeof v.below === 'number') {
    if (!Number.isSafeInteger(v.below) || v.below <= 0) {
      throw bad('price_drop_min.below must be a whole number of minor units.');
    }
    if (region === null) {
      throw bad('price_drop_min.below needs a region, for its currency.');
    }
    return { below: v.below };
  }
  throw bad('price_drop_min must be { percent } or { below }.');
}

export function parseSubscription(body: Record<string, unknown>): SubscriptionInput {
  const { product, sku, region, paused } = body;
  if (typeof product !== 'string' || !UUID.test(product)) {
    throw bad("product must be the product's id (a UUID).");
  }
  if (sku !== undefined && sku !== null && (typeof sku !== 'string' || !SKU.test(sku))) {
    throw bad('sku must be a SKU or null (every variant).');
  }
  if (region !== undefined && region !== null && (typeof region !== 'string' || !REGION.test(region))) {
    throw bad('region must be a region id (us, eu, ...) or null (any region).');
  }
  if (paused !== undefined && typeof paused !== 'boolean') {
    throw bad('paused must be true or false.');
  }
  const r = typeof region === 'string' ? region : null;
  return {
    product,
    sku: typeof sku === 'string' ? sku : null,
    region: r,
    events: parseEvents(body.events, DEFAULT_EVENTS),
    price_drop_min: parsePriceDropMin(body.price_drop_min, r),
    paused: paused === true,
  };
}

// A plan watch's events: the whole plan can be bought, a line comes back, a
// line's price drops.
export interface PlanEvents {
  buyable: boolean;
  line_back: boolean;
  line_price_drop: boolean;
}

export const DEFAULT_PLAN_EVENTS: PlanEvents = { buyable: true, line_back: false, line_price_drop: false };

export interface PlanLine {
  product: string;
  sku: string;
  region: string;
  qty: number;
}

export interface PlanInput {
  key: string;
  name: string;
  lines: PlanLine[];
  events: PlanEvents;
  paused: boolean;
}

export const MAX_PLAN_LINES = 100;
const MAX_QTY = 999;
const MAX_PLAN_NAME = 50;
const PLAN_KEY = /^[a-z0-9]{1,40}$/;

export function parsePlanEvents(value: unknown, base: PlanEvents): PlanEvents {
  if (value === undefined) {
    return { ...base };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw bad('events must be an object.');
  }
  const out = { ...base };
  for (const [k, v] of Object.entries(value)) {
    if (!(k in out)) {
      throw bad(`events.${k} isn't an event.`);
    }
    if (typeof v !== 'boolean') {
      throw bad(`events.${k} must be true or false.`);
    }
    out[k as keyof PlanEvents] = v;
  }
  return out;
}

function parsePlanLines(value: unknown): PlanLine[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PLAN_LINES) {
    throw bad(`lines must be 1 to ${MAX_PLAN_LINES} lines.`);
  }
  const seen = new Set<string>();
  return value.map((raw, i) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw bad(`lines[${i}] must be an object.`);
    }
    const { product, sku, region, qty } = raw as Record<string, unknown>;
    if (typeof product !== 'string' || !UUID.test(product)) {
      throw bad(`lines[${i}].product must be a product's id (a UUID).`);
    }
    if (typeof sku !== 'string' || !SKU.test(sku)) {
      throw bad(`lines[${i}].sku must be a SKU.`);
    }
    if (typeof region !== 'string' || !REGION.test(region)) {
      throw bad(`lines[${i}].region must be a region id.`);
    }
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      throw bad(`lines[${i}].qty must be a whole number from 1 to ${MAX_QTY}.`);
    }
    const k = `${region}/${product}/${sku}`;
    if (seen.has(k)) {
      throw bad(`lines[${i}] repeats an earlier line.`);
    }
    seen.add(k);
    return { product, sku, region, qty };
  });
}

// parsePlan reads a plan watch: the device's key for the plan, its name, the
// lines still to buy, and the events.
export function parsePlan(body: Record<string, unknown>): PlanInput {
  const { key, name, paused } = body;
  if (typeof key !== 'string' || !PLAN_KEY.test(key)) {
    throw bad("key must be the device's id for the plan.");
  }
  if (typeof name !== 'string' || /\p{Cc}/u.test(name)) {
    throw bad('name must be text on one line.');
  }
  const n = name.trim();
  if (n === '' || Array.from(n).length > MAX_PLAN_NAME) {
    throw bad(`name must be 1 to ${MAX_PLAN_NAME} characters.`);
  }
  if (paused !== undefined && typeof paused !== 'boolean') {
    throw bad('paused must be true or false.');
  }
  return {
    key,
    name: n,
    lines: parsePlanLines(body.lines),
    events: parsePlanEvents(body.events, DEFAULT_PLAN_EVENTS),
    paused: paused === true,
  };
}

export interface NewProductsInput {
  region: string | null;
}

// parseNewProducts reads new-product alerts' settings: a region, or null for any.
export function parseNewProducts(body: Record<string, unknown>): NewProductsInput {
  const { region } = body;
  for (const k of Object.keys(body)) {
    if (k !== 'region') {
      throw bad(`${k} isn't a setting of new-product alerts.`);
    }
  }
  if (region !== undefined && region !== null && (typeof region !== 'string' || !REGION.test(region))) {
    throw bad('region must be a region id (us, eu, ...) or null (any region).');
  }
  return { region: typeof region === 'string' ? region : null };
}
