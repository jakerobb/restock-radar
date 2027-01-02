package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// ItemFailure is an item whose fetches have failed since it last succeeded.
type ItemFailure struct {
	Region      string
	Slug        string
	Consecutive int
	// Alerted is whether the "can't check" alert has gone out for this run of
	// failures.
	Alerted    bool
	LastError  string
	LastResult string
	LastAt     time.Time
}

// ItemFailures returns every item failing since its last success. Rows for
// items no longer on the watch list are deleted first, so a product removed
// while failing isn't reported for ever.
func (s *Store) ItemFailures(ctx context.Context) ([]ItemFailure, error) {
	if _, err := s.db.ExecContext(ctx, `
		DELETE FROM item_failures
		WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.region = item_failures.region AND i.slug = item_failures.slug)`); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT region, slug, consecutive, alerted, last_error, last_result, last_at FROM item_failures ORDER BY region, slug`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []ItemFailure
	for rows.Next() {
		var f ItemFailure
		var at string
		if err := rows.Scan(&f.Region, &f.Slug, &f.Consecutive, &f.Alerted, &f.LastError, &f.LastResult, &at); err != nil {
			return nil, err
		}
		f.LastAt, _ = time.Parse(time.RFC3339, at)
		out = append(out, f)
	}
	return out, rows.Err()
}

// SaveItemFailure records an item's current run of failures.
func (s *Store) SaveItemFailure(ctx context.Context, f ItemFailure) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO item_failures (region, slug, consecutive, alerted, last_error, last_result, last_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (region, slug) DO UPDATE SET
			consecutive = excluded.consecutive, alerted = excluded.alerted, last_error = excluded.last_error,
			last_result = excluded.last_result, last_at = excluded.last_at`,
		f.Region, f.Slug, f.Consecutive, f.Alerted, f.LastError, f.LastResult, f.LastAt.UTC().Format(time.RFC3339))
	return err
}

// ClearItemFailure forgets an item's failures, when it succeeds again.
func (s *Store) ClearItemFailure(ctx context.Context, region, slug string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM item_failures WHERE region = ? AND slug = ?`, region, slug)
	return err
}

// Fetch skip kinds: a product's detail fetch (backfill), its tech specs check,
// and the search for hidden products.
const (
	SkipDetails   = "details"
	SkipTechSpecs = "techspecs"
	SkipHidden    = "hidden"
)

// FetchSkips returns when each product of kind last failed ("region/slug"),
// for failures after since; older ones are deleted, as they no longer apply.
func (s *Store) FetchSkips(ctx context.Context, kind string, since time.Time) (map[string]time.Time, error) {
	cutoff := since.UTC().Format(time.RFC3339)
	if _, err := s.db.ExecContext(ctx, `DELETE FROM fetch_skips WHERE kind = ? AND failed_at <= ?`, kind, cutoff); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT region, slug, failed_at FROM fetch_skips WHERE kind = ?`, kind)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]time.Time{}
	for rows.Next() {
		var region, slug, at string
		if err := rows.Scan(&region, &slug, &at); err != nil {
			return nil, err
		}
		t, _ := time.Parse(time.RFC3339, at)
		out[region+"/"+slug] = t
	}
	return out, rows.Err()
}

// AddFetchSkip records that a product's fetch of kind failed at at.
func (s *Store) AddFetchSkip(ctx context.Context, kind, region, slug string, at time.Time) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO fetch_skips (kind, region, slug, failed_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (kind, region, slug) DO UPDATE SET failed_at = excluded.failed_at`,
		kind, region, slug, at.UTC().Format(time.RFC3339))
	return err
}

// LastCycle is when the poller last finished a cycle, in this run or an
// earlier one; the zero time before the first.
func (s *Store) LastCycle(ctx context.Context) (time.Time, error) {
	var at string
	err := s.db.QueryRowContext(ctx, `SELECT last_cycle FROM poller_state WHERE id = 1`).Scan(&at)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, nil
	}
	if err != nil {
		return time.Time{}, err
	}
	t, _ := time.Parse(time.RFC3339, at)
	return t, nil
}

// SaveLastCycle records that the poller finished a cycle at at.
func (s *Store) SaveLastCycle(ctx context.Context, at time.Time) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO poller_state (id, last_cycle) VALUES (1, ?)
		ON CONFLICT (id) DO UPDATE SET last_cycle = excluded.last_cycle`,
		at.UTC().Format(time.RFC3339))
	return err
}
