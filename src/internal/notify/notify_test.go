package notify

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

func TestFromEventStatusBody(t *testing.T) {
	now := time.Date(2026, 10, 7, 12, 0, 0, 0, time.UTC)
	p := func(c int64) *int64 { return &c }
	base := store.Event{Kind: store.KindStatus, Timestamp: now, Currency: "USD", ProductTitle: "Gateway"}

	tests := []struct {
		name   string
		mutate func(*store.Event)
		want   string
	}{
		{"sold out then restocked, price up", func(e *store.Event) {
			e.OldStatus, e.NewStatus = "SoldOut", "Available"
			e.PreviousStateSince = now.Add(-22 * time.Hour)
			e.OldPriceCents, e.NewPriceCents = p(10900), p(12900)
		}, "Was sold out for 22 hours. Price increased to $129.00."},
		{"available for days, same price", func(e *store.Event) {
			e.OldStatus, e.NewStatus = "Available", "SoldOut"
			e.PreviousStateSince = now.Add(-72 * time.Hour)
			e.OldPriceCents, e.NewPriceCents = p(12900), p(12900)
		}, "Was available for 3 days."},
		{"restock, same price", func(e *store.Event) {
			e.OldStatus, e.NewStatus = "SoldOut", "Available"
			e.PreviousStateSince = now.Add(-time.Hour)
			e.OldPriceCents, e.NewPriceCents = p(12900), p(12900)
		}, "Was sold out for 1 hour. Still $129.00."},
		{"restock with context", func(e *store.Event) {
			e.OldStatus, e.NewStatus = "SoldOut", "Available"
			e.PreviousStateSince = now.Add(-time.Hour)
			e.OldPriceCents, e.NewPriceCents = p(12900), p(12900)
			e.Context = "Back in stock 3 times in the last 24 hours. 2 of its last 5 restocks sold out within 30 minutes."
		}, "Was sold out for 1 hour. Back in stock 3 times in the last 24 hours. 2 of its last 5 restocks sold out within 30 minutes. Still $129.00."},
		{"price dropped, first seen baseline", func(e *store.Event) {
			e.OldStatus, e.NewStatus = "SoldOut", "Available"
			e.PreviousStateSince, e.PreviousStateSinceFirstSeen = now.Add(-5*time.Minute), true
			e.OldPriceCents, e.NewPriceCents = p(12900), p(9900)
		}, "Was sold out for at least 5 minutes. Price decreased to $99.00."},
		{"old price unknown (pre-upgrade event)", func(e *store.Event) {
			e.OldStatus, e.NewStatus = "ComingSoon", "Available"
			e.NewPriceCents = p(9900)
		}, "Was coming soon. Now $99.00."},
	}
	for _, tt := range tests {
		e := base
		tt.mutate(&e)
		if got := FromEvent(e, "", false).Body; got != tt.want {
			t.Errorf("%s: got %q, want %q", tt.name, got, tt.want)
		}
	}
}

func TestFromEventNewProduct(t *testing.T) {
	price := int64(19900)
	e := store.Event{Kind: store.KindNew, ProductTitle: "G6 180", NewStatus: "Available", NewPriceCents: &price, Currency: "USD", VariantCount: 1}
	m := FromEvent(e, "https://store.example/p", false)
	if m.Title != "New product! G6 180" || m.Body != "In stock, $199.00." || m.Click != "https://store.example/p" {
		t.Errorf("single variant: %+v", m)
	}

	e.NewStatus, e.VariantCount = "ComingSoon", 3
	if m := FromEvent(e, "", false); m.Body != "3 variants." {
		t.Errorf("several variants: %+v", m)
	}

	e.NewStatus, e.VariantCount, e.NewPriceCents = "SoldOut", 1, nil
	if m := FromEvent(e, "", false); m.Body != "Sold out." {
		t.Errorf("no price: %+v", m)
	}
}

func TestFromEventPreOrder(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	price := int64(19900)
	base := store.Event{Timestamp: now, Currency: "USD", ProductTitle: "UniFi Remote KVM", NewPriceCents: &price, OldPriceCents: &price}
	tests := []struct {
		name   string
		mutate func(*store.Event)
		title  string
		body   string
	}{
		{"pre-orders open", func(e *store.Event) {
			e.Kind, e.OldStatus, e.NewStatus = store.KindStatus, "ComingSoon", "PreOrderRegister"
			e.PreviousStateSince = now.Add(-2 * 24 * time.Hour)
		}, "UniFi Remote KVM is available for pre-order", "Was coming soon for 2 days. Still $199.00."},
		{"open already full", func(e *store.Event) {
			e.Kind, e.OldStatus, e.NewStatus, e.NewQueueFull = store.KindStatus, "ComingSoon", "PreOrderRegister", true
		}, "UniFi Remote KVM: pre-orders are full", "Was coming soon. Still $199.00."},
		{"line fills up", func(e *store.Event) {
			e.Kind, e.OldStatus, e.NewStatus, e.NewQueueFull = store.KindPreOrderQueue, "PreOrderRegister", "PreOrderRegister", true
		}, "UniFi Remote KVM: pre-orders are full", "$199.00."},
		{"line makes room", func(e *store.Event) {
			e.Kind, e.OldStatus, e.NewStatus, e.OldQueueFull = store.KindPreOrderQueue, "PreOrderRegister", "PreOrderRegister", true
		}, "UniFi Remote KVM: pre-orders reopened", "$199.00."},
		{"on sale", func(e *store.Event) {
			e.Kind, e.OldStatus, e.NewStatus = store.KindStatus, "PreOrderRegister", "Available"
			e.PreviousStateSince = now.Add(-30 * 24 * time.Hour)
		}, "UniFi Remote KVM is in stock", "Was available for pre-order for 30 days. Still $199.00."},
	}
	for _, tt := range tests {
		e := base
		tt.mutate(&e)
		if m := FromEvent(e, "", false); m.Title != tt.title || m.Body != tt.body {
			t.Errorf("%s: got %q / %q, want %q / %q", tt.name, m.Title, m.Body, tt.title, tt.body)
		}
	}

	e := store.Event{Kind: store.KindNew, ProductTitle: "UniFi Remote KVM", NewStatus: "PreOrderRegister", NewPriceCents: &price, Currency: "USD", VariantCount: 1}
	if m := FromEvent(e, "", false); m.Body != "Available for pre-order, $199.00." {
		t.Errorf("new product: %+v", m)
	}
}

func TestFromEventDistributorsOnly(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	price := int64(63900)
	e := store.Event{Kind: store.KindStatus, Timestamp: now, Currency: "USD", ProductTitle: "Redundant Power",
		OldStatus: "Available", NewStatus: "RegionNotAvailable", OldPriceCents: &price, NewPriceCents: &price,
		PreviousStateSince: now.Add(-3 * 24 * time.Hour)}
	if m := FromEvent(e, "", false); m.Title != "Redundant Power is sold only through distributors" || m.Body != "Was available for 3 days." {
		t.Errorf("to distributors only: %q / %q", m.Title, m.Body)
	}
	e.OldStatus, e.NewStatus = "RegionNotAvailable", "Available"
	if m := FromEvent(e, "", false); m.Title != "Redundant Power is in stock" || m.Body != "Was sold only through distributors for 3 days. Still $639.00." {
		t.Errorf("from distributors only: %q / %q", m.Title, m.Body)
	}
}

func TestFromEventPriceChange(t *testing.T) {
	p := func(c int64) *int64 { return &c }
	base := store.Event{
		Kind: store.KindPrice, Currency: "USD", ProductTitle: "Pro Max 48 PoE",
		OldPriceCents: p(129900), NewPriceCents: p(129900),
		OldTotalCents: p(143100), NewTotalCents: p(143100),
		OldSurchargeTypes: []string{"Memory"}, NewSurchargeTypes: []string{"Memory"},
	}
	tests := []struct {
		name      string
		mutate    func(*store.Event)
		wantTitle string
		wantBody  string
	}{
		{"base price only", func(e *store.Event) {
			e.NewPriceCents, e.NewTotalCents = p(119900), p(133100)
		}, "Pro Max 48 PoE price decreased", "$1431.00 → $1331.00\nBase price: $1299.00 → $1199.00"},
		{"surcharge amount only", func(e *store.Event) {
			e.NewTotalCents = p(150000)
		}, "Pro Max 48 PoE surcharge increased", "$1431.00 → $1500.00\nSurcharges: $132.00 → $201.00"},
		{"surcharge added", func(e *store.Event) {
			e.NewSurchargeTypes = []string{"Memory", "Tariff"}
			e.NewTotalCents = p(148100)
		}, "Pro Max 48 PoE surcharge added", "$1431.00 → $1481.00\nAdded: tariff surcharge\nSurcharges: $132.00 → $182.00"},
		{"surcharge removed", func(e *store.Event) {
			e.NewSurchargeTypes = []string{}
			e.NewTotalCents = p(129900)
		}, "Pro Max 48 PoE surcharge removed", "$1431.00 → $1299.00\nRemoved: memory surcharge\nSurcharges: $132.00 → $0.00"},
		{"price and surcharge", func(e *store.Event) {
			e.NewPriceCents, e.NewTotalCents = p(139900), p(158100)
			e.NewSurchargeTypes = []string{"Memory", "Tariff"}
		}, "Pro Max 48 PoE price and surcharges increased", "$1431.00 → $1581.00\nBase price: $1299.00 → $1399.00\nAdded: tariff surcharge\nSurcharges: $132.00 → $182.00"},
		{"recorded before surcharges were tracked", func(e *store.Event) {
			e.OldTotalCents, e.NewTotalCents = nil, nil
			e.OldSurchargeTypes, e.NewSurchargeTypes = nil, nil
			e.NewPriceCents = p(119900)
		}, "Pro Max 48 PoE price decreased", "$1299.00 → $1199.00\nBase price: $1299.00 → $1199.00"},
		{"sale starts", func(e *store.Event) {
			e.NewPriceCents, e.NewTotalCents = p(119900), p(133100)
			e.NewRegularPriceCents = p(129900)
		}, "Pro Max 48 PoE is now on sale", "$1431.00 → $1331.00\nBase price: $1299.00 → $1199.00"},
		{"sale ends", func(e *store.Event) {
			e.OldPriceCents, e.OldTotalCents = p(119900), p(133100)
			e.OldRegularPriceCents = p(129900)
			e.NewPriceCents, e.NewTotalCents = p(129900), p(143100)
			e.NewRegularPriceCents = nil
		}, "Sale has ended for Pro Max 48 PoE", "$1331.00 → $1431.00\nBase price: $1199.00 → $1299.00"},
		{"sale price drops further", func(e *store.Event) {
			e.OldPriceCents, e.OldTotalCents = p(119900), p(133100)
			e.OldRegularPriceCents, e.NewRegularPriceCents = p(129900), p(129900)
			e.NewPriceCents, e.NewTotalCents = p(109900), p(123100)
		}, "Pro Max 48 PoE price decreased", "$1331.00 → $1231.00\nBase price: $1199.00 → $1099.00"},
		{"regular price at or below price is not a sale", func(e *store.Event) {
			e.OldRegularPriceCents = p(99900)
			e.NewPriceCents, e.NewTotalCents = p(119900), p(133100)
			e.NewRegularPriceCents = p(119900)
		}, "Pro Max 48 PoE price decreased", "$1431.00 → $1331.00\nBase price: $1299.00 → $1199.00"},
		{"surcharge amount decreased", func(e *store.Event) {
			e.NewTotalCents = p(140000)
		}, "Pro Max 48 PoE surcharge decreased", "$1431.00 → $1400.00\nSurcharges: $132.00 → $101.00"},
		{"price up, surcharge down, total flat", func(e *store.Event) {
			e.NewPriceCents, e.NewTotalCents = p(139900), p(143100)
		}, "Pro Max 48 PoE price and surcharges changed", "$1431.00 → $1431.00\nBase price: $1299.00 → $1399.00\nSurcharges: $132.00 → $32.00"},
	}
	for _, tt := range tests {
		e := base
		tt.mutate(&e)
		m := FromEvent(e, "", false)
		if m.Title != tt.wantTitle || m.Body != tt.wantBody {
			t.Errorf("%s:\n got %q / %q\nwant %q / %q", tt.name, m.Title, m.Body, tt.wantTitle, tt.wantBody)
		}
	}
}

func TestStatusBodyUsesSurchargePrice(t *testing.T) {
	p := func(c int64) *int64 { return &c }
	e := store.Event{Kind: store.KindStatus, Currency: "USD", ProductTitle: "Switch", OldStatus: "SoldOut", NewStatus: "Available",
		OldPriceCents: p(129900), NewPriceCents: p(129900), OldTotalCents: p(143100), NewTotalCents: p(143100)}
	if got := FromEvent(e, "", false).Body; got != "Was sold out. Still $1431.00." {
		t.Errorf("got %q", got)
	}
}

func TestMoneyUsesTheCurrencysOwnUnits(t *testing.T) {
	cases := []struct {
		amount   int64
		currency string
		want     string
	}{
		{19900, "USD", "$199.00"},
		{15900, "GBP", "£159.00"},
		{33727, "JPY", "¥33727"},
		{769900, "TWD", "NT$7699.00"},
		{169900, "BRL", "R$1699.00"},
		{30900, "SGD", "S$309.00"},
		{1990000, "INR", "₹19900.00"},
		{139900, "CNY", "CN¥1399.00"},
		{399900, "MXN", "MX$3999.00"},
		{349900, "ZAR", "R3499.00"},
		{79900, "AED", "799.00 AED"},
		{1250, "XYZ", "12.50 XYZ"},
	}
	for _, c := range cases {
		if got := money(&c.amount, c.currency); got != c.want {
			t.Errorf("money(%d, %s) = %q, want %q", c.amount, c.currency, got, c.want)
		}
	}
}

func TestTaggedNotificationsNameTheirRegion(t *testing.T) {
	for _, region := range []string{"us", "uk"} {
		tag := "[" + strings.ToUpper(region) + "] "
		e := store.Event{Kind: store.KindNew, Region: region, ProductTitle: "Gizmo", NewStatus: "Available", VariantCount: 1}
		if got := FromEvent(e, "", true).Title; got != "New product! "+tag+"Gizmo" {
			t.Errorf("tagged new product = %q", got)
		}
		if got := FromEvent(e, "", false).Title; got != "New product! Gizmo" {
			t.Errorf("untagged new product = %q", got)
		}
		e.Kind = store.KindStatus
		if got := FromEvent(e, "", true).Title; got != tag+"Gizmo is in stock" {
			t.Errorf("tagged restock = %q", got)
		}
		if got := FromEvent(e, "", false).Title; got != "Gizmo is in stock" {
			t.Errorf("untagged restock = %q", got)
		}
	}
}

func TestFromEventDateChange(t *testing.T) {
	base := store.Event{ProductTitle: "U7 Pro", VariantTitle: "White", OldStatus: "SoldOut", NewStatus: "SoldOut"}
	eta := func(from, to string) store.Event {
		e := base
		e.Kind, e.OldRestockETA, e.NewRestockETA = store.KindRestockETA, from, to
		return e
	}
	launch := func(from, to string) store.Event {
		e := base
		e.Kind, e.OldLaunchDate, e.NewLaunchDate = store.KindPreOrderLaunch, from, to
		return e
	}
	tests := []struct {
		name  string
		e     store.Event
		title string
		body  string
	}{
		{"set", eta("", "2026-12-02"), "U7 Pro (White): restock expected Dec 2, 2026", ""},
		{"later", eta("2026-12-02", "2027-01-09"), "U7 Pro (White): restock pushed back to Jan 9, 2027", "Was Dec 2, 2026."},
		{"sooner", eta("2027-01-09", "2026-12-20"), "U7 Pro (White): restock moved up to Dec 20, 2026", "Was Jan 9, 2027."},
		{"not a day", eta("2026-12-02", "Q1"), "U7 Pro (White): restock date changed to Q1", "Was Dec 2, 2026."},
		{"launch set", launch("", "2027-03-01"), "U7 Pro (White): launch expected Mar 1, 2027", ""},
		{"launch later", launch("2027-03-01", "2027-04-15"), "U7 Pro (White): launch pushed back to Apr 15, 2027", "Was Mar 1, 2027."},
	}
	for _, tt := range tests {
		m := FromEvent(tt.e, "", false)
		if m.Title != tt.title || m.Body != tt.body || !slices.Equal(m.Tags, []string{"calendar"}) {
			t.Errorf("%s: got %q / %q %v, want %q / %q", tt.name, m.Title, m.Body, m.Tags, tt.title, tt.body)
		}
	}
}
