import type { Derived, HistoryResponse, Port, Product, ProductsResponse, StatusResponse, Variant } from '../api/types';

export function variant(overrides: Partial<Variant> = {}): Variant {
  return {
    id: 'v1',
    num: 1,
    sku: 'SKU-1',
    title: 'Black',
    status: 'Available',
    price_cents: 10900,
    regular_price_cents: null,
    price_with_surcharges_cents: null,
    surcharge_types: [],
    currency: 'USD',
    last_checked: new Date().toISOString(),
    last_changed: new Date().toISOString(),
    first_seen: new Date().toISOString(),
    ...overrides,
  };
}

export function product(overrides: Partial<Product> = {}): Product {
  return {
    region: 'us',
    id: 'p1',
    slug: 'widget',
    title: 'Widget',
    type: '',
    category: '',
    tags: [],
    collection: '',
    short_title: '',
    group: '',
    url: 'https://store.example/us/en/products/widget',
    techspecs_url: 'https://techspecs.ui.com/unifi/switching/widget',
    variants: [variant()],
    ...overrides,
  };
}

export function productsResponse(overrides: Partial<ProductsResponse> = {}): ProductsResponse {
  return { last_sync: new Date().toISOString(), regions: ['us'], products: [product()], pending: [], ...overrides };
}

export function historyResponse(overrides: Partial<HistoryResponse> = {}): HistoryResponse {
  const until = Date.now();
  return {
    since: new Date(until - 30 * 86_400_000).toISOString(),
    until: new Date(until).toISOString(),
    variants: [],
    ...overrides,
  };
}

export function port(overrides: Partial<Port> = {}): Port {
  return {
    label: '1 GbE RJ45',
    media: 'rj45',
    role: 'data',
    count: 8,
    max_speed_mbps: 1000,
    speeds_mbps: [1000, 100],
    poe_class: '',
    poe_direction: '',
    ...overrides,
  };
}

/** A product's derived specs with nothing known, unless the overrides say so. */
export function derived(overrides: Partial<Derived> = {}): Derived {
  return {
    region: 'us',
    product_id: 'p1',
    slug: 'widget',
    title: 'Widget',
    category: 'switching-professional',
    version: 1,
    derived_at: new Date().toISOString(),
    ports: [],
    poe_budget: [],
    poe_max_class: '',
    radios: [],
    power: [],
    metrics: [],
    rack: { mountable: false, units: 0, full_depth: false },
    dims: { min_mm: 0, mid_mm: 0, max_mm: 0 },
    known: { ports: false, poe: false, radios: false, rack: false, dims: false },
    issues: [],
    overridden: { ports: false, poe_budget: false, radios: false, rack: false, dims: false, metrics: [] },
    ...overrides,
  };
}

/** What the browser has stored for the plan being edited: `lines` as the texts kept, or its `hosting`, `powering` or `name`. */
export function stored(
  part: 'lines' | 'hosting' | 'powering' | 'name' | 'devices' | 'keepDays' | 'ispMbps' | 'ispPort' | 'plugs',
): unknown {
  const raw = JSON.parse(localStorage.getItem('restock-radar.plans')!) as {
    active: string;
    plans: {
      id: string;
      name: string;
      lines: string[];
      hosting: unknown;
      powering: unknown;
      devices?: unknown;
      keepDays?: unknown;
      ispMbps?: unknown;
      ispPort?: unknown;
      plugs?: unknown;
    }[];
  };
  return raw.plans.find((p) => p.id === raw.active)![part];
}

/** What GET /v1/status says: a small US-only catalog with two categories, neither pinned. */
export const statusResponse = (overrides: Partial<StatusResponse> = {}): StatusResponse => ({
  now: '2026-11-15T12:00:00Z',
  products: 42,
  variants: 60,
  last_sync: '2026-11-15T11:50:00Z',
  oldest_check: '2026-11-15T09:00:00Z',
  last_poll: null,
  regions: { us: 42 },
  by_region: [],
  categories: [
    { region: 'us', id: 'switching-enterprise', products: 30, pinned: false },
    { region: 'us', id: 'cameras', products: 12, pinned: false },
  ],
  uncategorized: 0,
  specs: { with: 10, without: 32, not_checked: 30 },
  techspecs_url: { with: 40, without: 2, not_checked: 0 },
  never_detailed: 5,
  variants_by_status: { Available: 50, SoldOut: 10 },
  watched_from_config: 3,
  watched_from_ui: 1,
  pending_items: 0,
  events_24h: 4,
  events_7d: 20,
  pending_events: 0,
  latest_event: null,
  db_bytes: 2048,
  ...overrides,
});
