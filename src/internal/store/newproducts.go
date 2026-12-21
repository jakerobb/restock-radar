package store

import (
	"context"
	"fmt"
	"time"
)

// newProductLookback is how long a product counts as new after it was found.
const newProductLookback = 30 * 24 * time.Hour

// NewProducts says when each product found new to the store within
// newProductLookback of now was found, by region and product id: those
// announced as new (a KindNew event, the "New product!" alert). A product
// tracked silently, such as one a region already sold when its categories
// were first read, isn't new and is left out.
func (s *Store) NewProducts(ctx context.Context, now time.Time) (map[[2]string]time.Time, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT region, product_id, MIN(ts) FROM events WHERE kind = ? AND ts >= ? GROUP BY region, product_id`,
		KindNew, ts(now.Add(-newProductLookback)))
	if err != nil {
		return nil, fmt.Errorf("reading new-product events: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[[2]string]time.Time{}
	for rows.Next() {
		var region, id, at string
		if err := rows.Scan(&region, &id, &at); err != nil {
			return nil, err
		}
		t, err := time.Parse(time.RFC3339, at)
		if err != nil {
			return nil, fmt.Errorf("new-product event time %q: %w", at, err)
		}
		out[[2]string{region, id}] = t
	}
	return out, rows.Err()
}
