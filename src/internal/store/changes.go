package store

import (
	"slices"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

// ChangeWindow is how far back from a variant's latest change its other changes still count as part of
// it: a store often rolls out one change (a sale ending, a surcharge) in a few steps across several polls.
const ChangeWindow = 60 * time.Minute

// DescribeChange says in a few words what a variant's latest change was, from the events recorded in the
// ChangeWindow ending at it, oldest first. The status is the newest status or pre-order queue event, so a
// variant that went out of stock and came back reads "Back in stock". Price events are judged on their net effect, from the
// oldest event's old values to the newest event's new values, so a sale that ends and a surcharge that is
// added read together ("Sale ended, memory surcharge added") and changes that cancel out say nothing. A
// status comes first, then the price. It is empty when there is nothing to go on.
func DescribeChange(events []Event) string {
	var status *Event
	var prices []Event
	for i, e := range events {
		switch e.Kind {
		case KindStatus, KindPreOrderQueue:
			status = &events[i]
		case KindPrice:
			prices = append(prices, e)
		}
	}
	var parts []string
	if status != nil {
		parts = append(parts, describeStatusChange(*status))
	}
	if len(prices) > 0 {
		if p := describePriceEvents(prices); p != "" {
			parts = append(parts, p)
		}
	}
	if len(parts) == 0 {
		// Everything cancelled out; fall back to the latest event on its own.
		if len(events) == 0 {
			return ""
		}
		if last := events[len(events)-1]; last.Kind == KindStatus || last.Kind == KindPreOrderQueue {
			return describeStatusChange(last)
		} else if last.Kind == KindPrice {
			return describePriceChange(last)
		}
		return ""
	}
	return joinPhrases(parts)
}

// joinPhrases reads phrases as one sentence: "Sale ended, memory surcharge added".
func joinPhrases(parts []string) string {
	out := slices.Clone(parts)
	for i := 1; i < len(out); i++ {
		out[i] = strings.ToLower(out[i][:1]) + out[i][1:]
	}
	return strings.Join(out, ", ")
}

// describePriceEvents describes the net effect of a variant's price events, oldest first. It is empty when
// several events cancel out.
func describePriceEvents(events []Event) string {
	if len(events) == 1 {
		return describePriceChange(events[0])
	}
	first, last := events[0], events[len(events)-1]
	net := Event{
		Kind:                 KindPrice,
		OldPriceCents:        first.OldPriceCents,
		NewPriceCents:        last.NewPriceCents,
		OldRegularPriceCents: first.OldRegularPriceCents,
		NewRegularPriceCents: last.NewRegularPriceCents,
		OldTotalCents:        first.OldTotalCents,
		NewTotalCents:        last.NewTotalCents,
		OldSurchargeTypes:    first.OldSurchargeTypes,
		NewSurchargeTypes:    last.NewSurchargeTypes,
	}
	if parts := pricePhrases(net); len(parts) > 0 {
		return joinPhrases(parts)
	}
	switch priceDirection(net) {
	case "":
		return ""
	case "up":
		return "Price increased"
	default:
		return "Price decreased"
	}
}

// describeStatusChange says what a status or pre-order queue event did.
func describeStatusChange(e Event) string {
	switch e.NewStatus {
	case unistore.StatusAvailable:
		if e.OldStatus == unistore.StatusSoldOut {
			return "Back in stock"
		}
		return "In stock"
	case unistore.StatusSoldOut:
		return "Out of stock"
	case unistore.StatusComingSoon:
		return "Coming soon"
	case unistore.StatusPreOrderRegister:
		switch {
		case e.NewQueueFull:
			return "Pre-orders full"
		case e.Kind == KindPreOrderQueue:
			return "Pre-orders reopened"
		}
		return "Available for pre-order"
	case unistore.StatusRegionNotAvailable:
		return "Distributors only"
	}
	return "Status changed"
}

func describePriceChange(e Event) string {
	if parts := pricePhrases(e); len(parts) > 0 {
		return joinPhrases(parts)
	}
	switch priceDirection(e) {
	case "up":
		return "Price increased"
	case "down":
		return "Price decreased"
	}
	return "Price changed"
}

// pricePhrases lists what a price event did besides moving the price: a sale starting or ending, and
// surcharges coming or going.
func pricePhrases(e Event) []string {
	var parts []string
	wasOnSale := onSale(e.OldPriceCents, e.OldRegularPriceCents)
	isOnSale := onSale(e.NewPriceCents, e.NewRegularPriceCents)
	switch {
	case !wasOnSale && isOnSale:
		parts = append(parts, "Now on sale")
	case wasOnSale && !isOnSale:
		parts = append(parts, "Sale ended")
	}
	added, removed := typesNotIn(e.OldSurchargeTypes, e.NewSurchargeTypes), typesNotIn(e.NewSurchargeTypes, e.OldSurchargeTypes)
	switch {
	case len(added) > 0 && len(removed) == 0:
		parts = append(parts, surchargeList(added)+" added")
	case len(removed) > 0 && len(added) == 0:
		parts = append(parts, surchargeList(removed)+" removed")
	case len(added)+len(removed) > 0:
		parts = append(parts, "Surcharges changed")
	}
	return parts
}

// priceDirection is "up" or "down" for the change in what the variant costs (the total with surcharges when
// both sides know it), and "" when the two are equal or either is unknown.
func priceDirection(e Event) string {
	oldCents, newCents := e.OldPriceCents, e.NewPriceCents
	if e.OldTotalCents != nil && e.NewTotalCents != nil {
		oldCents, newCents = e.OldTotalCents, e.NewTotalCents
	}
	switch {
	case oldCents == nil || newCents == nil || *oldCents == *newCents:
		return ""
	case *newCents > *oldCents:
		return "up"
	}
	return "down"
}

// onSale reports whether a price is a sale price: a regular price is known and is higher.
func onSale(price, regular *int64) bool {
	return price != nil && regular != nil && *regular > *price
}

// typesNotIn returns the surcharge types in b but not in a.
func typesNotIn(a, b []string) []string {
	var out []string
	for _, t := range b {
		if !slices.Contains(a, t) {
			out = append(out, t)
		}
	}
	return out
}

// surchargeList names surcharge types as the start of a sentence: "Memory surcharge", "Memory and Tariff surcharges".
func surchargeList(types []string) string {
	if len(types) == 1 {
		return types[0] + " surcharge"
	}
	return strings.Join(types[:len(types)-1], ", ") + " and " + types[len(types)-1] + " surcharges"
}
