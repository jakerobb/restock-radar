package notify

import (
	"fmt"
	"strings"

	"github.com/jakerobb/restock-radar/internal/store"
)

// Price reasons, as one subscriber's grouped price alert names them.
const (
	reasonSaleStarted      = "sale_started"
	reasonSaleEnded        = "sale_ended"
	reasonSurchargeAdded   = "surcharge_added"
	reasonSurchargeRemoved = "surcharge_removed"
	reasonDecreased        = "decreased"
	reasonIncreased        = "increased"
	reasonChanged          = "changed"
)

// priceReason says what a price event was, as priceEvent's title does, but
// coarser: a change to both the price and the surcharges, or to their amounts,
// is the direction the total moved.
func priceReason(e store.Event) string {
	baseChanged := !equalPtr(e.OldPriceCents, e.NewPriceCents) || !equalPtr(e.OldRegularPriceCents, e.NewRegularPriceCents)
	added, removed := diffTypes(e.OldSurchargeTypes, e.NewSurchargeTypes), diffTypes(e.NewSurchargeTypes, e.OldSurchargeTypes)
	oldSur, newSur := surchargeAmount(e.OldPriceCents, e.OldTotalCents), surchargeAmount(e.NewPriceCents, e.NewTotalCents)
	surchargeChanged := len(added)+len(removed) > 0 || (oldSur != nil && newSur != nil && *oldSur != *newSur)
	wasOnSale, isOnSale := onSale(e.OldPriceCents, e.OldRegularPriceCents), onSale(e.NewPriceCents, e.NewRegularPriceCents)
	switch {
	case !baseChanged && surchargeChanged && len(added) > 0 && len(removed) == 0:
		return reasonSurchargeAdded
	case !baseChanged && surchargeChanged && len(removed) > 0 && len(added) == 0:
		return reasonSurchargeRemoved
	case !surchargeChanged && !wasOnSale && isOnSale:
		return reasonSaleStarted
	case !surchargeChanged && wasOnSale && !isOnSale:
		return reasonSaleEnded
	}
	return direction(e.TotalOld(), e.TotalNew())
}

// groupTitles are the titles of a grouped price alert, by the reason all of
// its events share; %s is what they are on ("14 of your products").
var groupTitles = map[string]string{
	reasonSaleStarted:      "Sale started on %s",
	reasonSaleEnded:        "Sale ended on %s",
	reasonSurchargeAdded:   "Surcharge added to %s",
	reasonSurchargeRemoved: "Surcharge removed from %s",
	reasonDecreased:        "Price dropped on %s",
	reasonIncreased:        "Price increased on %s",
	reasonChanged:          "Prices changed on %s",
}

// groupLines is how many events a grouped alert lists before "and N more".
const groupLines = 4

// FromEvents renders several price events for one subscriber as one alert,
// "Sale ended on 14 of your products", listing the first few. One event is
// rendered as FromEvent renders it. link gives an event's product page; the
// alert opens the first event's. A variant that changed more than once is
// listed at its latest change. tagged is as for FromEvent.
func FromEvents(events []store.Event, link func(store.Event) string, tagged bool) Message {
	latest := make(map[string]int, len(events))
	var order []store.Event
	for _, e := range events {
		key := e.Region + "/" + e.VariantID
		if i, ok := latest[key]; ok {
			order[i] = e
			continue
		}
		latest[key] = len(order)
		order = append(order, e)
	}
	if len(order) == 1 {
		return FromEvent(order[0], link(order[0]), tagged)
	}

	reason := ""
	products := map[string]bool{}
	for _, e := range order {
		products[e.Region+"/"+e.ProductID] = true
		switch r := priceReason(e); {
		case reason == "":
			reason = r
		case reason != r:
			reason = reasonChanged
		}
	}
	what := plural(len(products), "product")
	what = strings.Replace(what, " ", " of your ", 1)
	if len(products) == 1 {
		e := order[0]
		what = fmt.Sprintf("%s of %s", plural(len(order), "variant"), regionTag(e.Region, tagged)+e.ProductTitle)
	}

	lines := make([]string, 0, groupLines+1)
	for i, e := range order {
		if i == groupLines {
			lines = append(lines, fmt.Sprintf("And %d more.", len(order)-groupLines))
			break
		}
		lines = append(lines, fmt.Sprintf("%s: %s → %s", name(e, tagged), money(e.TotalOld(), e.Currency), money(e.TotalNew(), e.Currency)))
	}
	tags := []string{"moneybag"}
	if reason == reasonDecreased || reason == reasonSaleStarted || reason == reasonSurchargeRemoved {
		tags = []string{"chart_with_downwards_trend"}
	}
	return Message{
		Title: fmt.Sprintf(groupTitles[reason], what),
		Body:  strings.Join(lines, "\n"),
		Click: link(order[0]),
		Tags:  tags,
	}
}

// FromNewProducts renders several new-product events for one subscriber as one
// alert, "5 new products", listing the first few with what newProductBody
// says of each. One event is rendered as FromEvent renders it. link gives an
// event's product page; the alert opens the first event's. tagged is as for
// FromEvent.
func FromNewProducts(events []store.Event, link func(store.Event) string, tagged bool) Message {
	if len(events) == 1 {
		return FromEvent(events[0], link(events[0]), tagged)
	}
	lines := make([]string, 0, groupLines+1)
	for i, e := range events {
		if i == groupLines {
			lines = append(lines, fmt.Sprintf("And %d more.", len(events)-groupLines))
			break
		}
		lines = append(lines, regionTag(e.Region, tagged)+e.ProductTitle+": "+newProductBody(e))
	}
	return Message{
		Title: fmt.Sprintf("%d new products", len(events)),
		Body:  strings.Join(lines, "\n"),
		Click: link(events[0]),
		Tags:  []string{"new"},
	}
}
