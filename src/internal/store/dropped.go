package store

import (
	"context"
	"database/sql"
	"time"
)

// Products the store has dropped. A product the store no longer has answers
// its page with a 404, or by sending it to a category, and a category page
// stops listing it. Neither is told apart from a passing fault on a single
// read, so a product is marked dropped in a region only once its page has said
// so for a while with no read finding it in between (see the poller's
// dropAfter). Any read that finds it again clears the mark.
//
// The push sender tells each subscriber to a dropped product once, and has the
// subscriber service delete those subscriptions; push_dropped_subscriptions
// records which have been told, so none is told twice, and whether the
// service has been asked to delete them yet.

// droppedMigration adds the marks and the push sender's record of subscriptions removed for them.
const droppedMigration = `ALTER TABLE products ADD COLUMN missing_since TEXT NOT NULL DEFAULT '';
	ALTER TABLE products ADD COLUMN dropped_at TEXT NOT NULL DEFAULT '';
	CREATE TABLE push_dropped_subscriptions (
		id       TEXT PRIMARY KEY,
		told_at  TEXT NOT NULL,
		reported INTEGER NOT NULL DEFAULT 0
	);`

// ProductNotFound records that the store says it has no product at the page
// read for this one in region. The first time starts the clock; once it has
// said so since at least after ago, with nothing finding the product in
// between, the product is marked dropped, and dropped is true that one time.
func (s *Store) ProductNotFound(ctx context.Context, region, productID string, after time.Duration, now time.Time) (dropped bool, err error) {
	err = s.inTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			UPDATE products SET missing_since = ? WHERE region = ? AND id = ? AND missing_since = ''`,
			ts(now), region, productID); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE products SET dropped_at = ?
			WHERE region = ? AND id = ? AND dropped_at = '' AND missing_since <> '' AND missing_since <= ?`,
			ts(now), region, productID, ts(now.Add(-after)))
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		dropped = n > 0
		return err
	})
	return dropped, err
}

// clearMissing undoes ProductNotFound for a product a read has just found.
func clearMissing(ctx context.Context, tx *sql.Tx, region, productID string) error {
	_, err := tx.ExecContext(ctx, `
		UPDATE products SET missing_since = '', dropped_at = ''
		WHERE region = ? AND id = ? AND (missing_since <> '' OR dropped_at <> '')`, region, productID)
	return err
}

// DroppedSubscription is a subscription to a product the store has dropped
// whose subscriber hasn't been told.
type DroppedSubscription struct {
	ID         string
	Subscriber string
	Product    string
	// Region is the subscription's: empty for any region.
	Region string
	// ProductRegion, Slug and Title name the dropped product, in the
	// subscription's region or, for any region, in one of those that dropped it.
	ProductRegion string
	Slug          string
	Title         string
}

// DroppedSubscriptions lists the subscriptions, paused ones included, to a
// product dropped in their region, or for any region to one dropped in every
// region it is tracked in, that haven't been dealt with yet.
func (s *Store) DroppedSubscriptions(ctx context.Context) ([]DroppedSubscription, error) {
	// The bare columns come from the row MIN picks, so a subscription for any
	// region is named by one region that dropped the product.
	rows, err := s.db.QueryContext(ctx, `
		SELECT s.id, s.subscriber, s.product, s.region, MIN(p.region), p.slug, p.title
		FROM push_subscriptions s
		JOIN products p ON p.id = s.product AND (s.region = '' OR p.region = s.region) AND p.dropped_at <> ''
		WHERE s.id NOT IN (SELECT id FROM push_dropped_subscriptions)
			AND (s.region <> '' OR NOT EXISTS (SELECT 1 FROM products q WHERE q.id = s.product AND q.dropped_at = ''))
		GROUP BY s.id
		ORDER BY s.subscriber, s.product, s.id`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []DroppedSubscription
	for rows.Next() {
		var d DroppedSubscription
		if err := rows.Scan(&d.ID, &d.Subscriber, &d.Product, &d.Region, &d.ProductRegion, &d.Slug, &d.Title); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// RemoveDroppedSubscriptions queues msgs, the alerts telling subscribers, and
// records the subscriptions ids as dealt with, to be reported for deletion, in
// one transaction.
func (s *Store) RemoveDroppedSubscriptions(ctx context.Context, msgs []PushMessage, ids []string, now time.Time) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		for _, m := range msgs {
			if err := queuePushMessage(ctx, tx, m, now); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO push_dropped_subscriptions (id, told_at)
			SELECT value, ? FROM json_each(?) WHERE true
			ON CONFLICT (id) DO NOTHING`, ts(now), jsonArray(ids))
		return err
	})
}

// pruneDropped forgets subscriptions the service has been asked to delete
// once the copy no longer has them.
func pruneDropped(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `
		DELETE FROM push_dropped_subscriptions
		WHERE reported = 1 AND id NOT IN (SELECT id FROM push_subscriptions)`)
	return err
}
