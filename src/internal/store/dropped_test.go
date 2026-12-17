package store

import (
	"context"
	"slices"
	"testing"
	"time"
)

func TestDroppedSubscriptionsAreReportedThenForgotten(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	p := product("SoldOut", 10900)
	if _, err := s.Apply(ctx, "us", p, now); err != nil {
		t.Fatal(err)
	}
	sub := &PushSubscription{ID: "a", Subscriber: "s1", Product: p.ID, Region: "us"}
	if err := s.ApplyPushChanges(ctx, []PushChange{{Seq: 1, Kind: PushChangeSubscription, ID: "a", Subscription: sub}}, 1); err != nil {
		t.Fatal(err)
	}
	for _, at := range []time.Time{now, now.Add(time.Hour)} {
		if _, err := s.ProductNotFound(ctx, "us", p.ID, time.Hour, at); err != nil {
			t.Fatal(err)
		}
	}
	d, err := s.DroppedSubscriptions(ctx)
	if err != nil || len(d) != 1 || d[0].ID != "a" || d[0].ProductRegion != "us" || d[0].Title != p.Title {
		t.Fatalf("dropped %+v, %v", d, err)
	}
	if err := s.RemoveDroppedSubscriptions(ctx, nil, []string{"a"}, now); err != nil {
		t.Fatal(err)
	}
	if d, _ := s.DroppedSubscriptions(ctx); len(d) != 0 {
		t.Errorf("listed again once dealt with: %+v", d)
	}
	r, err := s.PendingPushReports(ctx, 10)
	if err != nil || !slices.Equal(r.DeadSubscriptions, []string{"a"}) {
		t.Fatalf("reports %+v, %v", r, err)
	}
	if err := s.ClearPushReports(ctx, r); err != nil {
		t.Fatal(err)
	}
	if r, _ := s.PendingPushReports(ctx, 10); !r.Empty() {
		t.Errorf("still to report: %+v", r)
	}
	// Still in the copy until the service's deletion arrives: still not listed.
	if d, _ := s.DroppedSubscriptions(ctx); len(d) != 0 {
		t.Errorf("listed again before the deletion arrived: %+v", d)
	}
	if err := s.ApplyPushChanges(ctx, []PushChange{{Seq: 2, Kind: PushChangeSubscription, ID: "a"}}, 2); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM push_dropped_subscriptions`).Scan(&left); err != nil || left != 0 {
		t.Errorf("%d left, %v", left, err)
	}
}
