package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// The push sender's tables (see internal/push): a copy of the subscriber
// service's delivery targets and subscriptions, kept by its change feed; price
// events held for grouping; the outbox, one row per alert per target; and what
// is still to be reported back to the subscriber service.
//
// Subscribers are known only by the service's own key for them (subscriber), never
// by their ID.

// PushTarget is a web push subscription, where alerts for one subscriber go.
type PushTarget struct {
	ID         string
	Subscriber string
	Endpoint   string
	// P256dh and Auth are the browser's keys, base64url, as the Push API gives them.
	P256dh string
	Auth   string
}

// PushSubscription is what one subscriber wants to hear about a product.
type PushSubscription struct {
	ID         string
	Subscriber string
	// Product is the product's id, the same in every region.
	Product string
	// SKU is one variant's; empty for all of them.
	SKU string
	// Region is a region id; empty for any.
	Region        string
	Restock       bool
	PriceDrop     bool
	SoldOut       bool
	OtherStatus   bool
	PriceIncrease bool
	// DateChange is a restock or pre-order launch date set or moved.
	DateChange bool
	// PriceDropPercent and PriceDropBelow are the optional minimum for a price
	// drop: at least this many percent, or to at most this price (minor units of
	// the region's currency). At most one is set.
	PriceDropPercent *float64
	PriceDropBelow   *int64
	Paused           bool
	// CreatedAt is when the subscriber made it; zero if the service didn't say.
	CreatedAt time.Time
}

// PushChange is one entry of the subscriber service's change feed: a target or
// subscription as it is now, or nil for one that was deleted.
type PushChange struct {
	Seq          int64
	ID           string
	Target       *PushTarget
	Subscription *PushSubscription
	Plan         *PushPlan
	NewProducts  *PushNewProducts
	// Kind is "target", "subscription", "plan" or "new_products".
	Kind string
}

const (
	PushChangeTarget       = "target"
	PushChangeSubscription = "subscription"
	PushChangePlan         = "plan"
	PushChangeNewProducts  = "new_products"
)

// PushMessage is one alert for one subscriber; it goes to each of their targets.
type PushMessage struct {
	Subscriber string
	// Payload is what the service worker receives, before encryption.
	Payload string
	// Topic replaces an undelivered alert with the same topic, both in the
	// outbox and at the push service.
	Topic string
	// Urgency is the web push Urgency: "high" or "normal".
	Urgency   string
	ExpiresAt time.Time
	// Events are the events it is about, so a dropped alert can be traced.
	Events []int64
}

// PushHeld is a price event held for a subscriber, to be sent with any others
// that land within the grouping window.
type PushHeld struct {
	Subscriber string
	EventID    int64
	// Subscriptions are the keys of the subscriber's subscriptions it matched.
	Subscriptions []string
}

// PushDelivery is one alert waiting to go to one target.
type PushDelivery struct {
	ID        int64
	Target    PushTarget
	Payload   string
	Topic     string
	Urgency   string
	ExpiresAt time.Time
	Attempts  int
	Events    []int64
	QueuedAt  time.Time
}

// PushUse is when an alert last reached a subscriber.
type PushUse struct {
	Subscriber string
	At         time.Time
}

// PushReports is what the subscriber service hasn't been told yet: targets the
// push service said are gone, when alerts last reached each subscriber, and
// subscriptions to products the store has dropped, to be deleted.
type PushReports struct {
	DeadTargets       []string
	Used              []PushUse
	DeadSubscriptions []string
}

func (r PushReports) Empty() bool {
	return len(r.DeadTargets) == 0 && len(r.Used) == 0 && len(r.DeadSubscriptions) == 0
}

// PushStats are counts for the metrics endpoint.
type PushStats struct {
	Targets       int
	Subscriptions int
	Held          int
	Outbox        int
}

// PushState returns the change feed's last sequence number and the last event
// matched against subscriptions. The first call starts matching after the
// newest event there is, so turning the sender on doesn't send the history.
func (s *Store) PushState(ctx context.Context) (feedSeq, eventID int64, err error) {
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO push_state (id, feed_seq, event_id)
		SELECT 1, 0, COALESCE((SELECT MAX(id) FROM events), 0)
		WHERE NOT EXISTS (SELECT 1 FROM push_state)`); err != nil {
		return 0, 0, err
	}
	err = s.db.QueryRowContext(ctx, `SELECT feed_seq, event_id FROM push_state WHERE id = 1`).Scan(&feedSeq, &eventID)
	return feedSeq, eventID, err
}

func upsertPushTarget(ctx context.Context, tx *sql.Tx, t PushTarget) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO push_targets (id, subscriber, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET subscriber = excluded.subscriber, endpoint = excluded.endpoint,
			p256dh = excluded.p256dh, auth = excluded.auth`,
		t.ID, t.Subscriber, t.Endpoint, t.P256dh, t.Auth)
	return err
}

func upsertPushSubscription(ctx context.Context, tx *sql.Tx, p PushSubscription) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO push_subscriptions (id, subscriber, product, sku, region, restock, price_drop, price_drop_percent,
			price_drop_below, sold_out, other_status, price_increase, date_change, paused, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET subscriber = excluded.subscriber, product = excluded.product, sku = excluded.sku,
			region = excluded.region, restock = excluded.restock, price_drop = excluded.price_drop,
			price_drop_percent = excluded.price_drop_percent, price_drop_below = excluded.price_drop_below,
			sold_out = excluded.sold_out, other_status = excluded.other_status,
			price_increase = excluded.price_increase, date_change = excluded.date_change, paused = excluded.paused,
			created_at = `+keepCreated("push_subscriptions"),
		p.ID, p.Subscriber, p.Product, p.SKU, p.Region, p.Restock, p.PriceDrop, p.PriceDropPercent,
		p.PriceDropBelow, p.SoldOut, p.OtherStatus, p.PriceIncrease, p.DateChange, p.Paused, tsOrEmpty(p.CreatedAt))
	return err
}

// ApplyPushChanges applies a page of the change feed and records next as the
// sequence number to ask from, in one transaction.
func (s *Store) ApplyPushChanges(ctx context.Context, changes []PushChange, next int64) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		for _, c := range changes {
			var err error
			switch {
			case c.Kind == PushChangeTarget && c.Target != nil:
				err = upsertPushTarget(ctx, tx, *c.Target)
			case c.Kind == PushChangeTarget:
				_, err = tx.ExecContext(ctx, `DELETE FROM push_targets WHERE id = ?`, c.ID)
			case c.Kind == PushChangeSubscription && c.Subscription != nil:
				err = upsertPushSubscription(ctx, tx, *c.Subscription)
			case c.Kind == PushChangeSubscription:
				_, err = tx.ExecContext(ctx, `DELETE FROM push_subscriptions WHERE id = ?`, c.ID)
			case c.Kind == PushChangePlan && c.Plan != nil:
				err = upsertPushPlan(ctx, tx, *c.Plan)
			case c.Kind == PushChangePlan:
				err = deletePushPlan(ctx, tx, c.ID)
			case c.Kind == PushChangeNewProducts && c.NewProducts != nil:
				err = upsertPushNewProducts(ctx, tx, *c.NewProducts)
			case c.Kind == PushChangeNewProducts:
				_, err = tx.ExecContext(ctx, `DELETE FROM push_new_products WHERE id = ?`, c.ID)
			default:
				err = fmt.Errorf("unknown change kind %q", c.Kind)
			}
			if err != nil {
				return fmt.Errorf("applying change %d: %w", c.Seq, err)
			}
		}
		if err := pruneDropped(ctx, tx); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE push_state SET feed_seq = ? WHERE id = 1`, next)
		return err
	})
}

// ReplacePushCopy makes the copy exactly targets, subs, plans and news (new-product
// alerts), as a full read of the feed gave them, and records next. Targets that
// stay keep their outbox.
func (s *Store) ReplacePushCopy(ctx context.Context, targets []PushTarget, subs []PushSubscription, plans []PushPlan, news []PushNewProducts, next int64) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		ids := make([]string, len(targets))
		for i, t := range targets {
			ids[i] = t.ID
			if err := upsertPushTarget(ctx, tx, t); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM push_targets WHERE id NOT IN (SELECT value FROM json_each(?))`, jsonArray(ids)); err != nil {
			return err
		}
		ids = make([]string, len(subs))
		for i, p := range subs {
			ids[i] = p.ID
			if err := upsertPushSubscription(ctx, tx, p); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM push_subscriptions WHERE id NOT IN (SELECT value FROM json_each(?))`, jsonArray(ids)); err != nil {
			return err
		}
		ids = make([]string, len(plans))
		for i, p := range plans {
			ids[i] = p.ID
			if err := upsertPushPlan(ctx, tx, p); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM push_plans WHERE id NOT IN (SELECT value FROM json_each(?))`, jsonArray(ids)); err != nil {
			return err
		}
		ids = make([]string, len(news))
		for i, n := range news {
			ids[i] = n.ID
			if err := upsertPushNewProducts(ctx, tx, n); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM push_new_products WHERE id NOT IN (SELECT value FROM json_each(?))`, jsonArray(ids)); err != nil {
			return err
		}
		if err := pruneDropped(ctx, tx); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE push_state SET feed_seq = ? WHERE id = 1`, next)
		return err
	})
}

// PushSubscriptionsFor lists the subscriptions, paused ones included, that name
// the product in region with the variant's SKU: those for the product, for the
// variant, and for any region.
func (s *Store) PushSubscriptionsFor(ctx context.Context, product, sku, region string) ([]PushSubscription, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, subscriber, product, sku, region, restock, price_drop, price_drop_percent, price_drop_below,
			sold_out, other_status, price_increase, date_change, paused
		FROM push_subscriptions
		WHERE product = ? AND (sku = '' OR sku = ?) AND (region = '' OR region = ?)
		ORDER BY subscriber, id`, product, sku, region)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []PushSubscription
	for rows.Next() {
		var p PushSubscription
		if err := rows.Scan(&p.ID, &p.Subscriber, &p.Product, &p.SKU, &p.Region, &p.Restock, &p.PriceDrop,
			&p.PriceDropPercent, &p.PriceDropBelow, &p.SoldOut, &p.OtherStatus, &p.PriceIncrease, &p.DateChange, &p.Paused); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// queuePushMessage puts m in the outbox once for each of its subscriber's
// targets, replacing anything there for the same target and topic.
func queuePushMessage(ctx context.Context, tx *sql.Tx, m PushMessage, now time.Time) error {
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM push_outbox WHERE topic = ? AND target_id IN (SELECT id FROM push_targets WHERE subscriber = ?)`,
		m.Topic, m.Subscriber); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO push_outbox (target_id, payload, topic, urgency, expires_at, next_at, created_at, events)
		SELECT id, ?, ?, ?, ?, ?, ?, ? FROM push_targets WHERE subscriber = ?`,
		m.Payload, m.Topic, m.Urgency, ts(m.ExpiresAt), ts(now), ts(now), jsonArray(m.Events), m.Subscriber)
	return err
}

// QueuePush puts alerts in the outbox and holds price events, and records
// eventID as the last event matched, in one transaction.
func (s *Store) QueuePush(ctx context.Context, eventID int64, msgs []PushMessage, held []PushHeld, now time.Time) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		for _, m := range msgs {
			if err := queuePushMessage(ctx, tx, m, now); err != nil {
				return err
			}
		}
		for _, h := range held {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO push_held (subscriber, event_id, subscriptions, held_at) VALUES (?, ?, ?, ?)
				ON CONFLICT DO NOTHING`, h.Subscriber, h.EventID, jsonArray(h.Subscriptions), ts(now)); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `UPDATE push_state SET event_id = ? WHERE id = 1`, eventID)
		return err
	})
}

// HeldSince lists the subscribers whose oldest held event was held at or
// before cutoff: their grouping window has closed.
func (s *Store) HeldSince(ctx context.Context, cutoff time.Time) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT subscriber FROM push_held GROUP BY subscriber HAVING MIN(held_at) <= ? ORDER BY MIN(held_at)`, ts(cutoff))
	if err != nil {
		return nil, err
	}
	return scanStrings(rows)
}

// Held lists one subscriber's held events, oldest first.
func (s *Store) Held(ctx context.Context, subscriber string) ([]PushHeld, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT event_id, subscriptions FROM push_held WHERE subscriber = ? ORDER BY event_id`, subscriber)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []PushHeld
	for rows.Next() {
		h := PushHeld{Subscriber: subscriber}
		var subs string
		if err := rows.Scan(&h.EventID, &subs); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(subs), &h.Subscriptions); err != nil {
			return nil, fmt.Errorf("held event %d: %w", h.EventID, err)
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// ActivePushSubscriptions returns which of a subscriber's subscriptions exist
// and aren't paused, with their plan watches that still want price drops, and
// whether each covers more than one region.
func (s *Store) ActivePushSubscriptions(ctx context.Context, subscriber string) (multiRegion map[string]bool, err error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, region = '' FROM push_subscriptions WHERE subscriber = ?1 AND NOT paused
		UNION ALL
		SELECT id, (SELECT COUNT(DISTINCT region) FROM push_plan_lines WHERE plan = push_plans.id) > 1
		FROM push_plans WHERE subscriber = ?1 AND NOT paused AND line_price_drop`, subscriber)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		var multiRegion bool
		if err := rows.Scan(&id, &multiRegion); err != nil {
			return nil, err
		}
		out[id] = multiRegion
	}
	return out, rows.Err()
}

// ReleaseHeld puts m in the outbox in place of a subscriber's held events, in
// one transaction. A nil m drops them with nothing sent.
func (s *Store) ReleaseHeld(ctx context.Context, subscriber string, eventIDs []int64, m *PushMessage, now time.Time) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		if m != nil {
			if err := queuePushMessage(ctx, tx, *m, now); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `
			DELETE FROM push_held WHERE subscriber = ? AND event_id IN (SELECT value FROM json_each(?))`,
			subscriber, jsonArray(eventIDs))
		return err
	})
}

// DuePushes lists alerts whose next attempt is due, oldest first.
func (s *Store) DuePushes(ctx context.Context, now time.Time, limit int) ([]PushDelivery, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT o.id, t.id, t.subscriber, t.endpoint, t.p256dh, t.auth, o.payload, o.topic, o.urgency, o.expires_at, o.attempts,
			o.events, o.created_at
		FROM push_outbox o JOIN push_targets t ON t.id = o.target_id
		WHERE o.next_at <= ? ORDER BY o.next_at, o.id LIMIT ?`, ts(now), limit)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []PushDelivery
	for rows.Next() {
		var d PushDelivery
		var expires, events, queued string
		if err := rows.Scan(&d.ID, &d.Target.ID, &d.Target.Subscriber, &d.Target.Endpoint, &d.Target.P256dh,
			&d.Target.Auth, &d.Payload, &d.Topic, &d.Urgency, &expires, &d.Attempts, &events, &queued); err != nil {
			return nil, err
		}
		d.ExpiresAt, _ = time.Parse(time.RFC3339, expires)
		d.QueuedAt, _ = time.Parse(time.RFC3339, queued)
		_ = json.Unmarshal([]byte(events), &d.Events)
		out = append(out, d)
	}
	return out, rows.Err()
}

// PushDelivered removes a delivered alert, notes that its subscriber was
// reached, for the next report, and records when an alert was last delivered.
func (s *Store) PushDelivered(ctx context.Context, id int64, subscriber string, now time.Time) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM push_outbox WHERE id = ?`, id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO push_reports (kind, key, at) VALUES ('used', ?, ?)
			ON CONFLICT (kind, key) DO UPDATE SET at = MAX(at, excluded.at)`, subscriber, ts(now)); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE push_state SET delivered_at = ? WHERE id = 1`, ts(now))
		return err
	})
}

// PushRetry counts a failed attempt and puts the next one off until next.
func (s *Store) PushRetry(ctx context.Context, id int64, next time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE push_outbox SET attempts = attempts + 1, next_at = ? WHERE id = ?`, ts(next), id)
	return err
}

// PushDrop gives up on an alert.
func (s *Store) PushDrop(ctx context.Context, id int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM push_outbox WHERE id = ?`, id)
	return err
}

// PushTargetGone deletes a target the push service says no longer exists,
// with its alerts, and notes it for the next report.
func (s *Store) PushTargetGone(ctx context.Context, targetID string, now time.Time) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM push_targets WHERE id = ?`, targetID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO push_reports (kind, key, at) VALUES ('dead', ?, ?) ON CONFLICT (kind, key) DO NOTHING`,
			targetID, ts(now))
		return err
	})
}

// PendingPushReports returns up to limit of each kind of report.
func (s *Store) PendingPushReports(ctx context.Context, limit int) (PushReports, error) {
	var r PushReports
	rows, err := s.db.QueryContext(ctx, `SELECT key FROM push_reports WHERE kind = 'dead' ORDER BY at, key LIMIT ?`, limit)
	if err != nil {
		return r, err
	}
	if r.DeadTargets, err = scanStrings(rows); err != nil {
		return r, err
	}
	rows, err = s.db.QueryContext(ctx, `SELECT key, at FROM push_reports WHERE kind = 'used' ORDER BY at, key LIMIT ?`, limit)
	if err != nil {
		return r, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var u PushUse
		var at string
		if err := rows.Scan(&u.Subscriber, &at); err != nil {
			return r, err
		}
		u.At, _ = time.Parse(time.RFC3339, at)
		r.Used = append(r.Used, u)
	}
	if err := rows.Err(); err != nil {
		return r, err
	}
	rows, err = s.db.QueryContext(ctx, `SELECT id FROM push_dropped_subscriptions WHERE reported = 0 ORDER BY told_at, id LIMIT ?`, limit)
	if err != nil {
		return r, err
	}
	r.DeadSubscriptions, err = scanStrings(rows)
	return r, err
}

// ClearPushReports forgets reports that were sent. A use recorded since then
// is newer than the one sent, so it stays for the next report.
func (s *Store) ClearPushReports(ctx context.Context, r PushReports) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM push_reports WHERE kind = 'dead' AND key IN (SELECT value FROM json_each(?))`,
			jsonArray(r.DeadTargets)); err != nil {
			return err
		}
		for _, u := range r.Used {
			if _, err := tx.ExecContext(ctx, `DELETE FROM push_reports WHERE kind = 'used' AND key = ? AND at <= ?`,
				u.Subscriber, ts(u.At)); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE push_dropped_subscriptions SET reported = 1 WHERE id IN (SELECT value FROM json_each(?))`,
			jsonArray(r.DeadSubscriptions)); err != nil {
			return err
		}
		return pruneDropped(ctx, tx)
	})
}

// PushStats counts the push sender's copy and queues.
func (s *Store) PushStats(ctx context.Context) (PushStats, error) {
	var st PushStats
	err := s.db.QueryRowContext(ctx, `
		SELECT (SELECT COUNT(*) FROM push_targets), (SELECT COUNT(*) FROM push_subscriptions),
			(SELECT COUNT(*) FROM push_held), (SELECT COUNT(*) FROM push_outbox)`).
		Scan(&st.Targets, &st.Subscriptions, &st.Held, &st.Outbox)
	return st, err
}

// EventsByID returns the events with these ids, oldest first.
func (s *Store) EventsByID(ctx context.Context, ids []int64) ([]Event, error) {
	rows, err := s.db.QueryContext(ctx, eventSelect+` WHERE e.id IN (SELECT value FROM json_each(?)) ORDER BY e.id`, jsonArray(ids))
	if err != nil {
		return nil, err
	}
	return scanEvents(rows)
}

func (s *Store) inTx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return errors.Join(err, tx.Rollback())
	}
	return tx.Commit()
}

// jsonArray encodes values as a JSON array, never null, for json_each.
func jsonArray[T any](values []T) string {
	if len(values) == 0 {
		return "[]"
	}
	b, _ := json.Marshal(values)
	return string(b)
}

func scanStrings(rows *sql.Rows) ([]string, error) {
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// pushMigration creates the push sender's tables.
var pushMigration = strings.TrimSpace(`
	CREATE TABLE push_targets (
		id         TEXT PRIMARY KEY,
		subscriber TEXT NOT NULL,
		endpoint   TEXT NOT NULL,
		p256dh     TEXT NOT NULL,
		auth       TEXT NOT NULL
	);
	CREATE INDEX push_targets_subscriber ON push_targets (subscriber);
	CREATE TABLE push_subscriptions (
		id                 TEXT PRIMARY KEY,
		subscriber         TEXT NOT NULL,
		product            TEXT NOT NULL,
		sku                TEXT NOT NULL,
		region             TEXT NOT NULL,
		restock            INTEGER NOT NULL,
		price_drop         INTEGER NOT NULL,
		price_drop_percent REAL,
		price_drop_below   INTEGER,
		sold_out           INTEGER NOT NULL,
		other_status       INTEGER NOT NULL,
		price_increase     INTEGER NOT NULL,
		paused             INTEGER NOT NULL
	);
	CREATE INDEX push_subscriptions_product ON push_subscriptions (product);
	CREATE TABLE push_state (
		id       INTEGER PRIMARY KEY CHECK (id = 1),
		feed_seq INTEGER NOT NULL,
		event_id INTEGER NOT NULL
	);
	CREATE TABLE push_held (
		subscriber    TEXT NOT NULL,
		event_id      INTEGER NOT NULL,
		subscriptions TEXT NOT NULL,
		held_at       TEXT NOT NULL,
		PRIMARY KEY (subscriber, event_id)
	);
	CREATE TABLE push_outbox (
		id         INTEGER PRIMARY KEY,
		target_id  TEXT NOT NULL REFERENCES push_targets (id) ON DELETE CASCADE,
		payload    TEXT NOT NULL,
		topic      TEXT NOT NULL,
		urgency    TEXT NOT NULL,
		expires_at TEXT NOT NULL,
		attempts   INTEGER NOT NULL DEFAULT 0,
		next_at    TEXT NOT NULL,
		created_at TEXT NOT NULL,
		events     TEXT NOT NULL DEFAULT '[]'
	);
	CREATE INDEX push_outbox_next ON push_outbox (next_at);
	CREATE INDEX push_outbox_target ON push_outbox (target_id, topic);
	CREATE TABLE push_reports (
		kind TEXT NOT NULL CHECK (kind IN ('dead', 'used')),
		key  TEXT NOT NULL,
		at   TEXT NOT NULL,
		PRIMARY KEY (kind, key)
	);`)
