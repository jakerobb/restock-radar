// The daily Cron Trigger's work.
import { DAY, now } from './time';

// An ID with no devices left and no use for this long is deleted. Its owner
// can't be told first, but nothing would reach them anyway.
export const EXPIRE_AFTER = 90 * DAY;
// How long the change feed remembers a deletion. A home server that hasn't
// pulled for longer starts again from 0.
export const FORGET_DELETIONS_AFTER = 30 * DAY;

const GONE = `((c.kind = 'target' AND NOT EXISTS (SELECT 1 FROM targets WHERE id = c.key))
  OR (c.kind = 'subscription' AND NOT EXISTS (SELECT 1 FROM subscriptions WHERE id = c.key))
  OR (c.kind = 'plan' AND NOT EXISTS (SELECT 1 FROM plans WHERE id = c.key))
  OR (c.kind = 'new_products' AND NOT EXISTS (SELECT 1 FROM new_products WHERE id = c.key)))`;

export async function maintain(env: Env, at = now()): Promise<Record<string, number>> {
  const forget = at - FORGET_DELETIONS_AFTER;
  const results = await env.DB.batch([
    // Expire IDs; their targets and subscriptions go too, into the feed.
    env.DB.prepare(
      `DELETE FROM subscribers WHERE last_used_at < ?
         AND NOT EXISTS (SELECT 1 FROM targets WHERE targets.sid = subscribers.sid) RETURNING sid`,
    ).bind(at - EXPIRE_AFTER),
    // Only each row's latest change matters to the feed.
    env.DB.prepare('DELETE FROM changes WHERE seq NOT IN (SELECT MAX(seq) FROM changes GROUP BY kind, key)'),
    // Forget old deletions, raising the floor past them first.
    env.DB.prepare(
      `UPDATE feed_floor SET seq = MAX(seq, (SELECT COALESCE(MAX(c.seq), 0) FROM changes c WHERE c.at < ?1 AND ${GONE}))
       WHERE id = 1`,
    ).bind(forget),
    env.DB.prepare(`DELETE FROM changes AS c WHERE c.at < ? AND ${GONE}`).bind(forget),
    env.DB.prepare('DELETE FROM registrations WHERE hour < ?').bind(Math.floor(at / 3600) - 1),
  ]);
  // The expiry's meta.changes would count its cascades and their feed rows.
  const [, compacted, , forgotten, registrations] = results.map((r) => r.meta.changes ?? 0);
  return {
    expired: results[0]?.results.length ?? 0,
    compacted: compacted ?? 0,
    forgotten: forgotten ?? 0,
    registrations: registrations ?? 0,
  };
}
