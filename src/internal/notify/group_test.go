package notify

import (
	"strings"
	"testing"

	"github.com/jakerobb/restock-radar/internal/store"
)

func priced(product, variant string, oldP, newP int64, edit ...func(*store.Event)) store.Event {
	e := store.Event{
		Kind: store.KindPrice, Region: "us", Currency: "USD",
		ProductID: product, ProductTitle: strings.ToUpper(product), VariantID: product + variant, VariantTitle: variant,
		OldPriceCents: &oldP, NewPriceCents: &newP,
	}
	for _, f := range edit {
		f(&e)
	}
	return e
}

func link(e store.Event) string { return "https://store.ui.com/us/en/products/" + e.ProductID }

func saleEnded(e *store.Event) {
	reg := *e.NewPriceCents
	e.OldRegularPriceCents, e.NewRegularPriceCents = &reg, &reg
}

func TestFromEventsTitles(t *testing.T) {
	for _, tc := range []struct {
		name   string
		events []store.Event
		title  string
	}{
		{"all dropped", []store.Event{priced("a", "Black", 100, 80), priced("b", "", 200, 150)}, "Price dropped on 2 of your products"},
		{"all rose", []store.Event{priced("a", "", 100, 120), priced("b", "", 200, 250)}, "Price increased on 2 of your products"},
		{"mixed", []store.Event{priced("a", "", 100, 80), priced("b", "", 200, 250)}, "Prices changed on 2 of your products"},
		{"sale ended", []store.Event{priced("a", "", 80, 100, saleEnded), priced("b", "", 150, 200, saleEnded)}, "Sale ended on 2 of your products"},
		{"one product's variants", []store.Event{priced("a", "Black", 100, 80), priced("a", "White", 100, 80)}, "Price dropped on 2 variants of A"},
		{"one variant twice is one event", []store.Event{priced("a", "Black", 100, 90), priced("a", "Black", 90, 80)}, "A (Black) price decreased"},
	} {
		if got := FromEvents(tc.events, link, false); got.Title != tc.title {
			t.Errorf("%s: title %q, want %q", tc.name, got.Title, tc.title)
		}
	}
}

func TestFromEventsBodyListsTheFirstFew(t *testing.T) {
	var events []store.Event
	for _, p := range []string{"a", "b", "c", "d", "e", "f"} {
		events = append(events, priced(p, "", 10000, 9000))
	}
	m := FromEvents(events, link, false)
	want := "A: $100.00 → $90.00\nB: $100.00 → $90.00\nC: $100.00 → $90.00\nD: $100.00 → $90.00\nAnd 2 more."
	if m.Body != want || m.Click != link(events[0]) {
		t.Errorf("body %q, click %q", m.Body, m.Click)
	}
}
