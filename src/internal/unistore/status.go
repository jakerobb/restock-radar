package unistore

import "strings"

// The store's statuses for a variant that the app knows how to present. The store has others: its own code
// lists Backorder, PreOrderUnlock and Unavailable too, none of which we have seen used.
// When one turns up, the poller warns the owner (see KnownStatus), so it can be given a meaning here and in
// the UI (ui/src/lib/status.ts) before anyone relies on it.
const (
	StatusAvailable  = "Available"
	StatusSoldOut    = "SoldOut"
	StatusComingSoon = "ComingSoon"
	// StatusPreOrderRegister means the store is taking pre-orders: places in line, paid for only when the
	// buyer's unit is ready (see PreOrder). The queue can still be full.
	StatusPreOrderRegister = "PreOrderRegister"
	// StatusRegionNotAvailable means the region's store lists the product but doesn't sell it: its page has a
	// "Find a Distributor" button to Ubiquiti's stock locator in place of Add to Cart. In December 2026 it was
	// on five Singapore products and one in the UK, none of which had had another status.
	StatusRegionNotAvailable = "RegionNotAvailable"
)

// KnownStatus reports whether status is one the app knows how to present. Keep it in step with statusInfo in
// ui/src/lib/status.ts.
func KnownStatus(status string) bool {
	switch status {
	case StatusAvailable, StatusSoldOut, StatusComingSoon, StatusPreOrderRegister, StatusRegionNotAvailable:
		return true
	}
	return false
}

// Availability is when the store expects a variant to be available, as its product's tags say
// ("available:us:usl-g2-gateway-ha-us:date:2026-12-21"). The store's page shows it ("Available Dec 21") while
// the date is still to come, for products coming soon and those up for pre-order, and even some in stock.
type Availability struct {
	// Date is the date the store gives ("2026-12-21"), and Precision how its page words it: "date" ("Dec
	// 21"), "week" (from that week), "month" ("Jan 2027") or "quarter" ("Q1 2027").
	Date      string `json:"date"`
	Precision string `json:"precision"`
}

// AvailableFrom finds in a product's tags when the store expects its variant with sku to be available in the
// region with the store's id (us, ca, ...); nil when they don't say. Tags name the SKU in lower case.
func AvailableFrom(tags []string, region, sku string) *Availability {
	for _, t := range tags {
		parts := strings.Split(t, ":")
		if len(parts) == 5 && parts[0] == "available" && parts[1] == region && strings.EqualFold(parts[2], sku) && parts[3] != "" && parts[4] != "" {
			return &Availability{Date: parts[4], Precision: parts[3]}
		}
	}
	return nil
}
