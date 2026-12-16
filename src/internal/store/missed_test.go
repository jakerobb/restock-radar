package store

import (
	"context"
	"testing"
	"time"
)

func TestMissedRestockIsInferredFromTheStoresSellOutTime(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)

	if _, err := s.Apply(ctx, "us", product("SoldOut", 12900), t0); err != nil {
		t.Fatal(err)
	}
	// It came back and sold out again at 21:03:22.5 between the read at 21:00 and this one.
	p := product("SoldOut", 12900)
	p.Variants[0].SoldOutAt = t0.Add(3*time.Minute + 22*time.Second + 500*time.Millisecond)
	events, err := s.Apply(ctx, "us", p, t0.Add(5*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 {
		t.Fatalf("want a restock and a sell-out, got %+v", events)
	}
	back, gone := events[0], events[1]
	if back.OldStatus != "SoldOut" || back.NewStatus != "Available" || !back.Inferred || back.NotifiedAt == nil {
		t.Errorf("restock = %+v, want inferred SoldOut -> Available, already notified", back)
	}
	if gone.OldStatus != "Available" || gone.NewStatus != "SoldOut" || !gone.Inferred || gone.NotifiedAt == nil {
		t.Errorf("sell-out = %+v, want inferred Available -> SoldOut, already notified", gone)
	}
	if want := t0.Add(3*time.Minute + 22*time.Second); !gone.Timestamp.Equal(want) {
		t.Errorf("sold out at %v, want the store's time %v", gone.Timestamp, want)
	}
	if want := gone.Timestamp.Add(-time.Minute); !back.Timestamp.Equal(want) {
		t.Errorf("restocked at %v, want a minute before the sell-out, %v", back.Timestamp, want)
	}
	if back.NewPriceCents == nil || *back.NewPriceCents != 12900 {
		t.Errorf("restock price = %v, want the price as last read", back.NewPriceCents)
	}

	pending, err := s.PendingEvents(ctx)
	if err != nil || len(pending) != 0 {
		t.Errorf("pending = %v (%v), want nothing queued to send", pending, err)
	}
	vs, err := s.Variants(ctx, "us")
	if err != nil || len(vs) != 1 {
		t.Fatalf("variants = %v (%v)", vs, err)
	}
	if !vs[0].LastChanged.Equal(gone.Timestamp) {
		t.Errorf("last changed = %v, want the inferred sell-out %v", vs[0].LastChanged, gone.Timestamp)
	}

	// Reading the same sell-out time again records nothing more.
	if events, err := s.Apply(ctx, "us", p, t0.Add(10*time.Minute)); err != nil || len(events) != 0 {
		t.Errorf("second read: events = %+v (%v), want none", events, err)
	}
}

func TestSellOutIsTimedByTheStore(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)

	if _, err := s.Apply(ctx, "us", product("Available", 12900), t0); err != nil {
		t.Fatal(err)
	}
	// We see it sold out at the next read, but the store says when it did.
	p := product("SoldOut", 12900)
	p.Variants[0].SoldOutAt = t0.Add(3*time.Minute + 22*time.Second + 316*time.Millisecond)
	events, err := s.Apply(ctx, "us", p, t0.Add(5*time.Minute))
	if err != nil || len(events) != 1 || events[0].Inferred {
		t.Fatalf("events = %+v (%v), want one sell-out seen as usual", events, err)
	}
	want := t0.Add(3*time.Minute + 22*time.Second)
	if !events[0].Timestamp.Equal(want) {
		t.Errorf("sold out at %v, want the store's time %v", events[0].Timestamp, want)
	}
	if !events[0].PreviousStateSince.Equal(t0) {
		t.Errorf("previous state since %v, want %v", events[0].PreviousStateSince, t0)
	}
	vs, err := s.Variants(ctx, "us")
	if err != nil || !vs[0].LastChanged.Equal(want) {
		t.Errorf("last changed = %v (%v), want %v", vs[0].LastChanged, err, want)
	}
	// It isn't taken for another sell-out on the next read.
	if events, err := s.Apply(ctx, "us", p, t0.Add(10*time.Minute)); err != nil || len(events) != 0 {
		t.Errorf("events = %+v (%v), want none", events, err)
	}
}

func TestSellOutTimeOutsideTheReadsIsNotUsed(t *testing.T) {
	ctx := context.Background()
	t0 := time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)
	for name, at := range map[string]time.Time{
		// From before the read that saw it in stock: a stale page, or a sell-out we already passed.
		"before the last read": t0.Add(-time.Minute),
		// After our own time: the store's clock is ahead of ours.
		"after this read": t0.Add(5*time.Minute + 20*time.Second),
	} {
		t.Run(name, func(t *testing.T) {
			s := openTest(t)
			if _, err := s.Apply(ctx, "us", product("Available", 12900), t0); err != nil {
				t.Fatal(err)
			}
			p := product("SoldOut", 12900)
			p.Variants[0].SoldOutAt = at
			events, err := s.Apply(ctx, "us", p, t0.Add(5*time.Minute))
			if err != nil || len(events) != 1 || !events[0].Timestamp.Equal(t0.Add(5*time.Minute)) {
				t.Fatalf("events = %+v (%v), want one sell-out at the read", events, err)
			}
			// Nor, on the next read, is it taken for a sell-out we missed.
			if events, err := s.Apply(ctx, "us", p, t0.Add(10*time.Minute)); err != nil || len(events) != 0 {
				t.Errorf("events = %+v (%v), want none", events, err)
			}
		})
	}
}

func TestRestockIsTimedAtTheRead(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)

	p := product("SoldOut", 12900)
	p.Variants[0].SoldOutAt = t0.Add(-time.Hour)
	if _, err := s.Apply(ctx, "us", p, t0); err != nil {
		t.Fatal(err)
	}
	// The store has no restock time, and clears its sell-out time.
	events, err := s.Apply(ctx, "us", product("Available", 12900), t0.Add(5*time.Minute))
	if err != nil || len(events) != 1 || !events[0].Timestamp.Equal(t0.Add(5*time.Minute)) {
		t.Errorf("events = %+v (%v), want a restock at the read", events, err)
	}
}

func TestSellOutBeforeWeTrackedItIsNotInferred(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)

	p := product("SoldOut", 12900)
	p.Variants[0].SoldOutAt = t0.Add(-48 * time.Hour)
	for i := range 2 {
		if events, err := s.Apply(ctx, "us", p, t0.Add(time.Duration(i)*5*time.Minute)); err != nil || len(events) != 0 {
			t.Errorf("read %d: events = %+v (%v), want none", i, events, err)
		}
	}
}

func TestInferredRestockStartsNoEarlierThanTheLastRead(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 12, 11, 21, 0, 0, 0, time.UTC)

	if _, err := s.Apply(ctx, "us", product("SoldOut", 12900), t0); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Apply(ctx, "us", product("SoldOut", 12900), t0.Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Sold out 30 seconds after a read that saw it sold out: it came back after that read.
	p := product("SoldOut", 12900)
	p.Variants[0].SoldOutAt = t0.Add(5*time.Minute + 30*time.Second)
	events, err := s.Apply(ctx, "us", p, t0.Add(10*time.Minute))
	if err != nil || len(events) != 2 {
		t.Fatalf("events = %+v (%v), want two", events, err)
	}
	if want := t0.Add(5 * time.Minute); !events[0].Timestamp.Equal(want) {
		t.Errorf("restocked at %v, want the last read, %v", events[0].Timestamp, want)
	}
}

func TestInferredRestocksCountButAreNotTimed(t *testing.T) {
	inferred := restocked("v", ago(2*day), time.Minute)
	for i := range inferred {
		inferred[i].inferred = true
	}
	events := concat(restocked("v", ago(5*day), 2*time.Hour), inferred, restocked("v", ago(day), 3*time.Hour))
	d := restockDurations(restocksOf(events), ago(30*day))
	if len(d) != 2 || d[0] != 2*time.Hour || d[1] != 3*time.Hour {
		t.Errorf("durations = %v, want the two seen restocks only", d)
	}
	got := eventContext(status(ctxNow, "v", "SoldOut", "Available"), events, nil, ago(60*day))
	if want := "Back in stock 4 times in the last 30 days."; got != want {
		t.Errorf("context = %q, want %q", got, want)
	}
}
