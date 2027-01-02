package store

import (
	"context"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

// The last 30 days' price drops, price increases and pre-order openings, each with what the UI shows of it.
func TestRecentNews(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now().Truncate(time.Second)
	seen := func(at time.Time, status string, price int64, regular int64) {
		t.Helper()
		p := product(status, price)
		if regular > 0 {
			p.Variants[0].RegularPrice = &unistore.Money{Amount: regular, Currency: "USD"}
		}
		if _, err := s.Apply(ctx, "us", p, at); err != nil {
			t.Fatal(err)
		}
	}
	seen(now.Add(-33*24*time.Hour), "SoldOut", 12000, 0)
	seen(now.Add(-31*24*time.Hour), "SoldOut", 11000, 0)    // a drop, but too long ago
	seen(now.Add(-29*24*time.Hour), "SoldOut", 9000, 11000) // on sale
	seen(now.Add(-2*time.Hour), "SoldOut", 9500, 11000)     // an increase, though still on sale
	seen(now.Add(-1*time.Hour), "PreOrderRegister", 9500, 11000)

	recent, err := s.RecentNews(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	got := recent[[2]string{"us", "v1"}]
	if d := got.PriceDrops; len(d) != 1 || !d[0].At.Equal(now.Add(-29*24*time.Hour)) || d[0].FromCents != 11000 || d[0].ToCents != 9000 || !d[0].Sale {
		t.Errorf("drops = %+v, want the one sale in the last 30 days, from $110 to $90", d)
	}
	if i := got.PriceIncreases; len(i) != 1 || !i[0].At.Equal(now.Add(-2*time.Hour)) || i[0].FromCents != 9000 || i[0].ToCents != 9500 {
		t.Errorf("increases = %+v, want the one from $90 to $95", i)
	}
	if p := got.PreordersOpened; len(p) != 1 || !p[0].Equal(now.Add(-time.Hour)) {
		t.Errorf("pre-orders opened = %v, want an hour ago", p)
	}
}
