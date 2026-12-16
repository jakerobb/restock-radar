package store

import (
	"context"
	"reflect"
	"testing"
	"time"
)

func TestWatchedProductsAreTheOwnersResolvedItems(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	for _, it := range []struct{ region, slug, source, product string }{
		{"us", "widget", SourceConfig, "p1"},
		{"eu", "widget", SourceConfig, "p1"},
		{"us", "widget-old-slug", SourceUI, "p1"}, // the same product again
		{"us", "gadget", SourceUI, "p2"},
		{"us", "pending", SourceConfig, ""}, // not polled yet
		{"us", "found", SourceDiscovered, "p3"},
	} {
		if _, err := s.AddItem(ctx, it.region, it.slug, it.source, it.product, now); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.WatchedProducts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	want := []WatchedProduct{{"eu", "p1"}, {"us", "p1"}, {"us", "p2"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("WatchedProducts = %v, want %v", got, want)
	}
}

func TestOwnerSubscriptionsBelongToOneOwner(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	a := OwnerSubscription{WatchedProduct{"us", "p1"}, "s1", false, 1}
	b := OwnerSubscription{WatchedProduct{"us", "p2"}, "s2", true, 0}
	for _, o := range []OwnerSubscription{a, b} {
		if err := s.RecordOwnerSubscription(ctx, "owner-1", o); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.OwnerSubscriptions(ctx, "owner-1")
	if err != nil {
		t.Fatal(err)
	}
	if want := []OwnerSubscription{a, b}; !reflect.DeepEqual(got, want) {
		t.Errorf("OwnerSubscriptions = %v, want %v", got, want)
	}

	if err := s.ForgetOwnerSubscription(ctx, a.WatchedProduct); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.OwnerSubscriptions(ctx, "owner-1"); !reflect.DeepEqual(got, []OwnerSubscription{b}) {
		t.Errorf("after forgetting p1: %v", got)
	}

	// Another ID's are forgotten: they were made under an ID that isn't configured any more.
	if got, _ := s.OwnerSubscriptions(ctx, "owner-2"); len(got) != 0 {
		t.Errorf("a new owner sees %v, want none", got)
	}
	if got, _ := s.OwnerSubscriptions(ctx, "owner-1"); len(got) != 0 {
		t.Errorf("the old owner's are kept: %v", got)
	}

	if err := s.RecordOwnerSubscription(ctx, "owner-1", OwnerSubscription{WatchedProduct: a.WatchedProduct}); err == nil {
		t.Error("recorded a subscription with no id")
	}
}
