package store

import (
	"context"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/category"
)

// How a category that appeared in a region is to be announced.
const (
	// AnnounceCategory is a whole new family of categories.
	AnnounceCategory = "category"
	// AnnounceSubcategory is a category added to a family we knew.
	AnnounceSubcategory = "subcategory"
)

// CategoryNotice is one announcement waiting to be sent: a new subcategory, or a
// new category with all the subcategories it arrived with.
type CategoryNotice struct {
	Region string
	Kind   string
	IDs    []string
	// key is the notice column of the rows this announcement covers.
	key string
}

// RecordCategories records that the category page listing ids was ingested. With
// announce, those new to the region are queued for notification: as one new
// category if the region had none of them, else each as a new subcategory.
func (s *Store) RecordCategories(ctx context.Context, region string, ids []string, announce bool, now time.Time) error {
	seen, err := s.SeenCategories(ctx, region)
	if err != nil {
		return err
	}
	var fresh []string
	for _, id := range ids {
		if !seen[id] {
			fresh = append(fresh, id)
		}
	}
	if len(fresh) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, id := range fresh {
		notice := ""
		switch {
		case !announce:
		case len(fresh) == len(ids):
			notice = AnnounceCategory + ":" + fresh[0]
		default:
			notice = AnnounceSubcategory + ":" + id
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO categories (region, id, first_seen, notice) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
			region, id, ts(now), notice); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// PendingCategoryNotices returns the announcements not yet sent, oldest first.
func (s *Store) PendingCategoryNotices(ctx context.Context) ([]CategoryNotice, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT region, notice, id FROM categories WHERE notice != '' ORDER BY first_seen, region, notice, rowid`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []CategoryNotice
	for rows.Next() {
		var region, key, id string
		if err := rows.Scan(&region, &key, &id); err != nil {
			return nil, err
		}
		if n := len(out); n > 0 && out[n-1].Region == region && out[n-1].key == key {
			out[n-1].IDs = append(out[n-1].IDs, id)
			continue
		}
		kind, _, _ := strings.Cut(key, ":")
		out = append(out, CategoryNotice{Region: region, Kind: kind, IDs: []string{id}, key: key})
	}
	return out, rows.Err()
}

// ClearCategoryNotice marks an announcement as dealt with.
func (s *Store) ClearCategoryNotice(ctx context.Context, n CategoryNotice) error {
	_, err := s.db.ExecContext(ctx, `UPDATE categories SET notice = '' WHERE region = ? AND notice = ?`, n.Region, n.key)
	return err
}

// CategoryBaselined reports whether every category the region had has been
// recorded once, so that one we haven't seen since is new to the store.
func (s *Store) CategoryBaselined(ctx context.Context, region string) (bool, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM category_baselines WHERE region = ?`, region).Scan(&n)
	return n > 0, err
}

// SetCategoryBaseline records that the region's categories have all been recorded.
func (s *Store) SetCategoryBaseline(ctx context.Context, region string, now time.Time) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO category_baselines (region, at) VALUES (?, ?) ON CONFLICT DO NOTHING`, region, ts(now))
	return err
}

// CollectionBaselined is CategoryBaselined for collections, which have a
// baseline of their own: they were first read long after categories were.
func (s *Store) CollectionBaselined(ctx context.Context, region string) (bool, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM collection_baselines WHERE region = ?`, region).Scan(&n)
	return n > 0, err
}

// SetCollectionBaseline records that the region's collections have all been recorded.
func (s *Store) SetCollectionBaseline(ctx context.Context, region string, now time.Time) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO collection_baselines (region, at) VALUES (?, ?) ON CONFLICT DO NOTHING`, region, ts(now))
	return err
}

// SeenCollections returns the ids of the collections whose product lists have
// been ingested in any region, sorted.
func (s *Store) SeenCollections(ctx context.Context) ([]string, error) {
	ids, err := s.idSet(ctx, `SELECT id FROM categories WHERE substr(id, 1, ?) = ?`, len(category.CollectionPrefix), category.CollectionPrefix)
	if err != nil {
		return nil, err
	}
	return slices.Sorted(maps.Keys(ids)), nil
}
