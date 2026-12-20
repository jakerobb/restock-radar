package store

import (
	"context"
	"time"
)

// pushHealthMigration records when the push sender last delivered an alert, and when it last told
// the owner that none had been delivered for a while, so a restart neither forgets a quiet stretch
// nor warns about it again at once.
const pushHealthMigration = `ALTER TABLE push_state ADD COLUMN delivered_at TEXT NOT NULL DEFAULT '';
	ALTER TABLE push_state ADD COLUMN quiet_warned_at TEXT NOT NULL DEFAULT '';`

// unmatchedEvents counts the events the push sender hasn't matched to subscriptions yet: those after
// the last one it matched. Before it has ever run, there is no push_state and nothing is waiting.
const unmatchedEvents = `SELECT COUNT(*) FROM events
	WHERE id > COALESCE((SELECT event_id FROM push_state WHERE id = 1), (SELECT MAX(id) FROM events), 0)`

// PushQuiet says when an alert was last delivered and when the owner was last told none had been;
// either is zero if it hasn't happened.
func (s *Store) PushQuiet(ctx context.Context) (delivered, warned time.Time, err error) {
	if _, _, err := s.PushState(ctx); err != nil {
		return delivered, warned, err
	}
	var d, w string
	if err := s.db.QueryRowContext(ctx, `SELECT delivered_at, quiet_warned_at FROM push_state WHERE id = 1`).Scan(&d, &w); err != nil {
		return delivered, warned, err
	}
	delivered, _ = time.Parse(time.RFC3339, d)
	warned, _ = time.Parse(time.RFC3339, w)
	return delivered, warned, nil
}

// SetPushQuietWarned records that the owner was told at at that no alert had been delivered.
func (s *Store) SetPushQuietWarned(ctx context.Context, at time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE push_state SET quiet_warned_at = ? WHERE id = 1`, ts(at))
	return err
}

// EventsSince counts the events recorded after t.
func (s *Store) EventsSince(ctx context.Context, t time.Time) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM events WHERE ts > ?`, ts(t)).Scan(&n)
	return n, err
}
