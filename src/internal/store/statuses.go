package store

import (
	"context"
	"time"
)

// UnknownStatuses returns the variant statuses recorded with RecordUnknownStatus.
func (s *Store) UnknownStatuses(ctx context.Context) (map[string]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT status FROM unknown_statuses`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]bool{}
	for rows.Next() {
		var status string
		if err := rows.Scan(&status); err != nil {
			return nil, err
		}
		out[status] = true
	}
	return out, rows.Err()
}

// RecordUnknownStatus records that a variant status the app has no meaning for was first seen at now on the
// product with slug in region. A status already recorded keeps its first sighting.
func (s *Store) RecordUnknownStatus(ctx context.Context, status, region, slug string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO unknown_statuses (status, region, slug, first_seen) VALUES (?, ?, ?, ?)
		ON CONFLICT (status) DO NOTHING`, status, region, slug, ts(now))
	return err
}
