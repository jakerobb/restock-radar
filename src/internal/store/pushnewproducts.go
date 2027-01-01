package store

import (
	"context"
	"database/sql"
	"time"
)

// New-product alerts: a subscriber's alert for every product the radar finds
// new (a KindNew event), in one region or any (see internal/push's
// newproducts.go), copied from the subscriber service's feed like
// subscriptions. A subscriber has at most one.

// pushNewProductsMigration creates the copy of new-product alerts.
const pushNewProductsMigration = `CREATE TABLE push_new_products (
		id         TEXT PRIMARY KEY,
		subscriber TEXT NOT NULL,
		region     TEXT NOT NULL
	);
	CREATE INDEX push_new_products_region ON push_new_products (region);`

// PushNewProducts is a subscriber's alerts for new products.
type PushNewProducts struct {
	ID         string
	Subscriber string
	// Region is a region id; empty for any.
	Region string
	// CreatedAt is when the subscriber turned them on; zero if the service didn't say.
	CreatedAt time.Time
}

func upsertPushNewProducts(ctx context.Context, tx *sql.Tx, n PushNewProducts) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO push_new_products (id, subscriber, region, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET subscriber = excluded.subscriber, region = excluded.region,
			created_at = `+keepCreated("push_new_products"),
		n.ID, n.Subscriber, n.Region, tsOrEmpty(n.CreatedAt))
	return err
}

// PushNewProductsFor lists the new-product alerts for region: those for it and
// those for any region.
func (s *Store) PushNewProductsFor(ctx context.Context, region string) ([]PushNewProducts, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, subscriber, region FROM push_new_products WHERE region = '' OR region = ?
		ORDER BY subscriber, id`, region)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []PushNewProducts
	for rows.Next() {
		var n PushNewProducts
		if err := rows.Scan(&n.ID, &n.Subscriber, &n.Region); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// NewAnywhere reports whether a new-product event is the product's first
// appearance in any region: no earlier event announced it, and no other
// region was tracking it before. A product reaches each region's store as a
// new product of its own, but to somebody alerted about any region it is new
// only once.
func (s *Store) NewAnywhere(ctx context.Context, e Event) (bool, error) {
	var first bool
	err := s.db.QueryRowContext(ctx, `
		SELECT NOT EXISTS (SELECT 1 FROM events WHERE kind = ? AND product_id = ? AND id < ?)
			AND NOT EXISTS (SELECT 1 FROM variants WHERE product_id = ? AND region != ? AND first_seen < ?)`,
		KindNew, e.ProductID, e.ID, e.ProductID, e.Region, ts(e.Timestamp)).Scan(&first)
	return first, err
}
