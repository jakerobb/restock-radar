package store

import (
	"context"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

func cp(n int64) *int64 { return &n }

func TestDescribeChange(t *testing.T) {
	status := func(old, new string) Event { return Event{Kind: KindStatus, OldStatus: old, NewStatus: new} }
	price := func(e Event) Event { e.Kind = KindPrice; return e }
	for name, tc := range map[string]struct {
		events []Event
		want   string
	}{
		"nothing":                        {nil, ""},
		"sold out":                       {[]Event{status("Available", "SoldOut")}, "Out of stock"},
		"restocked":                      {[]Event{status("SoldOut", "Available")}, "Back in stock"},
		"launched":                       {[]Event{status("ComingSoon", "Available")}, "In stock"},
		"announced":                      {[]Event{status("Available", "ComingSoon")}, "Coming soon"},
		"price up":                       {[]Event{price(Event{OldPriceCents: cp(100), NewPriceCents: cp(200)})}, "Price increased"},
		"price down":                     {[]Event{price(Event{OldPriceCents: cp(200), NewPriceCents: cp(100)})}, "Price decreased"},
		"total decides":                  {[]Event{price(Event{OldPriceCents: cp(100), NewPriceCents: cp(100), OldTotalCents: cp(150), NewTotalCents: cp(130)})}, "Price decreased"},
		"unknown direction":              {[]Event{price(Event{})}, "Price changed"},
		"surcharge added":                {[]Event{price(Event{OldSurchargeTypes: []string{}, NewSurchargeTypes: []string{"Memory"}})}, "Memory surcharge added"},
		"surcharge removed":              {[]Event{price(Event{OldSurchargeTypes: []string{"Tariff"}, NewSurchargeTypes: []string{}})}, "Tariff surcharge removed"},
		"two added":                      {[]Event{price(Event{OldSurchargeTypes: []string{}, NewSurchargeTypes: []string{"Memory", "Tariff"}})}, "Memory and Tariff surcharges added"},
		"swapped":                        {[]Event{price(Event{OldSurchargeTypes: []string{"Memory"}, NewSurchargeTypes: []string{"Tariff"}})}, "Surcharges changed"},
		"sale started":                   {[]Event{price(Event{OldPriceCents: cp(200), NewPriceCents: cp(100), OldRegularPriceCents: cp(200), NewRegularPriceCents: cp(200)})}, "Now on sale"},
		"sale ended":                     {[]Event{price(Event{OldPriceCents: cp(100), NewPriceCents: cp(200), OldRegularPriceCents: cp(200), NewRegularPriceCents: cp(200)})}, "Sale ended"},
		"sale ended and surcharge added": {[]Event{price(Event{OldPriceCents: cp(40000), NewPriceCents: cp(57900), OldRegularPriceCents: cp(57900), NewRegularPriceCents: cp(57900), OldSurchargeTypes: []string{}, NewSurchargeTypes: []string{"Memory"}})}, "Sale ended, memory surcharge added"},
		"status and price":               {[]Event{price(Event{OldPriceCents: cp(1), NewPriceCents: cp(2)}), status("SoldOut", "Available")}, "Back in stock, price increased"},
		"bounce":                         {[]Event{status("Available", "SoldOut"), status("SoldOut", "Available")}, "Back in stock"},
		"bounce and sale ended": {[]Event{
			status("Available", "SoldOut"),
			price(Event{OldPriceCents: cp(100), NewPriceCents: cp(200), OldRegularPriceCents: cp(200)}),
			status("SoldOut", "Available"),
		}, "Back in stock, sale ended"},
		"sale ended then surcharge": {[]Event{
			price(Event{OldPriceCents: cp(40000), NewPriceCents: cp(57900), OldRegularPriceCents: cp(57900), OldTotalCents: cp(40000), NewTotalCents: cp(57900), OldSurchargeTypes: []string{}, NewSurchargeTypes: []string{}}),
			price(Event{OldPriceCents: cp(57900), NewPriceCents: cp(57900), OldTotalCents: cp(57900), NewTotalCents: cp(63800), OldSurchargeTypes: []string{}, NewSurchargeTypes: []string{"Memory"}}),
		}, "Sale ended, memory surcharge added"},
		"price compounds": {[]Event{
			price(Event{OldPriceCents: cp(100), NewPriceCents: cp(200)}),
			price(Event{OldPriceCents: cp(200), NewPriceCents: cp(300)}),
		}, "Price increased"},
		"price reverts": {[]Event{
			price(Event{OldPriceCents: cp(100), NewPriceCents: cp(200)}),
			price(Event{OldPriceCents: cp(200), NewPriceCents: cp(100)}),
			status("SoldOut", "Available"),
		}, "Back in stock"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := DescribeChange(tc.events); got != tc.want {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestVariantsSayWhatLastChanged(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	p := &unistore.Product{ID: "p", Slug: "p", Name: "p", Title: "P", Variants: []unistore.Variant{
		{ID: "v", SKU: "S", Title: "US", Status: "Available", Price: &unistore.Money{Amount: 10000, Currency: "USD"}},
	}}
	last := func() string {
		t.Helper()
		vs, err := s.Variants(ctx, "us")
		if err != nil || len(vs) != 1 {
			t.Fatalf("variants: %v, %v", vs, err)
		}
		return vs[0].LastChange
	}
	apply := func(at time.Time) {
		t.Helper()
		if _, err := s.Apply(ctx, "us", p, at); err != nil {
			t.Fatal(err)
		}
	}

	now := time.Now()
	apply(now)
	if got := last(); got != "First tracked" {
		t.Errorf("after the first poll: %q", got)
	}
	apply(now.Add(time.Hour))
	if got := last(); got != "First tracked" {
		t.Errorf("after an unchanged poll: %q", got)
	}
	p.Variants[0].Status = "SoldOut"
	apply(now.Add(2 * time.Hour))
	if got := last(); got != "Out of stock" {
		t.Errorf("after selling out: %q", got)
	}
	p.Variants[0].Status = "Available"
	p.Variants[0].Price = &unistore.Money{Amount: 12000, Currency: "USD"}
	apply(now.Add(4 * time.Hour))
	if got := last(); got != "Back in stock, price increased" {
		t.Errorf("after restocking at a new price: %q", got)
	}
	p.Variants[0].Price = &unistore.Money{Amount: 9000, Currency: "USD"}
	apply(now.Add(6 * time.Hour))
	if got := last(); got != "Price decreased" {
		t.Errorf("after a price drop: %q", got)
	}
	// A second change a few minutes later is part of the same one.
	p.Variants[0].Price = &unistore.Money{Amount: 8000, Currency: "USD"}
	p.Variants[0].Status = "SoldOut"
	apply(now.Add(6*time.Hour + 5*time.Minute))
	if got := last(); got != "Out of stock, price decreased" {
		t.Errorf("after selling out soon after a price drop: %q", got)
	}
}
