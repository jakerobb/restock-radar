package store

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

// An event's context is a sentence or two saying whether it is notable, worked
// out from the history recorded before it, and stored with it so that a retried
// notification, the API and the UI all say the same thing.
//
// A restock or a sell-out says how the variant's restocks have gone, as of that
// moment: see StockSummary. The first restock in a while says how long the
// variant was in stock before it sold out: see stockBefore.
//
// A price change compares the base price, without surcharges: totals were only
// recorded from November 2026, and a surcharge would make a price look like a
// new high. It says how far below the regular price a sale is, how long a sale
// that ended lasted, and whether the price is the lowest or highest yet.
const (
	// restockLookback is how far back restocks are counted ("4 times in the last 30 days").
	restockLookback = 30 * 24 * time.Hour
	// variantRestockLookback and regionRestockLookback are how far back
	// restocks that have ended count towards how long one usually lasts;
	// minRestocks is how many it takes.
	variantRestockLookback = 90 * 24 * time.Hour
	regionRestockLookback  = 30 * 24 * time.Hour
	minRestocks            = 3
	// recentRestocks is how many of a variant's latest restocks that ended
	// are looked at; a restock that ended within quickSellout sold out
	// quickly, and when at least a third of them did, that's what is said.
	recentRestocks = 10
	quickSellout   = 30 * time.Minute
	// minKnownInStock is how long a variant that was in stock when first seen
	// must have stayed so before "at least" that long is worth saying.
	minKnownInStock = 24 * time.Hour
	// minTracked is how long a variant must have been tracked before its price
	// is called the lowest or highest yet, and lowPriceLookback the window of
	// "lowest in 90 days" (which also needs that long tracked).
	minTracked       = 30 * 24 * time.Hour
	lowPriceLookback = 90 * 24 * time.Hour
)

// eventFacts is what working out a context needs of an event.
type eventFacts struct {
	id                     int64
	at                     time.Time
	region, variant        string
	kind                   string
	oldStatus, newStatus   string
	oldPrice, newPrice     *int64
	oldRegular, newRegular *int64
	// missing is true when the event was recorded without a context.
	missing bool
	// inferred is Event.Inferred.
	inferred bool
}

func factsOf(e Event) eventFacts {
	return eventFacts{
		id: e.ID, at: e.Timestamp, region: e.Region, variant: e.VariantID, kind: e.Kind,
		oldStatus: e.OldStatus, newStatus: e.NewStatus,
		oldPrice: e.OldPriceCents, newPrice: e.NewPriceCents,
		oldRegular: e.OldRegularPriceCents, newRegular: e.NewRegularPriceCents,
		inferred: e.Inferred,
	}
}

func (f eventFacts) isRestock() bool {
	return f.kind == KindStatus && f.newStatus == available && f.oldStatus != available
}

// isLaunch reports whether f put a variant on sale for the first time: a
// restock from coming soon or pre-order. We have not seen the store put a
// variant that had sold out back to coming soon.
func (f eventFacts) isLaunch() bool {
	return f.isRestock() && (f.oldStatus == unistore.StatusComingSoon || f.oldStatus == unistore.StatusPreOrderRegister)
}

// isSellout reports whether f took a variant out of stock: sold out, or any other status.
func (f eventFacts) isSellout() bool {
	return f.kind == KindStatus && f.oldStatus == available && f.newStatus != available
}

// hasContext reports whether an event of this kind can have a context.
func (f eventFacts) hasContext() bool { return f.isRestock() || f.isSellout() || f.kind == KindPrice }

// eventContext works out e's context. variant is the variant's earlier events
// and region the region's earlier status events (at least those within
// regionRestockLookback), both oldest first; firstSeen is when the variant was
// first tracked.
func eventContext(e eventFacts, variant, region []eventFacts, firstSeen time.Time) string {
	switch {
	case e.isRestock() || e.isSellout():
		// Said at the moment of the event, of the variant's restocks up to and including it.
		before := stockBefore(e, variant, firstSeen)
		if before != "" {
			// Its own last spell in stock says more than how long others' last.
			region = nil
		}
		return strings.TrimSpace(before + " " + StockSummary(e.at, restocksOf(append(slices.Clone(variant), e)), restocksOf(region)))
	case e.kind == KindPrice:
		return priceContext(e, variant, firstSeen)
	}
	return ""
}

// stockBefore says, of a restock, how long the variant had been in stock
// before it sold out ("It had been in stock for 45 days before that."), so that
// a short gap in a long supply doesn't read as a rare restock. It is "" when the
// variant came back at another time within restockLookback, which StockSummary
// counts instead, or has been out of stock for longer than that, or when we
// don't know. variant is the variant's earlier events, oldest first.
func stockBefore(e eventFacts, variant []eventFacts, firstSeen time.Time) string {
	if !e.isRestock() || e.isLaunch() {
		return ""
	}
	since := e.at.Add(-restockLookback)
	var statuses []eventFacts
	for _, f := range variant {
		if f.kind != KindStatus {
			continue
		}
		if f.isRestock() && !f.isLaunch() && f.at.After(since) {
			return ""
		}
		statuses = append(statuses, f)
	}
	if len(statuses) == 0 {
		return ""
	}
	out := statuses[len(statuses)-1]
	if !out.isSellout() || !out.at.After(since) {
		return ""
	}
	began, atLeast := firstSeen, "at least "
	if len(statuses) > 1 {
		in := statuses[len(statuses)-2]
		if !in.isRestock() || in.inferred {
			return ""
		}
		began, atLeast = in.at, ""
	}
	lasted := out.at.Sub(began)
	if atLeast != "" && lasted < minKnownInStock {
		return ""
	}
	return "It had been in stock for " + atLeast + strings.TrimPrefix(about(lasted), "about ") + " before that."
}

func median(d []time.Duration) time.Duration {
	s := slices.Clone(d)
	slices.Sort(s)
	if n := len(s); n%2 == 1 {
		return s[n/2]
	}
	return (s[len(s)/2-1] + s[len(s)/2]) / 2
}

func priceContext(e eventFacts, variant []eventFacts, firstSeen time.Time) string {
	if e.oldPrice == nil || e.newPrice == nil || *e.oldPrice == *e.newPrice {
		return "" // a change in the surcharges or the regular price alone
	}
	down := *e.newPrice < *e.oldPrice
	var parts []string
	wasOnSale, isOnSale := onSale(e.oldPrice, e.oldRegular), onSale(e.newPrice, e.newRegular)
	switch {
	case isOnSale && down:
		if off := int(math.Round(100 * float64(*e.newRegular-*e.newPrice) / float64(*e.newRegular))); off > 0 {
			parts = append(parts, fmt.Sprintf("%d%% off the regular price.", off))
		}
	case wasOnSale && !isOnSale:
		// The sale began at the latest event that started it, or before the
		// variant was first seen.
		lasted := "more than " + strings.TrimPrefix(about(e.at.Sub(firstSeen)), "about ")
		for _, f := range variant {
			if f.kind == KindPrice && !onSale(f.oldPrice, f.oldRegular) && onSale(f.newPrice, f.newRegular) {
				lasted = about(e.at.Sub(f.at))
			}
		}
		parts = append(parts, "Back to the regular price after "+lasted+".")
	}

	tracked := e.at.Sub(firstSeen)
	if tracked < minTracked {
		return strings.Join(parts, " ")
	}
	// The prices held before this event: the first price event's old price
	// from when the variant was first seen, then each one's new price.
	type held struct {
		from  time.Time
		price *int64
	}
	var history []held
	for _, f := range variant {
		if f.kind != KindPrice {
			continue
		}
		if len(history) == 0 {
			history = append(history, held{firstSeen, f.oldPrice})
		}
		history = append(history, held{f.at, f.newPrice})
	}
	if len(history) == 0 {
		history = append(history, held{firstSeen, e.oldPrice})
	}
	var low, high, recentLow *int64
	for i, h := range history {
		if h.price == nil {
			continue
		}
		if low == nil || *h.price < *low {
			low = h.price
		}
		if high == nil || *h.price > *high {
			high = h.price
		}
		// Held at some point in the lookback: it ended after the lookback began.
		if i == len(history)-1 || history[i+1].from.After(e.at.Add(-lowPriceLookback)) {
			if recentLow == nil || *h.price < *recentLow {
				recentLow = h.price
			}
		}
	}
	began := firstSeen.UTC().Format("January 2006")
	switch {
	case down && low != nil && *e.newPrice < *low:
		parts = append(parts, "Lowest price since tracking began in "+began+".")
	case down && low != nil && *e.newPrice == *low:
		parts = append(parts, "Matches the lowest price since tracking began in "+began+".")
	case down && tracked >= lowPriceLookback && recentLow != nil && *e.newPrice < *recentLow:
		parts = append(parts, "Lowest price in 90 days.")
	case !down && high != nil && *e.newPrice > *high:
		parts = append(parts, "Highest price since tracking began in "+began+".")
	}
	return strings.Join(parts, " ")
}

// about says roughly how long d is: "a few minutes", "about 25 minutes",
// "about 3 hours", "about 4 days".
func about(d time.Duration) string {
	switch {
	case d < 5*time.Minute:
		return "a few minutes"
	case d < 90*time.Minute:
		m := int(math.Round(d.Minutes()))
		if m >= 10 {
			m = int(math.Round(float64(m)/5)) * 5
		}
		return "about " + plural(m, "minute")
	case d < 48*time.Hour:
		return "about " + plural(int(math.Round(d.Hours())), "hour")
	}
	return "about " + plural(int(math.Round(d.Hours()/24)), "day")
}

func plural(n int, unit string) string {
	if n == 1 {
		return "1 " + unit
	}
	return fmt.Sprintf("%d %ss", n, unit)
}

// querier is a *sql.DB or *sql.Tx.
type querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

const factsSelect = `SELECT id, ts, region, variant_id, kind, old_status, new_status,
	old_price_cents, new_price_cents, old_regular_price_cents, new_regular_price_cents, context IS NULL, inferred FROM events`

func queryFacts(ctx context.Context, q querier, where string, args ...any) ([]eventFacts, error) {
	rows, err := q.QueryContext(ctx, factsSelect+" WHERE "+where+" ORDER BY id", args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []eventFacts
	for rows.Next() {
		var f eventFacts
		var at string
		if err := rows.Scan(&f.id, &at, &f.region, &f.variant, &f.kind, &f.oldStatus, &f.newStatus,
			&f.oldPrice, &f.newPrice, &f.oldRegular, &f.newRegular, &f.missing, &f.inferred); err != nil {
			return nil, err
		}
		f.at, _ = time.Parse(time.RFC3339, at)
		out = append(out, f)
	}
	return out, rows.Err()
}

// contextBeforeInsert works out the context of an event about to be recorded,
// from what is recorded already.
func contextBeforeInsert(ctx context.Context, q querier, e Event) (string, error) {
	f := factsOf(e)
	if !f.hasContext() {
		return "", nil
	}
	var first string
	if err := q.QueryRowContext(ctx, `SELECT first_seen FROM variants WHERE region = ? AND id = ?`, e.Region, e.VariantID).Scan(&first); err != nil {
		return "", fmt.Errorf("reading variant: %w", err)
	}
	firstSeen, _ := time.Parse(time.RFC3339, first)
	variant, err := queryFacts(ctx, q, `region = ? AND variant_id = ?`, e.Region, e.VariantID)
	if err != nil {
		return "", fmt.Errorf("reading variant events: %w", err)
	}
	var region []eventFacts
	if f.isRestock() {
		if region, err = queryFacts(ctx, q, `region = ? AND kind = ? AND ts >= ?`,
			e.Region, KindStatus, ts(e.Timestamp.Add(-regionRestockLookback))); err != nil {
			return "", fmt.Errorf("reading region events: %w", err)
		}
	}
	return eventContext(f, variant, region, firstSeen), nil
}

// FillEventContext works out the context of every event recorded without one,
// from the history before each, as it would have been worked out at the time.
// It returns how many events it filled in.
func (s *Store) FillEventContext(ctx context.Context) (int, error) {
	var todo int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM events WHERE context IS NULL`).Scan(&todo); err != nil {
		return 0, err
	}
	if todo == 0 {
		return 0, nil
	}

	firstSeen := map[variantKey]time.Time{}
	rows, err := s.db.QueryContext(ctx, `SELECT region, id, first_seen FROM variants`)
	if err != nil {
		return 0, err
	}
	for rows.Next() {
		var k variantKey
		var first string
		if err := rows.Scan(&k.region, &k.id, &first); err != nil {
			_ = rows.Close()
			return 0, err
		}
		firstSeen[k], _ = time.Parse(time.RFC3339, first)
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}

	all, err := queryFacts(ctx, s.db, `1 = 1`)
	if err != nil {
		return 0, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	byVariant := map[variantKey][]eventFacts{}
	byRegion := map[string][]eventFacts{}
	for _, f := range all {
		k := variantKey{f.region, f.variant}
		if f.missing {
			c := ""
			if f.hasContext() {
				c = eventContext(f, byVariant[k], byRegion[k.region], firstSeen[k])
			}
			if _, err := tx.ExecContext(ctx, `UPDATE events SET context = ? WHERE id = ?`, c, f.id); err != nil {
				return 0, err
			}
		}
		byVariant[k] = append(byVariant[k], f)
		if f.kind == KindStatus {
			byRegion[k.region] = append(byRegion[k.region], f)
		}
	}
	return todo, tx.Commit()
}
