package store

import (
	"context"
	"database/sql"
	"time"
)

// Plan watches: a subscriber's alerts for a whole plan (see internal/push's
// plans.go), copied from the subscriber service's feed like subscriptions.
// push_plans.buyable is whether every line could be had when last checked,
// NULL until the first check, which records it without alerting; a watch that
// changes goes back to NULL, so an edit never alerts.

// pushPlansMigration creates the copy of plan watches.
const pushPlansMigration = `CREATE TABLE push_plans (
		id              TEXT PRIMARY KEY,
		subscriber      TEXT NOT NULL,
		key             TEXT NOT NULL,
		name            TEXT NOT NULL,
		buyable_event   INTEGER NOT NULL,
		line_back       INTEGER NOT NULL,
		line_price_drop INTEGER NOT NULL,
		paused          INTEGER NOT NULL,
		buyable         INTEGER
	);
	CREATE TABLE push_plan_lines (
		plan    TEXT NOT NULL REFERENCES push_plans (id) ON DELETE CASCADE,
		region  TEXT NOT NULL,
		product TEXT NOT NULL,
		sku     TEXT NOT NULL,
		qty     INTEGER NOT NULL,
		PRIMARY KEY (plan, region, product, sku)
	);
	CREATE INDEX push_plan_lines_variant ON push_plan_lines (product, sku, region);`

// PushPlanLine is one line of a watched plan: a variant still to buy.
type PushPlanLine struct {
	Product string
	SKU     string
	Region  string
	Qty     int
}

// PushPlan is a subscriber's watch on a whole plan.
type PushPlan struct {
	ID         string
	Subscriber string
	// Key is the subscriber's device's own id for the plan.
	Key   string
	Name  string
	Lines []PushPlanLine
	// Buyable, LineBack and LinePriceDrop are its events: the whole plan can be
	// bought, a line comes back, a line's price drops.
	Buyable       bool
	LineBack      bool
	LinePriceDrop bool
	Paused        bool
	// CreatedAt is when the subscriber made it; zero if the service didn't say.
	CreatedAt time.Time
}

func upsertPushPlan(ctx context.Context, tx *sql.Tx, p PushPlan) error {
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO push_plans (id, subscriber, key, name, buyable_event, line_back, line_price_drop, paused, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET subscriber = excluded.subscriber, key = excluded.key, name = excluded.name,
			buyable_event = excluded.buyable_event, line_back = excluded.line_back,
			line_price_drop = excluded.line_price_drop, paused = excluded.paused, buyable = NULL,
			created_at = `+keepCreated("push_plans"),
		p.ID, p.Subscriber, p.Key, p.Name, p.Buyable, p.LineBack, p.LinePriceDrop, p.Paused, tsOrEmpty(p.CreatedAt)); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM push_plan_lines WHERE plan = ?`, p.ID); err != nil {
		return err
	}
	for _, l := range p.Lines {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO push_plan_lines (plan, region, product, sku, qty) VALUES (?, ?, ?, ?, ?)
			ON CONFLICT DO UPDATE SET qty = excluded.qty`,
			p.ID, l.Region, l.Product, l.SKU, l.Qty); err != nil {
			return err
		}
	}
	return nil
}

func deletePushPlan(ctx context.Context, tx *sql.Tx, id string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM push_plans WHERE id = ?`, id)
	return err
}

// PushPlanMatch is a plan watch with a line for one variant.
type PushPlanMatch struct {
	ID            string
	Subscriber    string
	LineBack      bool
	LinePriceDrop bool
	Paused        bool
	// MultiRegion is whether its lines are in more than one region.
	MultiRegion bool
}

// PushPlansFor lists the plan watches, paused ones included, with a line for
// the variant with this SKU of the product in region.
func (s *Store) PushPlansFor(ctx context.Context, product, sku, region string) ([]PushPlanMatch, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT p.id, p.subscriber, p.line_back, p.line_price_drop, p.paused,
			EXISTS (SELECT 1 FROM push_plan_lines o WHERE o.plan = l.plan AND o.region <> l.region)
		FROM push_plan_lines l JOIN push_plans p ON p.id = l.plan
		WHERE l.product = ? AND l.sku = ? AND l.region = ?
		ORDER BY p.subscriber, p.id`, product, sku, region)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []PushPlanMatch
	for rows.Next() {
		var m PushPlanMatch
		if err := rows.Scan(&m.ID, &m.Subscriber, &m.LineBack, &m.LinePriceDrop, &m.Paused, &m.MultiRegion); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// UncheckedPushPlans lists the plan watches not yet checked since they were
// made or changed.
func (s *Store) UncheckedPushPlans(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM push_plans WHERE buyable IS NULL ORDER BY id`)
	if err != nil {
		return nil, err
	}
	return scanStrings(rows)
}

// PlanCheck is a plan watch as it stands now: whether every line can be had,
// and what was recorded at its last check.
type PlanCheck struct {
	ID         string
	Subscriber string
	Key        string
	Name       string
	// Wants is whether it alerts when the plan becomes buyable: that event is
	// on and it isn't paused.
	Wants bool
	// Was is what the last check found; nil if there was none.
	Was *bool
	// Buyable is whether every line is open now: in stock, or open for
	// pre-order with room in the line, and still listed.
	Buyable bool
	// Lines and Units count what is still to buy.
	Lines, Units int
	// Totals is what it all costs now, by currency, when Buyable.
	Totals map[string]int64
}

// openVariant is a variant that can be had now: bought, or pre-ordered with
// room left in the line (as push's open says), and still listed.
const openVariant = `v.delisted_at = '' AND (v.status = 'Available' OR (v.status = 'PreOrderRegister' AND v.preorder_queue_full = 0))`

// CheckPushPlan says whether the plan watch with this id can be bought now. ok
// is false for one that is gone.
func (s *Store) CheckPushPlan(ctx context.Context, id string) (c PlanCheck, ok bool, err error) {
	var was sql.NullBool
	var event, paused bool
	err = s.db.QueryRowContext(ctx, `SELECT id, subscriber, key, name, buyable_event, paused, buyable FROM push_plans WHERE id = ?`, id).
		Scan(&c.ID, &c.Subscriber, &c.Key, &c.Name, &event, &paused, &was)
	if err == sql.ErrNoRows {
		return c, false, nil
	}
	if err != nil {
		return c, false, err
	}
	c.Wants = event && !paused
	if was.Valid {
		c.Was = &was.Bool
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT l.qty, v.currency, COALESCE(v.surcharge_price_cents, v.price_cents)
		FROM push_plan_lines l
		LEFT JOIN variants v ON v.region = l.region AND v.product_id = l.product AND v.sku = l.sku AND `+openVariant+`
		WHERE l.plan = ?`, id)
	if err != nil {
		return c, false, err
	}
	defer func() { _ = rows.Close() }()
	c.Buyable = true
	c.Totals = map[string]int64{}
	for rows.Next() {
		var qty int
		var currency sql.NullString
		var price sql.NullInt64
		if err := rows.Scan(&qty, &currency, &price); err != nil {
			return c, false, err
		}
		c.Lines++
		c.Units += qty
		if !currency.Valid {
			c.Buyable = false
			continue
		}
		if price.Valid {
			c.Totals[currency.String] += int64(qty) * price.Int64
		}
	}
	if err := rows.Err(); err != nil {
		return c, false, err
	}
	// A plan with no lines is nothing to buy, so it is never buyable.
	c.Buyable = c.Buyable && c.Lines > 0
	if !c.Buyable {
		c.Totals = nil
	}
	return c, true, nil
}

// RecordPushPlan records what a check of a plan watch found, and queues m, the
// alert it calls for, if any, in one transaction.
func (s *Store) RecordPushPlan(ctx context.Context, id string, buyable bool, m *PushMessage, now time.Time) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		if m != nil {
			if err := queuePushMessage(ctx, tx, *m, now); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `UPDATE push_plans SET buyable = ? WHERE id = ?`, buyable, id)
		return err
	})
}
