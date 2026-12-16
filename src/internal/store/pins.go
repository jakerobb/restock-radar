package store

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// MaxPinnedCategories is how many category pages may be pinned at once. Each is read every minute between
// cycles, on top of the automatic hot pages, so this bounds what pinning can add to our load on the store.
const MaxPinnedCategories = 10

var (
	// ErrUnknownCategory is a category we have never read in that region.
	ErrUnknownCategory = errors.New("no such category")
	// ErrTooManyPins means MaxPinnedCategories are pinned already.
	ErrTooManyPins = fmt.Errorf("at most %d categories can be pinned", MaxPinnedCategories)
)

// pinsMigration holds the category pages pinned hot: read every minute between cycles, whatever their
// products are doing (see PinCategory).
const pinsMigration = `CREATE TABLE pinned_categories (
	region    TEXT NOT NULL,
	category  TEXT NOT NULL,
	pinned_at TEXT NOT NULL,
	pinned_by TEXT NOT NULL DEFAULT '',
	PRIMARY KEY (region, category)
);`

// PinnedCategory is a category page pinned hot.
type PinnedCategory struct {
	Region   string    `json:"region"`
	Category string    `json:"category"`
	PinnedAt time.Time `json:"pinned_at"`
	PinnedBy string    `json:"pinned_by,omitempty"`
}

// PinCategory pins a region's category page hot, so it is read every minute between cycles like the
// automatic hot pages, but always, and without taking one of their places. It is for demand the
// automatic rules can't see coming, such as a launch that makes a product sell out as soon as it is back.
// Pinning one already pinned changes nothing.
func (s *Store) PinCategory(ctx context.Context, region, category, by string, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var known, pinned, count int
	if err := tx.QueryRowContext(ctx, `
		SELECT
			(SELECT COUNT(*) FROM categories WHERE region = ? AND id = ?),
			(SELECT COUNT(*) FROM pinned_categories WHERE region = ? AND category = ?),
			(SELECT COUNT(*) FROM pinned_categories)`,
		region, category, region, category).Scan(&known, &pinned, &count); err != nil {
		return err
	}
	switch {
	case known == 0:
		return ErrUnknownCategory
	case pinned > 0:
		return nil
	case count >= MaxPinnedCategories:
		return ErrTooManyPins
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO pinned_categories (region, category, pinned_at, pinned_by) VALUES (?, ?, ?, ?)`,
		region, category, ts(now), by); err != nil {
		return fmt.Errorf("pinning category: %w", err)
	}
	return tx.Commit()
}

// UnpinCategory unpins a category page, reporting whether it was pinned.
func (s *Store) UnpinCategory(ctx context.Context, region, category string) (bool, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM pinned_categories WHERE region = ? AND category = ?`, region, category)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// PinnedCategories lists the pinned category pages, oldest pin first.
func (s *Store) PinnedCategories(ctx context.Context) ([]PinnedCategory, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT region, category, pinned_at, pinned_by FROM pinned_categories ORDER BY pinned_at, region, category`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []PinnedCategory
	for rows.Next() {
		var p PinnedCategory
		var at string
		if err := rows.Scan(&p.Region, &p.Category, &at, &p.PinnedBy); err != nil {
			return nil, err
		}
		p.PinnedAt, _ = time.Parse(time.RFC3339, at)
		out = append(out, p)
	}
	return out, rows.Err()
}
