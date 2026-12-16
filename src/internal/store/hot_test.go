package store

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

// listed builds a one-variant product in category cat.
func listed(id, cat, status, eta string) *unistore.Product {
	return &unistore.Product{ID: id, Slug: id, Name: id, Title: id, Category: cat, Variants: []unistore.Variant{{
		ID: "v-" + id, SKU: id, Title: "US", Status: status, RestockETA: eta,
		Price: &unistore.Money{Amount: 1000, Currency: "USD"},
	}}}
}

func TestHotCategories(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	seen := func(region string, p *unistore.Product, at time.Time) {
		t.Helper()
		if _, err := s.Discover(ctx, region, p, false, at); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Apply(ctx, region, p, at); err != nil {
			t.Fatal(err)
		}
	}
	// sellOut has a product in stock at first, then sold out at the given time.
	sellOut := func(region, id, cat string, at time.Time) {
		t.Helper()
		seen(region, listed(id, cat, "Available", ""), at.Add(-time.Hour))
		seen(region, listed(id, cat, "SoldOut", ""), at)
	}

	sellOut("us", "a1", "cameras", now.Add(-time.Hour))
	sellOut("us", "a2", "cameras", now.Add(-2*time.Hour))
	sellOut("us", "b1", "switches", now.Add(-10*time.Minute)) // fewer, but most recent
	sellOut("us", "c1", "routers", now.Add(-3*time.Hour))
	sellOut("eu", "e1", "cameras", now.Add(-time.Hour)) // regions are separate pages
	sellOut("us", "old", "old-news", now.Add(-48*time.Hour))
	// Sold out and back in again: not hot.
	sellOut("us", "back", "cables", now.Add(-time.Hour))
	seen("us", listed("back", "cables", "Available", ""), now.Add(-30*time.Minute))
	// Never in stock: not hot, unless its restock date has come.
	seen("us", listed("never", "doors", "SoldOut", ""), now.Add(-time.Hour))
	seen("us", listed("due", "sensors", "SoldOut", "2026-12-03"), now.Add(-time.Hour))
	seen("us", listed("overdue", "sensors", "SoldOut", "2026-11-30"), now.Add(-time.Hour))
	seen("us", listed("stale", "stale-eta", "SoldOut", "2026-11-01"), now.Add(-time.Hour))
	seen("us", listed("future", "future-eta", "SoldOut", "2026-12-04"), now.Add(-time.Hour))
	seen("us", listed("soon", "launches", "ComingSoon", ""), now.Add(-time.Hour))
	// Up for pre-order: hot once its launch date has come.
	launched, unlaunched := listed("launched", "remote-access", "PreOrderRegister", ""), listed("unlaunched", "kvm", "PreOrderRegister", "")
	launched.Variants[0].PreOrder.LaunchDate, unlaunched.Variants[0].PreOrder.LaunchDate = "2026-12-02", "2027-01-31"
	seen("us", launched, now.Add(-time.Hour))
	seen("us", unlaunched, now.Add(-time.Hour))

	got, err := s.HotCategories(ctx, now.Add(-24*time.Hour), now.AddDate(0, 0, -7), now, 10)
	if err != nil {
		t.Fatal(err)
	}
	want := []HotCategory{
		{"us", "cameras", 2},
		{"us", "sensors", 2},  // both restock dates have come
		{"us", "switches", 1}, // the most recent sell-out of the ones
		{"eu", "cameras", 1},
		{"us", "routers", 1},
		{"us", "remote-access", 1}, // nothing sold out, so it comes after those that did
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("got  %v\nwant %v", got, want)
	}

	if got, _ := s.HotCategories(ctx, now.Add(-24*time.Hour), now.AddDate(0, 0, -7), now, 2); len(got) != 2 || got[1].Category != "sensors" {
		t.Errorf("limit 2: %v", got)
	}
}
