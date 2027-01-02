package store

import (
	"context"
	"time"
)

// storefrontsMigration keeps the regional stores the store's own code lists, and
// whether each was open when last looked at, so a change to either is noticed.
const storefrontsMigration = `CREATE TABLE storefronts (
	id         TEXT PRIMARY KEY,
	open       INTEGER NOT NULL,
	changed_at TEXT NOT NULL
);`

// Storefronts returns whether each regional store recorded with SetStorefronts
// was open, by region id. It is empty before the first time.
func (s *Store) Storefronts(ctx context.Context) (map[string]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, open FROM storefronts`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		var open bool
		if err := rows.Scan(&id, &open); err != nil {
			return nil, err
		}
		out[id] = open
	}
	return out, rows.Err()
}

// SetStorefronts makes open the recorded regional stores, dropping any not in
// it. changed_at moves only for those that are new or differ.
func (s *Store) SetStorefronts(ctx context.Context, open map[string]bool, now time.Time) error {
	was, err := s.Storefronts(ctx)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for id := range was {
		if _, ok := open[id]; !ok {
			if _, err := tx.ExecContext(ctx, `DELETE FROM storefronts WHERE id = ?`, id); err != nil {
				return err
			}
		}
	}
	for id, o := range open {
		if _, err := tx.ExecContext(ctx, `INSERT INTO storefronts (id, open, changed_at) VALUES (?, ?, ?)
			ON CONFLICT (id) DO UPDATE SET open = excluded.open, changed_at = excluded.changed_at
			WHERE open != excluded.open`, id, o, ts(now)); err != nil {
			return err
		}
	}
	return tx.Commit()
}
