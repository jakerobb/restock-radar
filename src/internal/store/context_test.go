package store

import (
	"context"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

var ctxNow = time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

func ago(d time.Duration) time.Time { return ctxNow.Add(-d) }

const day = 24 * time.Hour

func status(at time.Time, variant, from, to string) eventFacts {
	return eventFacts{at: at, variant: variant, kind: KindStatus, oldStatus: from, newStatus: to}
}

// restocked is a restock of variant at at that lasted for, then a sell-out.
func restocked(variant string, at time.Time, lasted time.Duration) []eventFacts {
	return []eventFacts{status(at, variant, "SoldOut", "Available"), status(at.Add(lasted), variant, "Available", "SoldOut")}
}

func price(at time.Time, from, to int64, regulars ...int64) eventFacts {
	f := eventFacts{at: at, variant: "v", kind: KindPrice, oldPrice: &from, newPrice: &to}
	if len(regulars) == 2 {
		f.oldRegular, f.newRegular = &regulars[0], &regulars[1]
	}
	return f
}

func concat(lists ...[]eventFacts) []eventFacts {
	var out []eventFacts
	for _, l := range lists {
		out = append(out, l...)
	}
	return out
}

func TestRestockContext(t *testing.T) {
	restock := status(ctxNow, "v", "SoldOut", "Available")
	// Other variants' restocks, which lasted 2 hours.
	region := concat(restocked("a", ago(10*day), 2*time.Hour), restocked("b", ago(9*day), 2*time.Hour), restocked("c", ago(8*day), 3*time.Hour))
	for _, tc := range []struct {
		name      string
		variant   []eventFacts
		region    []eventFacts
		firstSeen time.Time
		want      string
	}{
		{"its own restocks", concat(restocked("v", ago(20*day), 20*time.Minute), restocked("v", ago(10*day), 15*time.Minute), restocked("v", ago(5*time.Hour), 25*time.Minute)), region, ago(100 * day),
			"Back in stock 2 times in the last 24 hours. Its last 3 restocks all sold out within 30 minutes."},
		{"too few of its own", concat(restocked("v", ago(20*day), 20*time.Minute), restocked("v", ago(10*day), 15*time.Minute)), region, ago(100 * day),
			"Back in stock 3 times in the last 30 days. Restocks storewide usually last about 2 hours."},
		{"sold out for longer than 30 days", concat(restocked("v", ago(40*day), 20*time.Minute)), nil, ago(100 * day), ""},
		{"a short gap after a long time in stock", concat(restocked("v", ago(45*day+8*time.Minute), 45*day)), region, ago(100 * day),
			"It had been in stock for 45 days before that."},
		{"in stock since first seen", []eventFacts{status(ago(8*time.Minute), "v", "Available", "SoldOut")}, region, ago(45*day + 8*time.Minute),
			"It had been in stock for at least 45 days before that."},
		{"first seen in stock only just before it sold out", []eventFacts{status(ago(8*time.Minute), "v", "Available", "SoldOut")}, region, ago(time.Hour),
			"Restocks storewide usually last about 2 hours."},
		{"in stock since its launch", []eventFacts{status(ago(12*day), "v", "ComingSoon", "Available"), status(ago(2*day), "v", "Available", "SoldOut")}, region, ago(100 * day),
			"It had been in stock for 10 days before that."},
		{"something else since it was in stock", concat(restocked("v", ago(45*day), 40*day), []eventFacts{status(ago(day), "v", "SoldOut", "RegionNotAvailable")}), nil, ago(100 * day), ""},
		{"never seen in stock", nil, nil, ago(100 * day), ""},
		{"too few in the region", nil, region[:4], ago(10 * day), ""},
		{"a restock that hasn't ended doesn't count", nil, concat(region, []eventFacts{status(ago(day), "d", "SoldOut", "Available")}), ago(10 * day),
			"Restocks storewide usually last about 2 hours."},
		{"long restocks", concat(restocked("v", ago(20*day), 2*day), restocked("v", ago(10*day), 3*time.Hour), restocked("v", ago(5*day), 5*time.Hour)), nil, ago(100 * day),
			"Back in stock 4 times in the last 30 days. It usually stays in stock for about 5 hours."},
		// Some sell out in minutes and some last days: the median (55 minutes)
		// would describe none of them.
		{"quick and long restocks", concat(
			restocked("v", ago(20*day), 3*day), restocked("v", ago(15*day), 2*day), restocked("v", ago(12*day), 60*time.Minute),
			restocked("v", ago(10*day), 4*time.Minute), restocked("v", ago(9*day), 2*day), restocked("v", ago(5*day), 10*time.Minute),
			restocked("v", ago(4*day), 20*time.Minute)), nil, ago(100 * day),
			"Back in stock 8 times in the last 30 days. 3 of its last 7 restocks sold out within 30 minutes."},
		{"one quick one isn't enough", concat(
			restocked("v", ago(20*day), 3*day), restocked("v", ago(15*day), 2*day), restocked("v", ago(10*day), 5*time.Minute),
			restocked("v", ago(5*day), 4*time.Hour)), nil, ago(100 * day),
			"Back in stock 5 times in the last 30 days. It usually stays in stock for about 26 hours."},
		{"only its last 10 count", concat(
			restocked("v", ago(80*day), time.Minute), restocked("v", ago(79*day), time.Minute), restocked("v", ago(78*day), time.Minute),
			restocked("v", ago(70*day), 2*day), restocked("v", ago(65*day), 2*day), restocked("v", ago(60*day), 2*day),
			restocked("v", ago(55*day), 2*day), restocked("v", ago(50*day), 2*day), restocked("v", ago(45*day), 2*day),
			restocked("v", ago(40*day), 2*day), restocked("v", ago(35*day), 2*day), restocked("v", ago(20*day), 5*time.Minute),
			restocked("v", ago(10*day), 2*day)), nil, ago(100 * day),
			"Back in stock 3 times in the last 30 days. It usually stays in stock for about 2 days."},
		{"quick in the region", nil, concat(region, restocked("d", ago(7*day), 5*time.Minute), restocked("e", ago(6*day), 25*time.Minute)), ago(10 * day),
			"Storewide, 40% of restocks in the last 30 days sold out within 30 minutes."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := eventContext(restock, tc.variant, tc.region, tc.firstSeen); got != tc.want {
				t.Errorf("got %q\nwant %q", got, tc.want)
			}
		})
	}
	if got := eventContext(status(ctxNow, "v", "Available", "SoldOut"), nil, region, ago(100*day)); got != "" {
		t.Errorf("a sell-out got %q", got)
	}
}

func TestPriceContext(t *testing.T) {
	first := ago(200 * day) // in May 2026
	for _, tc := range []struct {
		name      string
		e         eventFacts
		variant   []eventFacts
		firstSeen time.Time
		want      string
	}{
		{"a sale at a new low", price(ctxNow, 10000, 8000, 10000, 10000), nil, first,
			"20% off the regular price. Lowest price since tracking began in May 2026."},
		{"a sale at an earlier low", price(ctxNow, 10000, 8000, 10000, 10000),
			[]eventFacts{price(ago(150*day), 10000, 8000, 10000, 10000), price(ago(140*day), 8000, 10000, 10000, 10000)}, first,
			"20% off the regular price. Matches the lowest price since tracking began in May 2026."},
		{"lowest in 90 days", price(ctxNow, 10000, 9000),
			[]eventFacts{price(ago(150*day), 10000, 8000), price(ago(140*day), 8000, 10000)}, first,
			"Lowest price in 90 days."},
		{"an earlier low within 90 days", price(ctxNow, 10000, 9000),
			[]eventFacts{price(ago(80*day), 10000, 8000), price(ago(70*day), 8000, 10000)}, first, ""},
		{"a sale ending", price(ctxNow, 8000, 10000, 10000, 10000),
			[]eventFacts{price(ago(4*day), 10000, 8000, 10000, 10000)}, first,
			"Back to the regular price after about 4 days."},
		{"a sale ending that began before tracking", price(ctxNow, 8000, 10000, 10000, 10000), nil, ago(11 * day),
			"Back to the regular price after more than 11 days."},
		{"a new high", price(ctxNow, 10000, 11000), nil, first,
			"Highest price since tracking began in May 2026."},
		{"tracked too briefly for lows and highs", price(ctxNow, 10000, 11000), nil, ago(10 * day), ""},
		{"only the surcharges or regular price moved", price(ctxNow, 10000, 10000, 12000, 11000), nil, first, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := eventContext(tc.e, tc.variant, nil, tc.firstSeen); got != tc.want {
				t.Errorf("got %q\nwant %q", got, tc.want)
			}
		})
	}
}

func TestAbout(t *testing.T) {
	for d, want := range map[time.Duration]string{
		4 * time.Minute:                  "a few minutes",
		7 * time.Minute:                  "about 7 minutes",
		23 * time.Minute:                 "about 25 minutes",
		80 * time.Minute:                 "about 80 minutes",
		100 * time.Minute:                "about 2 hours",
		60 * time.Minute * 30:            "about 30 hours",
		50 * time.Hour:                   "about 2 days",
		day + day/2 + 13*day + time.Hour: "about 15 days",
	} {
		if got := about(d); got != want {
			t.Errorf("about(%v) = %q, want %q", d, got, want)
		}
	}
}

// The context is stored with the event as it's recorded, and the events
// recorded before the column existed get the same context from the backfill.
func TestEventContextIsStoredAndFilledIn(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	start := ago(60 * day)
	at := func(d time.Duration) time.Time { return start.Add(d) }
	steps := []struct {
		at     time.Time
		status string
		price  int64
	}{
		{at(0), "Available", 10000},
		{at(40 * day), "SoldOut", 10000},
		{at(41 * day), "Available", 10000},
		{at(41*day + 10*time.Minute), "SoldOut", 10000},
		{at(42 * day), "Available", 10000},
		{at(42*day + 20*time.Minute), "SoldOut", 10000},
		{at(50 * day), "Available", 10000},
		{at(50*day + 30*time.Minute), "SoldOut", 10000},
		{at(59 * day), "Available", 10000},
		{at(59*day + time.Hour), "Available", 8000},
	}
	for _, st := range steps {
		p := product(st.status, st.price)
		p.Variants[0].RegularPrice = &unistore.Money{Amount: 10000, Currency: "USD"}
		if _, err := s.Apply(ctx, "us", p, st.at); err != nil {
			t.Fatal(err)
		}
	}
	events, err := s.Events(ctx, "us", 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	stored := map[int64]string{}
	for _, e := range events {
		stored[e.ID] = e.Context
	}
	restock, sale := events[len(events)-2], events[len(events)-1]
	if want := "Back in stock 4 times in the last 30 days. Its last 3 restocks all sold out within 30 minutes."; restock.Context != want {
		t.Errorf("restock: %q, want %q", restock.Context, want)
	}
	if want := "20% off the regular price. Lowest price since tracking began in October 2026."; sale.Context != want {
		t.Errorf("sale: %q, want %q", sale.Context, want)
	}
	vs, err := s.Variants(ctx, "us")
	if err != nil {
		t.Fatal(err)
	}
	if vs[0].LastChangeContext != sale.Context {
		t.Errorf("last change context %q", vs[0].LastChangeContext)
	}

	if _, err := s.db.Exec(`UPDATE events SET context = NULL`); err != nil {
		t.Fatal(err)
	}
	if n, err := s.FillEventContext(ctx); err != nil || n != len(events) {
		t.Fatalf("filled %d (%v), want %d", n, err, len(events))
	}
	again, _ := s.Events(ctx, "us", 0, 100)
	for _, e := range again {
		if e.Context != stored[e.ID] {
			t.Errorf("event %d: filled in %q, recorded %q", e.ID, e.Context, stored[e.ID])
		}
	}
	if n, err := s.FillEventContext(ctx); err != nil || n != 0 {
		t.Errorf("second fill: %d (%v)", n, err)
	}
}
