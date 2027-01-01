package store

import (
	"slices"
	"testing"
	"time"
)

func TestStatusCountsWatches(t *testing.T) {
	ctx := t.Context()
	s := openTest(t)
	now := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	old, fresh := now.Add(-25*time.Hour), now.Add(-time.Hour)
	if _, _, err := s.PushState(ctx); err != nil {
		t.Fatal(err)
	}
	sub := func(id, region string, at time.Time) PushChange {
		return PushChange{Kind: PushChangeSubscription, ID: id, Subscription: &PushSubscription{ID: id, Subscriber: "s", Product: id, Region: region, CreatedAt: at}}
	}
	plan := func(id string, at time.Time, regions ...string) PushChange {
		p := &PushPlan{ID: id, Subscriber: "s", Key: id, CreatedAt: at}
		for i, r := range regions {
			p.Lines = append(p.Lines, PushPlanLine{Product: "p", SKU: string(rune('A' + i)), Region: r, Qty: 1})
		}
		return PushChange{Kind: PushChangePlan, ID: id, Plan: p}
	}
	paused := sub("paused", "us", old)
	paused.Subscription.Paused = true
	if err := s.ApplyPushChanges(ctx, []PushChange{
		sub("a", "us", fresh), paused, sub("undated", "us", time.Time{}), sub("any", "", fresh),
		plan("one", fresh, "eu", "eu"), plan("several", old, "eu", "us"),
		{Kind: PushChangeNewProducts, ID: "n", NewProducts: &PushNewProducts{ID: "n", Subscriber: "s", Region: "eu", CreatedAt: old}},
	}, 7); err != nil {
		t.Fatal(err)
	}
	check := func(want ...WatchCount) {
		t.Helper()
		st, err := s.Status(ctx, now)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(st.Watches, want) {
			t.Errorf("watches %+v, want %+v", st.Watches, want)
		}
	}
	check(WatchCount{"", 2, 1}, WatchCount{"eu", 2, 1}, WatchCount{"us", 3, 1})

	// Dating fills in only what isn't known, and a change without a time keeps it.
	if undated, err := s.UndatedWatches(ctx); err != nil || !undated {
		t.Fatalf("undated %v, %v", undated, err)
	}
	if err := s.DateWatches(ctx, map[string]time.Time{"undated": fresh, "paused": fresh, "gone": fresh}); err != nil {
		t.Fatal(err)
	}
	if err := s.ApplyPushChanges(ctx, []PushChange{sub("undated", "us", time.Time{})}, 8); err != nil {
		t.Fatal(err)
	}
	if undated, err := s.UndatedWatches(ctx); err != nil || undated {
		t.Fatalf("still undated %v, %v", undated, err)
	}
	check(WatchCount{"", 2, 1}, WatchCount{"eu", 2, 1}, WatchCount{"us", 3, 2})
}
