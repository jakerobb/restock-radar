package store

import (
	"context"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

// Only products announced as new, and lately, are new: not those tracked silently, nor those found long ago.
func TestNewProducts(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now().Truncate(time.Second)
	found := func(id string, announce bool, at time.Time) {
		t.Helper()
		p := &unistore.Product{ID: id, Slug: id, Title: id, Variants: []unistore.Variant{
			{ID: id + "-v", SKU: id, Status: "Available", Price: &unistore.Money{Amount: 100, Currency: "USD"}}}}
		if _, err := s.Discover(ctx, "us", p, announce, at); err != nil {
			t.Fatal(err)
		}
	}
	found("silent", false, now.Add(-time.Hour))
	found("fresh", true, now.Add(-2*time.Hour))
	found("old", true, now.Add(-newProductLookback-time.Hour))

	got, err := s.NewProducts(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || !got[[2]string{"us", "fresh"}].Equal(now.Add(-2*time.Hour)) {
		t.Errorf("NewProducts = %v, want only the one announced lately, with when", got)
	}
}
