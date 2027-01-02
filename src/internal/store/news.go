package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

// newsLookback is how far back RecentNews looks: the 30 days that the Events
// page covers (EVENTS_WINDOW in ui/src/lib/news.ts).
const newsLookback = 30 * 24 * time.Hour

// PriceChange is a price event that lowered or raised what a variant costs out
// the door.
type PriceChange struct {
	At time.Time `json:"at"`
	// FromCents and ToCents are the out-the-door price before and after: the
	// price plus surcharges, or the price alone for an event recorded without
	// both totals.
	FromCents int64 `json:"from_cents"`
	ToCents   int64 `json:"to_cents"`
	// Sale is set when the store showed the new price as a sale, under a
	// struck-through regular price.
	Sale bool `json:"sale,omitempty"`
	// Context says whether it was notable ("Lowest price in 90 days."); empty
	// when not.
	Context string `json:"context,omitempty"`
}

// News is what happened to a variant lately, besides restocks: oldest first
// each.
type News struct {
	PriceDrops     []PriceChange
	PriceIncreases []PriceChange
	// PreordersOpened are when the store started taking pre-orders for it.
	PreordersOpened []time.Time
}

// RecentNews is the news of each variant (by region and variant id) within
// newsLookback of now. Restocks are RecentRestocks'.
func (s *Store) RecentNews(ctx context.Context, now time.Time) (map[[2]string]News, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT ts, region, variant_id, kind, old_status, new_status, old_price_cents, new_price_cents,
			new_regular_price_cents, old_total_cents, new_total_cents, COALESCE(context, '')
		FROM events WHERE kind IN (?, ?) AND ts >= ? ORDER BY id`,
		KindPrice, KindStatus, ts(now.Add(-newsLookback)))
	if err != nil {
		return nil, fmt.Errorf("reading recent events: %w", err)
	}
	defer func() { _ = rows.Close() }()
	recent := map[[2]string]News{}
	for rows.Next() {
		var at, region, variant, kind, oldStatus, newStatus, note string
		var oldPrice, newPrice, newRegular, oldTotal, newTotal *int64
		if err := rows.Scan(&at, &region, &variant, &kind, &oldStatus, &newStatus, &oldPrice, &newPrice,
			&newRegular, &oldTotal, &newTotal, &note); err != nil {
			return nil, err
		}
		t, err := time.Parse(time.RFC3339, at)
		if err != nil {
			return nil, fmt.Errorf("event time %q: %w", at, err)
		}
		key := [2]string{region, variant}
		n := recent[key]
		switch kind {
		case KindStatus:
			if newStatus == unistore.StatusPreOrderRegister && oldStatus != unistore.StatusPreOrderRegister {
				n.PreordersOpened = append(n.PreordersOpened, t)
			}
		case KindPrice:
			// Totals when both were recorded, so a surcharge going or coming counts too; else prices.
			from, to := oldTotal, newTotal
			if from == nil || to == nil {
				from, to = oldPrice, newPrice
			}
			if from == nil || to == nil {
				continue
			}
			change := PriceChange{
				At: t, FromCents: *from, ToCents: *to, Context: note,
				Sale: newRegular != nil && newPrice != nil && *newRegular > *newPrice,
			}
			switch {
			case *to < *from:
				n.PriceDrops = append(n.PriceDrops, change)
			case *to > *from:
				n.PriceIncreases = append(n.PriceIncreases, change)
			}
		}
		recent[key] = n
	}
	return recent, rows.Err()
}
