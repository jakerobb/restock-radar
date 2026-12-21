package store

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"
)

// A variant's restocks are told two ways, from the same StockSummary. A
// restock or sell-out event's context is worked out once, as of that moment,
// and stored with it for its notification. A variant's row says it as of the
// moment it is read: the API sends each variant's recent restocks and the UI
// works the sentence out in the browser (ui/src/lib/stockSummary.ts), so that
// "in the last 24 hours" always ends now, even on the published site. The two
// are kept in step by the cases in testdata/stock_summary.json, which both
// run.

// Restock is a spell in stock: from the status event that brought a variant
// back into stock to the one that took it out again.
type Restock struct {
	At time.Time `json:"at"`
	// EndedAt is when it went out of stock again, and EndedStatus what it went
	// to ("SoldOut", ...); both are empty while it is still in stock.
	EndedAt     time.Time `json:"ended_at,omitzero"`
	EndedStatus string    `json:"ended_status,omitempty"`
	// Inferred marks a restock no read saw (see Event.Inferred): it came and
	// went between two reads, so how long it lasted is a guess.
	Inferred bool `json:"inferred,omitempty"`
	// Launch marks the variant going on sale, from coming soon or pre-order,
	// rather than coming back.
	Launch bool `json:"launch,omitempty"`
}

func (r Restock) ended() bool { return !r.EndedAt.IsZero() }

// restocksOf pairs status events, of any number of variants and oldest first,
// into restocks, in the order they began. A sell-out with no restock before it
// (the variant was in stock when first seen, or the restock is older than the
// events given) is left out.
func restocksOf(events []eventFacts) []Restock {
	open := map[[2]string]int{} // region and variant → index of its restock that hasn't ended
	var out []Restock
	for _, f := range events {
		k := [2]string{f.region, f.variant}
		switch {
		case f.isRestock():
			open[k] = len(out)
			out = append(out, Restock{At: f.at, Inferred: f.inferred, Launch: f.isLaunch()})
		case f.isSellout():
			if i, ok := open[k]; ok {
				out[i].EndedAt, out[i].EndedStatus = f.at, f.newStatus
				delete(open, k)
			}
		}
	}
	return out
}

// StockSummary says, as of now, how a variant's restocks have gone: a sentence
// or two, or nothing when there's nothing worth saying. restocks are the
// variant's, oldest first and none beginning after now; region are those of
// every variant in its region (at least those of the last 30 days); firstSeen
// is when the variant was first tracked.
//
// After a restock ends it says how long that one lasted. It says how often the
// variant has come back lately, not counting its launch. While it is in stock it says how soon it is
// likely to sell out, from its own recent restocks (or, with too few of those
// to go on, the region's). Restock lengths split in two: a small batch is gone
// in minutes, a real shipment lasts hours or days. A median lands between the
// two and describes neither, so when enough recent restocks sold out quickly
// it says how many did; only otherwise does it give the median. In the 30 days
// to December 3, 2026, 18% of restocks were gone within 30 minutes and 42%
// within 2 hours.
func StockSummary(now, firstSeen time.Time, restocks, region []Restock) string {
	if len(restocks) == 0 {
		return ""
	}
	last := restocks[len(restocks)-1]
	var parts []string
	if last.ended() {
		switch {
		case last.Inferred:
			parts = append(parts, "Back in stock and sold out again between checks.")
		case last.EndedStatus == "SoldOut":
			parts = append(parts, "Sold out after "+about(last.EndedAt.Sub(last.At))+".")
		default:
			parts = append(parts, "In stock for "+about(last.EndedAt.Sub(last.At))+".")
		}
	}
	day, month := 0, 0
	for _, r := range restocks {
		if !r.Launch && r.At.After(now.Add(-restockLookback)) {
			month++
			if r.At.After(now.Add(-24 * time.Hour)) {
				day++
			}
		}
	}
	switch {
	case day > 1:
		parts = append(parts, fmt.Sprintf("Back in stock %d times in the last 24 hours.", day))
	case month > 1:
		parts = append(parts, fmt.Sprintf("Back in stock %d times in the last 30 days.", month))
	case !last.ended() && !last.Launch && last.At.Equal(now) && now.Sub(firstSeen) >= restockLookback:
		// Said only of a restock as it happens: later, it is no longer news.
		parts = append(parts, "First restock in 30 days.")
	}
	if last.ended() {
		return strings.Join(parts, " ")
	}
	if d := restockDurations(restocks, now.Add(-variantRestockLookback)); len(d) >= minRestocks {
		d = d[max(0, len(d)-recentRestocks):]
		switch quick := quickSellouts(d); {
		case quick == len(d):
			parts = append(parts, fmt.Sprintf("Its last %d restocks all sold out within %s.", len(d), within))
		case oftenQuick(quick, len(d)):
			parts = append(parts, fmt.Sprintf("%d of its last %d restocks sold out within %s.", quick, len(d), within))
		default:
			parts = append(parts, "It usually stays in stock for "+about(median(d))+".")
		}
	} else if d := restockDurations(region, now.Add(-regionRestockLookback)); len(d) >= minRestocks {
		if quick := quickSellouts(d); oftenQuick(quick, len(d)) {
			pct := int(math.Round(100 * float64(quick) / float64(len(d))))
			parts = append(parts, fmt.Sprintf("In this region, %d%% of restocks in the last 30 days sold out within %s.", pct, within))
		} else {
			parts = append(parts, "Restocks in this region usually last "+about(median(d))+".")
		}
	}
	return strings.Join(parts, " ")
}

// within is quickSellout in words.
var within = strings.TrimPrefix(about(quickSellout), "about ")

// quickSellouts is how many of d are within quickSellout.
func quickSellouts(d []time.Duration) int {
	n := 0
	for _, x := range d {
		if x <= quickSellout {
			n++
		}
	}
	return n
}

// oftenQuick reports whether quick of n restocks selling out quickly is
// enough to say so rather than give the median: at least a third.
func oftenQuick(quick, n int) bool { return quick > 0 && 3*quick >= n }

// restockDurations is how long each restock that began at or after since
// lasted, of those that have ended, in the order they began. An inferred
// restock is left out: when it began is a guess.
func restockDurations(restocks []Restock, since time.Time) []time.Duration {
	var out []time.Duration
	for _, r := range restocks {
		if r.ended() && !r.Inferred && !r.At.Before(since) {
			out = append(out, r.EndedAt.Sub(r.At))
		}
	}
	return out
}

// RecentRestocks are the restocks the UI needs to say, as of whenever it is
// read, what StockSummary would: each variant's that began within
// variantRestockLookback of now (by region and variant id), and each region's
// that began within regionRestockLookback, ended and weren't inferred, which
// are all its figures are worked out from. A restock that began earlier is
// left out, even if it ended since or hasn't yet: it is too old to count.
func (s *Store) RecentRestocks(ctx context.Context, now time.Time) (byVariant map[[2]string][]Restock, byRegion map[string][]Restock, err error) {
	events, err := queryFacts(ctx, s.db, `kind = ? AND ts >= ?`, KindStatus, ts(now.Add(-variantRestockLookback)))
	if err != nil {
		return nil, nil, fmt.Errorf("reading status events: %w", err)
	}
	// The variant each restock is of, in the same order as restocksOf's.
	var of []eventFacts
	for _, f := range events {
		if f.isRestock() {
			of = append(of, f)
		}
	}
	byVariant, byRegion = map[[2]string][]Restock{}, map[string][]Restock{}
	for i, r := range restocksOf(events) {
		f := of[i]
		byVariant[[2]string{f.region, f.variant}] = append(byVariant[[2]string{f.region, f.variant}], r)
		if r.ended() && !r.Inferred && !r.At.Before(now.Add(-regionRestockLookback)) {
			byRegion[f.region] = append(byRegion[f.region], r)
		}
	}
	return byVariant, byRegion, nil
}
