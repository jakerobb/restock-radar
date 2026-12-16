package store

import (
	"context"
	"testing"
	"time"
)

func TestRestockDateChangesAreRecorded(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 12, 2, 17, 0, 0, 0, time.UTC)
	read := func(status, eta string, when time.Time) []Event {
		t.Helper()
		p := product(status, 12900)
		p.Variants[0].RestockETA = eta
		events, err := s.Apply(ctx, "us", p, when)
		if err != nil {
			t.Fatal(err)
		}
		return events
	}
	// The first sight of a date is the baseline.
	if events := read("SoldOut", "2026-12-09", t0); len(events) != 0 {
		t.Fatalf("baseline: %+v", events)
	}
	if events := read("SoldOut", "2026-12-09", t0.Add(time.Hour)); len(events) != 0 {
		t.Fatalf("unchanged: %+v", events)
	}
	moved := read("SoldOut", "2026-12-17", t0.Add(2*day))
	if len(moved) != 1 {
		t.Fatalf("moved: %+v", moved)
	}
	e := moved[0]
	if e.Kind != KindRestockETA || e.OldRestockETA != "2026-12-09" || e.NewRestockETA != "2026-12-17" || e.NotifiedAt == nil || e.Context != "" {
		t.Errorf("event = %+v, want a silent restock_eta event from Dec 9 to Dec 17", e)
	}

	// Back in stock: the store clears the date, which is recorded beside the restock.
	back := read("Available", "", t0.Add(9*day))
	if len(back) != 2 || back[0].Kind != KindStatus || back[1].Kind != KindRestockETA || back[1].NewRestockETA != "" {
		t.Fatalf("restock: %+v", back)
	}

	if pending, err := s.PendingEvents(ctx); err != nil || len(pending) != 1 || pending[0].Kind != KindStatus {
		t.Errorf("pending = %+v (%v), want only the restock", pending, err)
	}
	vs, err := s.Variants(ctx, "us")
	if err != nil || !vs[0].LastChanged.Equal(t0.Add(9*day)) {
		t.Errorf("last changed = %v (%v)", vs[0].LastChanged, err)
	}

	// A date change alone leaves last_changed alone.
	read("SoldOut", "", t0.Add(10*day))
	read("SoldOut", "2027-01-05", t0.Add(11*day))
	vs, _ = s.Variants(ctx, "us")
	if !vs[0].LastChanged.Equal(t0.Add(10 * day)) {
		t.Errorf("last changed = %v, want the sell-out", vs[0].LastChanged)
	}

	// History draws stock and price, not dates.
	h, err := s.History(ctx, t0.Add(-day))
	if err != nil || len(h) != 1 {
		t.Fatalf("history = %+v (%v)", h, err)
	}
	if n := len(h[0].Points); n != 3 {
		t.Errorf("history has %d points, want the start, the restock and the sell-out: %+v", n, h[0].Points)
	}
}
