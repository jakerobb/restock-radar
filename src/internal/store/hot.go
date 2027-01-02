package store

import (
	"context"
	"time"
)

// HotCategory is a category page worth reading more often than the rest,
// because products on it are likely to come back into stock soon.
type HotCategory struct {
	Region   string
	Category string
	// Products is how many of the page's products are hot.
	Products int
}

// HotCategories returns up to limit category pages, hottest first: those with
// the most hot products, then the most recent sell-out. A product is hot when a
// variant of it isn't in stock and either sold out at or after soldSince, or
// has a published restock or pre-order launch date between etaSince and now
// (both dates inclusive). Only watched, listed products count: reading the page
// says nothing about a hidden one.
func (s *Store) HotCategories(ctx context.Context, soldSince, etaSince, now time.Time, limit int) ([]HotCategory, error) {
	etaFrom, etaTo := etaSince.UTC().Format(time.DateOnly), now.UTC().Format(time.DateOnly)
	rows, err := s.db.QueryContext(ctx, `
		WITH out_of_stock AS (
			SELECT v.region, v.product_id, v.restock_eta, v.preorder_launch_date,
				(SELECT MAX(e.ts) FROM events e
				 WHERE e.region = v.region AND e.variant_id = v.id AND e.kind = ? AND e.old_status = 'Available') AS sold_at
			FROM variants v
			WHERE v.delisted_at = '' AND v.status <> 'Available'
		), hot AS (
			SELECT * FROM out_of_stock
			WHERE sold_at >= ? OR (restock_eta <> '' AND restock_eta BETWEEN ? AND ?)
				OR (preorder_launch_date <> '' AND preorder_launch_date BETWEEN ? AND ?)
		)
		SELECT p.region, p.category, COUNT(DISTINCT p.id), MAX(COALESCE(h.sold_at, '')) AS latest
		FROM hot h
		JOIN products p ON p.region = h.region AND p.id = h.product_id
		WHERE p.category <> ''
			AND EXISTS (SELECT 1 FROM items i WHERE i.region = p.region AND i.product_id = p.id AND i.source <> ?)
		GROUP BY p.region, p.category
		ORDER BY COUNT(DISTINCT p.id) DESC, latest DESC, p.region, p.category
		LIMIT ?`,
		KindStatus, ts(soldSince), etaFrom, etaTo, etaFrom, etaTo, SourceHidden, limit)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []HotCategory
	for rows.Next() {
		var h HotCategory
		var latest string
		if err := rows.Scan(&h.Region, &h.Category, &h.Products, &latest); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}
