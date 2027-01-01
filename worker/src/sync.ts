// The routes the home server calls: the change feed it pulls targets and
// subscriptions from, and its reports back. Guarded by HOME_TOKEN.
import { sameSecret } from './crypto';
import { HttpError, bearer, json, readJSON } from './http';
import { type SubscriptionRow, eventsOf, planEventsOf, planLinesOf, priceDropMinOf } from './rows';
import { iso, now } from './time';

export const DEFAULT_PAGE = 500;
export const MAX_PAGE = 1000;
const MAX_REPORT = 1000;

function authorize(request: Request, env: Env): void {
  const expected = env.HOME_TOKEN;
  if (!expected) {
    throw new HttpError(503, 'not_configured', "Sync isn't set up yet.");
  }
  const token = bearer(request);
  if (token === null || !sameSecret(token, expected)) {
    throw new HttpError(401, 'unauthorized', 'Wrong or missing token.');
  }
}

function intParam(url: URL, name: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(400, 'invalid', `${name} must be a whole number.`);
  }
  const n = Number(raw);
  if (n < min || n > max) {
    throw new HttpError(400, 'invalid', `${name} must be from ${min} to ${max}.`);
  }
  return n;
}

interface FeedRow {
  seq: number;
  kind: 'target' | 'subscription' | 'plan' | 'new_products';
  key: string;
  t_sid: string | null;
  t_kind: string | null;
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
  s_sid: string | null;
  product: string | null;
  sku: string | null;
  region: string | null;
  restock: number | null;
  price_drop: number | null;
  price_drop_percent: number | null;
  price_below: number | null;
  sold_out: number | null;
  other_status: number | null;
  price_increase: number | null;
  date_change: number | null;
  paused: number | null;
  s_created: number | null;
  p_sid: string | null;
  p_key: string | null;
  p_name: string | null;
  p_lines: string | null;
  p_buyable: number | null;
  p_line_back: number | null;
  p_line_price_drop: number | null;
  p_paused: number | null;
  p_created: number | null;
  n_sid: string | null;
  n_region: string | null;
  n_created: number | null;
}

// Each changed row once, under its latest change, in order. A row's state is
// read in the same statement as its changes, so it is never older than the
// seq it is served under.
const FEED = `
WITH latest AS (
  SELECT kind, key, MAX(seq) AS last FROM changes WHERE seq > ?1 GROUP BY kind, key ORDER BY last LIMIT ?2
)
SELECT l.last AS seq, l.kind, l.key,
  t.sid AS t_sid, t.kind AS t_kind, t.endpoint, t.p256dh, t.auth,
  s.sid AS s_sid, s.product, s.sku, s.region, s.restock, s.price_drop, s.price_drop_percent, s.price_below,
  s.sold_out, s.other_status, s.price_increase, s.date_change, s.paused, s.created_at AS s_created,
  p.sid AS p_sid, p.key AS p_key, p.name AS p_name, p.lines AS p_lines, p.buyable AS p_buyable,
  p.line_back AS p_line_back, p.line_price_drop AS p_line_price_drop, p.paused AS p_paused,
  p.created_at AS p_created, n.sid AS n_sid, n.region AS n_region, n.created_at AS n_created
FROM latest l
LEFT JOIN targets t ON l.kind = 'target' AND t.id = l.key
LEFT JOIN subscriptions s ON l.kind = 'subscription' AND s.id = l.key
LEFT JOIN plans p ON l.kind = 'plan' AND p.id = l.key
LEFT JOIN new_products n ON l.kind = 'new_products' AND n.id = l.key
ORDER BY l.last`;

function feedEntry(r: FeedRow) {
  if (r.kind === 'target') {
    return {
      seq: r.seq,
      kind: r.kind,
      id: r.key,
      target:
        r.t_sid === null
          ? null
          : { subscriber: r.t_sid, kind: r.t_kind, endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } },
    };
  }
  if (r.kind === 'new_products') {
    return {
      seq: r.seq,
      kind: r.kind,
      id: r.key,
      new_products:
        r.n_sid === null
          ? null
          : {
              subscriber: r.n_sid,
              region: r.n_region === '' ? null : r.n_region,
              created_at: iso(r.n_created!),
            },
    };
  }
  if (r.kind === 'plan') {
    if (r.p_sid === null) {
      return { seq: r.seq, kind: r.kind, id: r.key, plan: null };
    }
    const events = { buyable: r.p_buyable!, line_back: r.p_line_back!, line_price_drop: r.p_line_price_drop! };
    return {
      seq: r.seq,
      kind: r.kind,
      id: r.key,
      plan: {
        subscriber: r.p_sid,
        key: r.p_key,
        name: r.p_name,
        lines: planLinesOf({ lines: r.p_lines! }),
        events: planEventsOf(events),
        paused: r.p_paused === 1,
        created_at: iso(r.p_created!),
      },
    };
  }
  if (r.s_sid === null) {
    return { seq: r.seq, kind: r.kind, id: r.key, subscription: null };
  }
  const row = r as unknown as SubscriptionRow;
  return {
    seq: r.seq,
    kind: r.kind,
    id: r.key,
    subscription: {
      subscriber: r.s_sid,
      product: r.product,
      sku: r.sku === '' ? null : r.sku,
      region: r.region === '' ? null : r.region,
      events: eventsOf(row),
      price_drop_min: priceDropMinOf(row),
      paused: r.paused === 1,
      created_at: iso(r.s_created!),
    },
  };
}

// GET /api/v1/sync/changes?since=N&limit=M: targets, subscriptions, plan
// watches and new-product alerts changed after seq N. A null one means it was deleted. Ask again
// with since=next while more is true. 410 means since is too old: deletions
// after it have been forgotten, so drop the copy and start again from 0.
export async function changes(request: Request, env: Env): Promise<Response> {
  authorize(request, env);
  const url = new URL(request.url);
  const since = intParam(url, 'since', 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = intParam(url, 'limit', DEFAULT_PAGE, 1, MAX_PAGE);
  const [floor, feed] = await env.DB.batch([
    env.DB.prepare('SELECT seq FROM feed_floor WHERE id = 1'),
    env.DB.prepare(FEED).bind(since, limit),
  ]);
  const floorSeq = (floor?.results[0] as { seq: number } | undefined)?.seq ?? 0;
  if (since > 0 && since < floorSeq) {
    return json({ error: 'resync', message: 'Changes since then are gone; start again from 0.', floor: floorSeq }, 410);
  }
  const rows = (feed?.results ?? []) as unknown as FeedRow[];
  const last = rows.at(-1);
  return json({
    changes: rows.map(feedEntry),
    next: last ? last.seq : since,
    more: rows.length === limit,
  });
}

// POST /api/v1/sync/reports: what the home server learned while sending.
//   dead_targets: ids the push service said are gone (404 or 410); deleted.
//   used: [{ subscriber, at }] when an alert last reached a subscriber, which
//         counts as use for expiry.
//   dead_subscriptions: ids of subscriptions to products the store has
//         dropped, whose subscribers the home server has told; deleted.
export async function reports(request: Request, env: Env): Promise<Response> {
  authorize(request, env);
  const body = await readJSON(request);
  const dead = body.dead_targets ?? [];
  const used = body.used ?? [];
  const deadSubs = body.dead_subscriptions ?? [];
  if (!Array.isArray(dead) || dead.length > MAX_REPORT || !dead.every((d) => typeof d === 'string')) {
    throw new HttpError(400, 'invalid', `dead_targets must be at most ${MAX_REPORT} ids.`);
  }
  if (!Array.isArray(deadSubs) || deadSubs.length > MAX_REPORT || !deadSubs.every((d) => typeof d === 'string')) {
    throw new HttpError(400, 'invalid', `dead_subscriptions must be at most ${MAX_REPORT} ids.`);
  }
  if (!Array.isArray(used) || used.length > MAX_REPORT) {
    throw new HttpError(400, 'invalid', `used must be at most ${MAX_REPORT} entries.`);
  }
  const t = now();
  const uses = used.map((u) => {
    const { subscriber, at } = (u ?? {}) as Record<string, unknown>;
    const ms = typeof at === 'string' ? Date.parse(at) : NaN;
    if (typeof subscriber !== 'string' || Number.isNaN(ms)) {
      throw new HttpError(400, 'invalid', 'Each of used must be { subscriber, at } with at an ISO time.');
    }
    return { subscriber, at: Math.min(Math.floor(ms / 1000), t) };
  });
  const [deleted, deletedSubs, updated] = await env.DB.batch([
    env.DB.prepare('DELETE FROM targets WHERE id IN (SELECT value FROM json_each(?)) RETURNING id').bind(
      JSON.stringify(dead),
    ),
    env.DB.prepare('DELETE FROM subscriptions WHERE id IN (SELECT value FROM json_each(?)) RETURNING id').bind(
      JSON.stringify(deadSubs),
    ),
    env.DB.prepare(
      `UPDATE subscribers SET last_used_at = MAX(last_used_at, u.at)
       FROM (SELECT json_extract(value, '$.subscriber') AS sid, json_extract(value, '$.at') AS at FROM json_each(?)) AS u
       WHERE subscribers.sid = u.sid`,
    ).bind(JSON.stringify(uses)),
  ]);
  // meta.changes would count the feed's trigger rows too, so deletions are counted by what they return.
  return json({
    deleted_targets: deleted?.results.length ?? 0,
    deleted_subscriptions: deletedSubs?.results.length ?? 0,
    used: updated?.meta.changes ?? 0,
    at: iso(t),
  });
}
