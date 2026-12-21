/**
 * The subscriber service (worker/, at /api/ on the public site): a visitor's alert subscriptions and the devices they
 * go to, under their subscriber ID (lib/subscriber.ts), which every call carries as a bearer token. Only the public
 * build calls it; the LAN server has no /api/.
 */

export interface AlertEvents {
  restock: boolean;
  price_drop: boolean;
  sold_out: boolean;
  other_status: boolean;
  price_increase: boolean;
  /** A restock date, or a pre-order's launch date, that the store set or moved. */
  date_change: boolean;
}

/** A price drop alerts only when at least this big: a percentage, or a price at or below `below` (minor units, one region's currency). */
export type PriceDropMin = { percent: number } | { below: number } | null;

export interface AlertSubscription {
  id: string;
  /** The product's id, the same in every region. */
  product: string;
  /** One variant by its SKU, or null for all of them. */
  sku: string | null;
  /** A region id, or null for any region. */
  region: string | null;
  events: AlertEvents;
  price_drop_min: PriceDropMin;
  paused: boolean;
  created_at: string;
  updated_at: string;
}

export interface AlertTarget {
  id: string;
  kind: string;
  /** The device's push endpoint, which says which device it is. */
  endpoint: string;
  created_at: string;
}

/** What a plan watch alerts on: the whole plan can be bought, a line comes back, a line's price drops. */
export interface PlanEvents {
  buyable: boolean;
  line_back: boolean;
  line_price_drop: boolean;
}

/** A line of a watched plan: a variant still to buy (owned units left out). */
export interface PlanWatchLine {
  /** The product's id, the same in every region. */
  product: string;
  sku: string;
  region: string;
  qty: number;
}

/** Alerts for a whole plan. key is this device's id for the plan (lib/planStore.ts), so it can find the watch for a plan it has. */
export interface PlanWatch {
  id: string;
  key: string;
  name: string;
  lines: PlanWatchLine[];
  events: PlanEvents;
  paused: boolean;
  created_at: string;
  updated_at: string;
}

/** Alerts for every product the radar finds new, in one region or any. An ID has these or not. */
export interface NewProductAlerts {
  id: string;
  /** A region id, or null for any region (where a product alerts once, from the store it appears in first). */
  region: string | null;
  created_at: string;
  updated_at: string;
}

export interface Subscriber {
  created_at: string;
  limits: { targets: number; subscriptions: number; plans?: number };
  targets: AlertTarget[];
  subscriptions: AlertSubscription[];
  /** Absent from a service from before plan watches. */
  plans?: PlanWatch[];
  /** null when they're off; absent from a service from before new-product alerts. */
  new_products?: NewProductAlerts | null;
}

/** Watching a plan with a key that is watched already replaces it: its lines, name, events and paused. */
export type NewPlanWatch = Pick<PlanWatch, 'key' | 'name' | 'lines' | 'events' | 'paused'>;

export type PlanWatchChange = Partial<Pick<PlanWatch, 'events' | 'paused'>>;

/** What a new plan watch is set to unless the visitor changes it. */
export const DEFAULT_PLAN_EVENTS: PlanEvents = { buyable: true, line_back: false, line_price_drop: false };

/** Subscribing to what is subscribed already replaces its settings, paused included. */
export type NewSubscription = Pick<
  AlertSubscription,
  'product' | 'sku' | 'region' | 'events' | 'price_drop_min' | 'paused'
>;

export type SubscriptionChange = Partial<Pick<AlertSubscription, 'events' | 'price_drop_min' | 'paused'>>;

/** What a new subscription is set to unless the visitor changes it, as the service has it. */
export const DEFAULT_EVENTS: AlertEvents = {
  restock: true,
  price_drop: true,
  sold_out: false,
  other_status: false,
  price_increase: false,
  date_change: false,
};

/** A refusal from the subscriber service, with its code (unknown_id, subscription_limit, turnstile_failed, ...). */
export class AlertsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'AlertsError';
  }
}

async function call<T>(id: string, path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${id}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
  } catch {
    throw new AlertsError("Couldn't reach the alerts service. Check your connection and try again.", 0, 'network');
  }
  if (res.status === 204) {
    return null as T;
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const b = (typeof body === 'object' && body !== null ? body : {}) as { error?: unknown; message?: unknown };
    const code = typeof b.error === 'string' ? b.error : 'http_' + res.status;
    const message = typeof b.message === 'string' ? b.message : `The alerts service answered ${res.status}.`;
    throw new AlertsError(message, res.status, code);
  }
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

/** Registers a new ID, with a Turnstile token. Registering one that exists already needs none and changes nothing. */
export const register = (id: string, turnstile?: string) =>
  call<{ created: boolean }>(id, '/subscriber', json('POST', turnstile ? { turnstile } : {}));

export const getSubscriber = (id: string) => call<Subscriber>(id, '/subscriber');

export const deleteSubscriber = (id: string) => call<null>(id, '/subscriber', { method: 'DELETE' });

/** Replaces the ID with a new one, which it answers; the old one stops working at once. */
export const rotate = (id: string) => call<{ id: string }>(id, '/subscriber/rotate', { method: 'POST' });

/** Adds this device's push subscription, as PushSubscription.toJSON() gives it. */
export const addTarget = (id: string, sub: PushSubscriptionJSON) =>
  call<AlertTarget>(id, '/targets', json('POST', sub));

export const deleteTarget = (id: string, target: string) =>
  call<null>(id, `/targets/${encodeURIComponent(target)}`, { method: 'DELETE' });

export const addSubscription = (id: string, s: NewSubscription) =>
  call<AlertSubscription>(id, '/subscriptions', json('POST', s));

export const changeSubscription = (id: string, sub: string, change: SubscriptionChange) =>
  call<AlertSubscription>(id, `/subscriptions/${encodeURIComponent(sub)}`, json('PATCH', change));

export const deleteSubscription = (id: string, sub: string) =>
  call<null>(id, `/subscriptions/${encodeURIComponent(sub)}`, { method: 'DELETE' });

export const watchPlan = (id: string, p: NewPlanWatch) => call<PlanWatch>(id, '/plans', json('POST', p));

export const changePlanWatch = (id: string, watch: string, change: PlanWatchChange) =>
  call<PlanWatch>(id, `/plans/${encodeURIComponent(watch)}`, json('PATCH', change));

export const deletePlanWatch = (id: string, watch: string) =>
  call<null>(id, `/plans/${encodeURIComponent(watch)}`, { method: 'DELETE' });

/** Turns on new-product alerts for a region, or null for any; for an ID that has them, changes the region. */
export const setNewProducts = (id: string, region: string | null) =>
  call<NewProductAlerts>(id, '/new-products', json('PUT', { region }));

export const deleteNewProducts = (id: string) => call<null>(id, '/new-products', { method: 'DELETE' });

/** Removes every alert, plan watches and new-product alerts included, keeping the ID and its devices. */
export const deleteAllSubscriptions = (id: string) => call<null>(id, '/subscriptions', { method: 'DELETE' });
