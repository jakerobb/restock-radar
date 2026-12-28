package store

import (
	"context"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

// The last 30 days' price drops (not rises) and pre-order openings, each with what the UI shows of it.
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
	seen(now.Add(-2*time.Hour), "SoldOut", 9500, 11000)     // a rise
	seen(now.Add(-1*time.Hour), "PreOrderRegister", 9500, 11000)

	drops, preorders, err := s.RecentNews(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	key := [2]string{"us", "v1"}
	if d := drops[key]; len(d) != 1 || !d[0].At.Equal(now.Add(-29*24*time.Hour)) || d[0].FromCents != 11000 || d[0].ToCents != 9000 || !d[0].Sale {
		t.Errorf("drops = %+v, want the one sale in the last 30 days, from $110 to $90", d)
	}
	if p := preorders[key]; len(p) != 1 || !p[0].Equal(now.Add(-time.Hour)) {
		t.Errorf("pre-orders opened = %v, want an hour ago", p)
	}
}
