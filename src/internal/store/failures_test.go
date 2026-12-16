package store

import (
	"context"
	"testing"
	"time"
)

func TestItemFailuresRoundTrip(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	if _, err := s.AddItem(ctx, "us", "widget", SourceUI, "", now); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AddItem(ctx, "us", "gadget", SourceUI, "", now); err != nil {
		t.Fatal(err)
	}

	f := ItemFailure{Region: "us", Slug: "widget", Consecutive: 1, LastError: "boom", LastResult: "error", LastAt: now}
	if err := s.SaveItemFailure(ctx, f); err != nil {
		t.Fatal(err)
	}
	f.Consecutive, f.Alerted = 3, true
	if err := s.SaveItemFailure(ctx, f); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveItemFailure(ctx, ItemFailure{Region: "us", Slug: "gadget", Consecutive: 1, LastAt: now}); err != nil {
		t.Fatal(err)
	}
	got, err := s.ItemFailures(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[1] != f {
		t.Fatalf("got %+v, want widget as %+v", got, f)
	}

	if err := s.ClearItemFailure(ctx, "us", "gadget"); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.ItemFailures(ctx); len(got) != 1 || got[0].Slug != "widget" {
		t.Fatalf("after clearing gadget: %+v", got)
	}
}

func TestItemFailuresDropItemsNoLongerWatched(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	now := time.Now()
	if _, _, err := s.SyncConfigItems(ctx, []ItemKey{{Region: "us", Slug: "widget"}}, now); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveItemFailure(ctx, ItemFailure{Region: "us", Slug: "widget", Consecutive: 2, LastAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.SyncConfigItems(ctx, nil, now); err != nil { // taken out of the config
		t.Fatal(err)
	}
	if got, _ := s.ItemFailures(ctx); len(got) != 0 {
		t.Fatalf("a removed item is still failing: %+v", got)
	}
}

func TestFetchSkipsExpire(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	for slug, at := range map[string]time.Time{"fresh": now.Add(-time.Hour), "old": now.Add(-48 * time.Hour)} {
		if err := s.AddFetchSkip(ctx, SkipTechSpecs, "us", slug, at); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.AddFetchSkip(ctx, SkipDetails, "us", "other-kind", now); err != nil {
		t.Fatal(err)
	}
	got, err := s.FetchSkips(ctx, SkipTechSpecs, now.Add(-24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || !got["us/fresh"].Equal(now.Add(-time.Hour)) {
		t.Fatalf("got %v, want only us/fresh", got)
	}
	var n int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM fetch_skips WHERE slug = 'old'`).Scan(&n); err != nil || n != 0 {
		t.Errorf("an expired skip should be deleted: %d rows, %v", n, err)
	}
	// A newer failure replaces the time.
	if err := s.AddFetchSkip(ctx, SkipTechSpecs, "us", "fresh", now); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.FetchSkips(ctx, SkipTechSpecs, now.Add(-24*time.Hour)); !got["us/fresh"].Equal(now) {
		t.Errorf("after a newer failure: %v", got)
	}
}

func TestLastCycleRoundTrip(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	if got, err := s.LastCycle(ctx); err != nil || !got.IsZero() {
		t.Fatalf("before any cycle: %v %v", got, err)
	}
	first := time.Date(2026, 12, 16, 21, 43, 0, 0, time.UTC)
	for _, at := range []time.Time{first, first.Add(5 * time.Minute)} {
		if err := s.SaveLastCycle(ctx, at); err != nil {
			t.Fatal(err)
		}
		if got, err := s.LastCycle(ctx); err != nil || !got.Equal(at) {
			t.Errorf("got %v %v, want %v", got, err, at)
		}
	}
}
