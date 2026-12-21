// Rows as D1 returns them, and as the API shows them.
import type { Events, PlanEvents, PlanLine, PriceDropMin } from './validate';
import { iso } from './time';

export interface SubscriptionRow {
  id: string;
  sid: string;
  product: string;
  sku: string;
  region: string;
  restock: number;
  price_drop: number;
  price_drop_percent: number | null;
  price_below: number | null;
  sold_out: number;
  other_status: number;
  price_increase: number;
  date_change: number;
  paused: number;
  created_at: number;
  updated_at: number;
}

export interface TargetRow {
  id: string;
  sid: string;
  kind: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: number;
}

export function eventsOf(row: SubscriptionRow): Events {
  return {
    restock: row.restock === 1,
    price_drop: row.price_drop === 1,
    sold_out: row.sold_out === 1,
    other_status: row.other_status === 1,
    price_increase: row.price_increase === 1,
    date_change: row.date_change === 1,
  };
}

export function priceDropMinOf(row: SubscriptionRow): PriceDropMin {
  if (row.price_drop_percent !== null) {
    return { percent: row.price_drop_percent };
  }
  if (row.price_below !== null) {
    return { below: row.price_below };
  }
  return null;
}

export interface Subscription {
  id: string;
  product: string;
  sku: string | null;
  region: string | null;
  events: Events;
  price_drop_min: PriceDropMin;
  paused: boolean;
  created_at: string;
  updated_at: string;
}

export function subscriptionJSON(row: SubscriptionRow): Subscription {
  return {
    id: row.id,
    product: row.product,
    sku: row.sku === '' ? null : row.sku,
    region: row.region === '' ? null : row.region,
    events: eventsOf(row),
    price_drop_min: priceDropMinOf(row),
    paused: row.paused === 1,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

// A target as its own device sees it: not its keys, which the device has.
export function targetJSON(row: TargetRow) {
  return { id: row.id, kind: row.kind, endpoint: row.endpoint, created_at: iso(row.created_at) };
}

export interface PlanRow {
  id: string;
  sid: string;
  key: string;
  name: string;
  lines: string;
  buyable: number;
  line_back: number;
  line_price_drop: number;
  paused: number;
  created_at: number;
  updated_at: number;
}

export function planEventsOf(row: Pick<PlanRow, 'buyable' | 'line_back' | 'line_price_drop'>): PlanEvents {
  return { buyable: row.buyable === 1, line_back: row.line_back === 1, line_price_drop: row.line_price_drop === 1 };
}

export function planLinesOf(row: Pick<PlanRow, 'lines'>): PlanLine[] {
  return JSON.parse(row.lines) as PlanLine[];
}

export function planJSON(row: PlanRow) {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    lines: planLinesOf(row),
    events: planEventsOf(row),
    paused: row.paused === 1,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

export interface NewProductsRow {
  id: string;
  sid: string;
  region: string;
  created_at: number;
  updated_at: number;
}

export function newProductsJSON(row: NewProductsRow) {
  return {
    id: row.id,
    region: row.region === '' ? null : row.region,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}
