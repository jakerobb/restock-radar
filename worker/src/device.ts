// The routes a device calls, with its subscriber ID as a bearer token.
import { hmac, newKey, newSubscriberID, sha256 } from './crypto';
import { HttpError, bearer, json, noContent, readJSON } from './http';
import { ipBucket } from './ip';
import {
  type NewProductsRow,
  type PlanRow,
  type SubscriptionRow,
  type TargetRow,
  newProductsJSON,
  planEventsOf,
  planJSON,
  subscriptionJSON,
  targetJSON,
} from './rows';
import { DAY, now } from './time';
import { verifyTurnstile } from './turnstile';
import {
  isSubscriberID,
  parseEvents,
  parseNewProducts,
  parsePlan,
  parsePlanEvents,
  parsePriceDropMin,
  parseSubscription,
  parseTarget,
} from './validate';

export const MAX_TARGETS = 10;
export const MAX_SUBSCRIPTIONS = 100;
// As many plans as a device keeps.
export const MAX_PLANS = 20;
export const REGISTRATIONS_PER_HOUR = 5;

interface Subscriber {
  sid: string;
}

function presentedID(request: Request): string {
  const id = bearer(request);
  if (id === null) {
    throw new HttpError(401, 'no_id', 'Send the subscriber ID as a bearer token.');
  }
  if (!isSubscriberID(id)) {
    throw new HttpError(401, 'invalid_id', "That isn't a subscriber ID.");
  }
  return id;
}

// authenticate finds the subscriber the request's ID belongs to, and notes
// that it was used (at most once a day, to keep writes down).
async function authenticate(request: Request, env: Env, ctx: ExecutionContext): Promise<Subscriber> {
  const hash = await sha256(presentedID(request));
  const row = await env.DB.prepare('SELECT sid, last_used_at FROM subscribers WHERE id_hash = ?')
    .bind(hash)
    .first<{ sid: string; last_used_at: number }>();
  if (!row) {
    throw new HttpError(401, 'unknown_id', 'No subscriber has that ID. Register it first.');
  }
  const t = now();
  if (row.last_used_at < t - DAY) {
    ctx.waitUntil(env.DB.prepare('UPDATE subscribers SET last_used_at = ? WHERE sid = ?').bind(t, row.sid).run());
  }
  return { sid: row.sid };
}

// POST /api/v1/subscriber: register the ID the device made. Registering one
// that exists already is not an error. A new one needs a Turnstile token, and
// each address may register only a few an hour.
export async function register(request: Request, env: Env): Promise<Response> {
  const id = presentedID(request);
  const hash = await sha256(id);
  const existing = await env.DB.prepare('SELECT 1 FROM subscribers WHERE id_hash = ?').bind(hash).first();
  if (existing) {
    return json({ created: false });
  }

  const secret = env.TURNSTILE_SECRET;
  if (!secret) {
    throw new HttpError(503, 'not_configured', "Registering isn't set up yet.");
  }
  const body = await readJSON(request);
  const ip = request.headers.get('CF-Connecting-IP');
  const hour = Math.floor(now() / 3600);
  const ipKey = await hmac(secret, ipBucket(ip ?? 'unknown'));
  const count = await env.DB.prepare('SELECT count FROM registrations WHERE ip_key = ? AND hour = ?')
    .bind(ipKey, hour)
    .first<number>('count');
  if ((count ?? 0) >= REGISTRATIONS_PER_HOUR) {
    throw new HttpError(429, 'too_many_registrations', 'Too many new IDs from this address; try again later.');
  }
  await verifyTurnstile(secret, body.turnstile, ip);

  const t = now();
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO subscribers (sid, id_hash, created_at, last_used_at) VALUES (?, ?, ?, ?) ON CONFLICT (id_hash) DO NOTHING',
    ).bind(newKey(), hash, t, t),
    env.DB.prepare(
      'INSERT INTO registrations (ip_key, hour, count) VALUES (?, ?, 1) ON CONFLICT (ip_key, hour) DO UPDATE SET count = count + 1',
    ).bind(ipKey, hour),
  ]);
  const created = (inserted?.meta.changes ?? 0) > 0;
  return json({ created }, created ? 201 : 200);
}

// GET /api/v1/subscriber: what is stored for the ID.
export async function read(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const [sub, targets, subscriptions, plans, newProducts] = await env.DB.batch([
    env.DB.prepare('SELECT created_at FROM subscribers WHERE sid = ?').bind(sid),
    env.DB.prepare('SELECT * FROM targets WHERE sid = ? ORDER BY created_at, id').bind(sid),
    env.DB.prepare('SELECT * FROM subscriptions WHERE sid = ? ORDER BY created_at, id').bind(sid),
    env.DB.prepare('SELECT * FROM plans WHERE sid = ? ORDER BY created_at, id').bind(sid),
    env.DB.prepare('SELECT * FROM new_products WHERE sid = ?').bind(sid),
  ]);
  const np = newProducts?.results[0] as NewProductsRow | undefined;
  const createdAt = (sub?.results[0] as { created_at: number } | undefined)?.created_at ?? now();
  return json({
    created_at: new Date(createdAt * 1000).toISOString(),
    limits: { targets: MAX_TARGETS, subscriptions: MAX_SUBSCRIPTIONS, plans: MAX_PLANS },
    targets: ((targets?.results ?? []) as unknown as TargetRow[]).map(targetJSON),
    subscriptions: ((subscriptions?.results ?? []) as unknown as SubscriptionRow[]).map(subscriptionJSON),
    plans: ((plans?.results ?? []) as unknown as PlanRow[]).map(planJSON),
    new_products: np ? newProductsJSON(np) : null,
  });
}

// DELETE /api/v1/subscriber: delete the ID and everything stored for it.
export async function remove(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  await env.DB.prepare('DELETE FROM subscribers WHERE sid = ?').bind(sid).run();
  return noContent();
}

// POST /api/v1/subscriber/rotate: replace the ID with a new one, for a
// recovery link shared by mistake. The old ID stops working at once. Its
// targets and subscriptions stay as they are, so the home server sees no
// change.
export async function rotate(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const id = newSubscriberID();
  await env.DB.prepare('UPDATE subscribers SET id_hash = ?, last_used_at = ? WHERE sid = ?')
    .bind(await sha256(id), now(), sid)
    .run();
  return json({ id });
}

// POST /api/v1/targets: add this device's web push subscription, or update its
// keys. An endpoint belongs to one ID: adding it to another moves it there.
export async function addTarget(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const t = parseTarget(await readJSON(request));
  const [, found] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO targets (id, sid, kind, endpoint, p256dh, auth, created_at)
       SELECT ?1, ?2, 'webpush', ?3, ?4, ?5, ?6
       WHERE (SELECT COUNT(*) FROM targets WHERE sid = ?2) < ?7
          OR EXISTS (SELECT 1 FROM targets WHERE sid = ?2 AND endpoint = ?3)
       ON CONFLICT (endpoint) DO UPDATE SET sid = excluded.sid, p256dh = excluded.p256dh, auth = excluded.auth`,
    ).bind(newKey(), sid, t.endpoint, t.p256dh, t.auth, now(), MAX_TARGETS),
    env.DB.prepare('SELECT * FROM targets WHERE sid = ? AND endpoint = ?').bind(sid, t.endpoint),
  ]);
  const row = found?.results[0] as TargetRow | undefined;
  if (!row) {
    throw new HttpError(409, 'target_limit', `An ID can have at most ${MAX_TARGETS} devices. Remove one first.`);
  }
  return json(targetJSON(row));
}

// DELETE /api/v1/targets/{id}
export async function removeTarget(request: Request, env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const res = await env.DB.prepare('DELETE FROM targets WHERE id = ? AND sid = ? RETURNING id').bind(id, sid).run();
  if (res.results.length === 0) {
    throw new HttpError(404, 'not_found', 'No such device.');
  }
  return noContent();
}

function bit(b: boolean): number {
  return b ? 1 : 0;
}

// POST /api/v1/subscriptions: subscribe to a product or variant, in a region
// or any. Subscribing again to the same thing replaces its settings.
export async function addSubscription(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const s = parseSubscription(await readJSON(request));
  const sku = s.sku ?? '';
  const region = s.region ?? '';
  const pct = s.price_drop_min && 'percent' in s.price_drop_min ? s.price_drop_min.percent : null;
  const below = s.price_drop_min && 'below' in s.price_drop_min ? s.price_drop_min.below : null;
  const e = s.events;
  const t = now();
  const settings = [
    bit(e.restock),
    bit(e.price_drop),
    pct,
    below,
    bit(e.sold_out),
    bit(e.other_status),
    bit(e.price_increase),
    bit(s.paused),
    bit(e.date_change),
  ];
  const [, inserted, found] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE subscriptions SET restock = ?1, price_drop = ?2, price_drop_percent = ?3, price_below = ?4,
         sold_out = ?5, other_status = ?6, price_increase = ?7, paused = ?8, date_change = ?9, updated_at = ?10
       WHERE sid = ?11 AND product = ?12 AND sku = ?13 AND region = ?14`,
    ).bind(...settings, t, sid, s.product, sku, region),
    env.DB.prepare(
      `INSERT INTO subscriptions (restock, price_drop, price_drop_percent, price_below, sold_out, other_status,
         price_increase, paused, date_change, created_at, updated_at, sid, product, sku, region, id)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11, ?12, ?13, ?14, ?15
       WHERE (SELECT COUNT(*) FROM subscriptions WHERE sid = ?11) < ?16
         AND NOT EXISTS (SELECT 1 FROM subscriptions WHERE sid = ?11 AND product = ?12 AND sku = ?13 AND region = ?14)`,
    ).bind(...settings, t, sid, s.product, sku, region, newKey(), MAX_SUBSCRIPTIONS),
    env.DB.prepare('SELECT * FROM subscriptions WHERE sid = ? AND product = ? AND sku = ? AND region = ?').bind(
      sid,
      s.product,
      sku,
      region,
    ),
  ]);
  const row = found?.results[0] as SubscriptionRow | undefined;
  if (!row) {
    throw new HttpError(
      409,
      'subscription_limit',
      `An ID can have at most ${MAX_SUBSCRIPTIONS} subscriptions. Remove some first.`,
    );
  }
  // meta.changes counts the feed's trigger row too, but is 0 when nothing was inserted.
  return json(subscriptionJSON(row), (inserted?.meta.changes ?? 0) > 0 ? 201 : 200);
}

// PATCH /api/v1/subscriptions/{id}: change its events, its price drop minimum,
// or pause it. What it is subscribed to can't change.
export async function updateSubscription(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  id: string,
): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const body = await readJSON(request);
  const row = await env.DB.prepare('SELECT * FROM subscriptions WHERE id = ? AND sid = ?')
    .bind(id, sid)
    .first<SubscriptionRow>();
  if (!row) {
    throw new HttpError(404, 'not_found', 'No such subscription.');
  }
  const current = subscriptionJSON(row);
  const events = parseEvents(body.events, current.events);
  const min =
    'price_drop_min' in body ? parsePriceDropMin(body.price_drop_min, current.region) : current.price_drop_min;
  if (body.paused !== undefined && typeof body.paused !== 'boolean') {
    throw new HttpError(400, 'invalid', 'paused must be true or false.');
  }
  const paused = typeof body.paused === 'boolean' ? body.paused : current.paused;
  const updated = await env.DB.prepare(
    `UPDATE subscriptions SET restock = ?, price_drop = ?, price_drop_percent = ?, price_below = ?, sold_out = ?,
       other_status = ?, price_increase = ?, date_change = ?, paused = ?, updated_at = ?
     WHERE id = ? AND sid = ? RETURNING *`,
  )
    .bind(
      bit(events.restock),
      bit(events.price_drop),
      min && 'percent' in min ? min.percent : null,
      min && 'below' in min ? min.below : null,
      bit(events.sold_out),
      bit(events.other_status),
      bit(events.price_increase),
      bit(events.date_change),
      bit(paused),
      now(),
      id,
      sid,
    )
    .first<SubscriptionRow>();
  if (!updated) {
    throw new HttpError(404, 'not_found', 'No such subscription.');
  }
  return json(subscriptionJSON(updated));
}

// DELETE /api/v1/subscriptions/{id}
export async function removeSubscription(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  id: string,
): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const res = await env.DB.prepare('DELETE FROM subscriptions WHERE id = ? AND sid = ? RETURNING id')
    .bind(id, sid)
    .run();
  if (res.results.length === 0) {
    throw new HttpError(404, 'not_found', 'No such subscription.');
  }
  return noContent();
}

// DELETE /api/v1/subscriptions: remove every alert, plan watches and
// new-product alerts included, keeping the ID and devices.
export async function removeAllSubscriptions(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM subscriptions WHERE sid = ?').bind(sid),
    env.DB.prepare('DELETE FROM plans WHERE sid = ?').bind(sid),
    env.DB.prepare('DELETE FROM new_products WHERE sid = ?').bind(sid),
  ]);
  return noContent();
}

// POST /api/v1/plans: watch a plan, or update the watch for the plan with
// this key (its lines, name, events and paused), as the device sends it again
// whenever the plan changes.
export async function addPlan(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const p = parsePlan(await readJSON(request));
  const t = now();
  const e = p.events;
  const fields = [
    p.name,
    JSON.stringify(p.lines),
    bit(e.buyable),
    bit(e.line_back),
    bit(e.line_price_drop),
    bit(p.paused),
  ];
  const [, inserted, found] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE plans SET name = ?1, lines = ?2, buyable = ?3, line_back = ?4, line_price_drop = ?5, paused = ?6, updated_at = ?7
       WHERE sid = ?8 AND key = ?9`,
    ).bind(...fields, t, sid, p.key),
    env.DB.prepare(
      `INSERT INTO plans (name, lines, buyable, line_back, line_price_drop, paused, created_at, updated_at, sid, key, id)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?9, ?10
       WHERE (SELECT COUNT(*) FROM plans WHERE sid = ?8) < ?11
         AND NOT EXISTS (SELECT 1 FROM plans WHERE sid = ?8 AND key = ?9)`,
    ).bind(...fields, t, sid, p.key, newKey(), MAX_PLANS),
    env.DB.prepare('SELECT * FROM plans WHERE sid = ? AND key = ?').bind(sid, p.key),
  ]);
  const row = found?.results[0] as PlanRow | undefined;
  if (!row) {
    throw new HttpError(409, 'plan_limit', `An ID can watch at most ${MAX_PLANS} plans. Remove one first.`);
  }
  return json(planJSON(row), (inserted?.meta.changes ?? 0) > 0 ? 201 : 200);
}

// PATCH /api/v1/plans/{id}: change its events, or pause it. Its lines and name
// change by sending the plan again.
export async function updatePlan(request: Request, env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const body = await readJSON(request);
  const row = await env.DB.prepare('SELECT * FROM plans WHERE id = ? AND sid = ?').bind(id, sid).first<PlanRow>();
  if (!row) {
    throw new HttpError(404, 'not_found', 'No such plan watch.');
  }
  const events = parsePlanEvents(body.events, planEventsOf(row));
  if (body.paused !== undefined && typeof body.paused !== 'boolean') {
    throw new HttpError(400, 'invalid', 'paused must be true or false.');
  }
  const paused = typeof body.paused === 'boolean' ? body.paused : row.paused === 1;
  const updated = await env.DB.prepare(
    `UPDATE plans SET buyable = ?, line_back = ?, line_price_drop = ?, paused = ?, updated_at = ?
     WHERE id = ? AND sid = ? RETURNING *`,
  )
    .bind(bit(events.buyable), bit(events.line_back), bit(events.line_price_drop), bit(paused), now(), id, sid)
    .first<PlanRow>();
  if (!updated) {
    throw new HttpError(404, 'not_found', 'No such plan watch.');
  }
  return json(planJSON(updated));
}

// DELETE /api/v1/plans/{id}
export async function removePlan(request: Request, env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const res = await env.DB.prepare('DELETE FROM plans WHERE id = ? AND sid = ? RETURNING id').bind(id, sid).run();
  if (res.results.length === 0) {
    throw new HttpError(404, 'not_found', 'No such plan watch.');
  }
  return noContent();
}

// PUT /api/v1/new-products: turn on alerts for new products, in a region or
// any, or change the region of those that are on. An ID has one.
export async function setNewProducts(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const n = parseNewProducts(await readJSON(request));
  const t = now();
  const [existing, , found] = await env.DB.batch([
    env.DB.prepare('SELECT 1 FROM new_products WHERE sid = ?').bind(sid),
    env.DB.prepare(
      `INSERT INTO new_products (id, sid, region, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)
       ON CONFLICT (sid) DO UPDATE SET region = excluded.region, updated_at = excluded.updated_at`,
    ).bind(newKey(), sid, n.region ?? '', t),
    env.DB.prepare('SELECT * FROM new_products WHERE sid = ?').bind(sid),
  ]);
  const row = found?.results[0] as NewProductsRow;
  return json(newProductsJSON(row), (existing?.results.length ?? 0) > 0 ? 200 : 201);
}

// DELETE /api/v1/new-products: turn them off.
export async function removeNewProducts(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { sid } = await authenticate(request, env, ctx);
  const res = await env.DB.prepare('DELETE FROM new_products WHERE sid = ? RETURNING id').bind(sid).run();
  if (res.results.length === 0) {
    throw new HttpError(404, 'not_found', "New-product alerts aren't on.");
  }
  return noContent();
}
