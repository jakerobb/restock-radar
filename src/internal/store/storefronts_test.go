package store

import (
	"context"
	"maps"
	"testing"
	"time"
)

func TestStorefronts(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	day := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	changed := func(id string) (at string) {
		t.Helper()
		if err := s.db.QueryRow(`SELECT changed_at FROM storefronts WHERE id = ?`, id).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at
	}

	if got, err := s.Storefronts(ctx); err != nil || len(got) != 0 {
		t.Fatalf("before the first record: %v, %v", got, err)
	}
	for i, want := range []map[string]bool{
		{"us": true, "ph": false, "old": true},
		{"us": true, "ph": true, "kr": false}, // one opened, one dropped, one new
	} {
		if err := s.SetStorefronts(ctx, want, day.AddDate(0, 0, i)); err != nil {
			t.Fatal(err)
		}
		if got, err := s.Storefronts(ctx); err != nil || !maps.Equal(got, want) {
			t.Fatalf("got %v (%v), want %v", got, err, want)
		}
	}
	if us, ph := changed("us"), changed("ph"); us != ts(day) || ph != ts(day.AddDate(0, 0, 1)) {
		t.Errorf("changed_at: us %s, ph %s", us, ph)
	}
}
