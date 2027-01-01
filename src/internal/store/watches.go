package store

import (
	"context"
	"database/sql"
	"time"
)

// Watches are everything subscribers are alerted about: subscriptions to a
// product or variant, watched plans and new-product alerts, paused ones
// included. Here they are only counted, for the status page.

// watchesMigration records when each watch was made. It is empty for one copied
// before the subscriber service said, until the push sender asks again (see
// UndatedWatches).
const watchesMigration = `ALTER TABLE push_subscriptions ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
	ALTER TABLE push_plans ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
	ALTER TABLE push_new_products ADD COLUMN created_at TEXT NOT NULL DEFAULT '';`

// watchTables hold the watches, one row each.
var watchTables = []string{"push_subscriptions", "push_plans", "push_new_products"}

// keepCreated is the created_at an upsert into table sets: the new one, unless
// it isn't known.
func keepCreated(table string) string {
	return `CASE excluded.created_at WHEN '' THEN ` + table + `.created_at ELSE excluded.created_at END`
}

// tsOrEmpty is ts, or empty for a time that isn't known.
func tsOrEmpty(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return ts(t)
}

// WatchCount is how many watches are for one region.
type WatchCount struct {
	// Region is a region id; empty for watches on any region, and for plans
	// with lines in several.
	Region string
	Total  int
	// New are those made in the last 24 hours and still there.
	New int
}

// watchCounts counts the watches by region, in region order.
func (s *Store) watchCounts(ctx context.Context, now time.Time) ([]WatchCount, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT region, COUNT(*), SUM(created_at >= ?) FROM (
			SELECT region, created_at FROM push_subscriptions
			UNION ALL
			SELECT region, created_at FROM push_new_products
			UNION ALL
			SELECT CASE COUNT(DISTINCT l.region) WHEN 1 THEN MIN(l.region) ELSE '' END, p.created_at
			FROM push_plans p LEFT JOIN push_plan_lines l ON l.plan = p.id GROUP BY p.id
		) GROUP BY region ORDER BY region`, ts(now.Add(-24*time.Hour)))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []WatchCount
	for rows.Next() {
		var c WatchCount
		if err := rows.Scan(&c.Region, &c.Total, &c.New); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// UndatedWatches reports whether any watch was copied without when it was made.
func (s *Store) UndatedWatches(ctx context.Context) (bool, error) {
	for _, table := range watchTables {
		var undated bool
		if err := s.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM `+table+` WHERE created_at = '')`).Scan(&undated); err != nil || undated {
			return undated, err
		}
	}
	return false, nil
}

// DateWatches records when the watches with these ids were made, for those not
// known yet, and changes nothing else about them.
func (s *Store) DateWatches(ctx context.Context, created map[string]time.Time) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		for id, at := range created {
			for _, table := range watchTables {
				if _, err := tx.ExecContext(ctx, `UPDATE `+table+` SET created_at = ? WHERE id = ? AND created_at = ''`, tsOrEmpty(at), id); err != nil {
					return err
				}
			}
		}
		return nil
	})
}
