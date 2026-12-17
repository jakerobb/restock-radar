package push

import (
	"slices"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

func (h *harness) watchPlan(id, sub string, lines []store.PushPlanLine, edit ...func(*store.PushPlan)) {
	p := &store.PushPlan{ID: id, Subscriber: sub, Key: "key-" + id, Name: "Office", Lines: lines, Buyable: true}
	for _, e := range edit {
		e(p)
	}
	h.feed.add(store.PushChange{Kind: store.PushChangePlan, ID: id, Plan: p})
}

// officePlan is two of the widget in black and one gadget, in the US.
var officePlan = []store.PushPlanLine{
	{Product: widget, SKU: "W-BLK", Region: "us", Qty: 2},
	{Product: gadget, SKU: "G-1", Region: "us", Qty: 1},
}

// planSetup has both products of officePlan sold out in the US, and s1 with one device.
func planSetup(t *testing.T) *harness {
	h := newHarness(t)
	h.apply("us", product(widget, "widget", "SoldOut", 10000, "W-BLK", "W-WHT"))
	h.apply("us", product(gadget, "gadget", "SoldOut", 5000, "G-1"))
	h.target("t1", "s1")
	return h
}

func TestPlanAlertsWhenEverythingCanBeBought(t *testing.T) {
	h := planSetup(t)
	h.watchPlan("p1", "s1", officePlan)
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("a new watch alerted: %+v", got)
	}
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("alerted with a line still out: %+v", got)
	}
	h.apply("us", product(gadget, "gadget", "Available", 5000, "G-1"))
	got := h.tick()
	if len(got) != 1 {
		t.Fatalf("got %d alerts, want 1", len(got))
	}
	pl := payloadOf(t, got[0])
	if pl.Kind != "plan" || pl.Title != "Office: everything is available" ||
		pl.Body != "All 3 items still to buy are in stock or open for pre-order, for $250.00." ||
		pl.Plan != "key-p1" || !slices.Equal(pl.Subscriptions, []string{"p1"}) ||
		got[0].Urgency != "high" || got[0].TTL != restockTTL {
		t.Errorf("push %+v, payload %+v", got[0], pl)
	}
	// Still buyable: a price change or another restock says nothing more.
	h.apply("us", product(widget, "widget", "Available", 9000, "W-BLK", "W-WHT"))
	if got := h.tick(); len(got) != 0 {
		t.Errorf("alerted again while still buyable: %+v", got)
	}
	// Out and back again alerts again.
	h.apply("us", product(gadget, "gadget", "SoldOut", 5000, "G-1"))
	h.tick()
	h.apply("us", product(gadget, "gadget", "Available", 5000, "G-1"))
	if got := h.tick(); len(got) != 1 || payloadOf(t, got[0]).Body != "All 3 items still to buy are in stock or open for pre-order, for $230.00." {
		t.Errorf("got %+v", got)
	}
}

func TestPlanCountsOpenPreOrders(t *testing.T) {
	h := planSetup(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	h.watchPlan("p1", "s1", officePlan)
	h.tick()
	h.apply("us", product(gadget, "gadget", unistore.StatusPreOrderRegister, 5000, "G-1"))
	if got := h.tick(); len(got) != 1 || payloadOf(t, got[0]).Kind != "plan" {
		t.Errorf("an open pre-order didn't make the plan buyable: %+v", got)
	}
}

func TestPlanEditsAndPausesDontAlert(t *testing.T) {
	h := planSetup(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	h.watchPlan("p1", "s1", officePlan)
	h.tick()
	// Dropping the line that is out makes the plan buyable, but by an edit.
	h.watchPlan("p1", "s1", officePlan[:1])
	if got := h.tick(); len(got) != 0 {
		t.Errorf("an edit alerted: %+v", got)
	}
	h.watchPlan("p1", "s1", officePlan, func(p *store.PushPlan) { p.Paused = true })
	h.tick()
	h.apply("us", product(gadget, "gadget", "Available", 5000, "G-1"))
	if got := h.tick(); len(got) != 0 {
		t.Errorf("a paused plan alerted: %+v", got)
	}
	h.watchPlan("p1", "s1", officePlan, func(p *store.PushPlan) { p.Buyable = false })
	h.apply("us", product(gadget, "gadget", "SoldOut", 5000, "G-1"))
	h.tick()
	h.apply("us", product(gadget, "gadget", "Available", 5000, "G-1"))
	if got := h.tick(); len(got) != 0 {
		t.Errorf("a plan not asking for it alerted: %+v", got)
	}
}

func TestPlanLinesJoinTheSubscribersAlert(t *testing.T) {
	h := planSetup(t)
	h.target("t2", "s2")
	h.subscribe("sub1", "s1", widget, "", "us")
	h.watchPlan("p1", "s1", officePlan, func(p *store.PushPlan) { p.Buyable, p.LineBack = false, true })
	h.watchPlan("p2", "s2", officePlan, func(p *store.PushPlan) { p.Buyable, p.LineBack = false, true })
	h.watchPlan("p3", "s2", officePlan, func(p *store.PushPlan) { p.Buyable = false }) // no line alerts
	h.tick()
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	got := h.tick()
	bySub := map[string][][]string{}
	for _, p := range got {
		pl := payloadOf(t, p)
		if pl.Kind != "restock" {
			t.Errorf("payload %+v", pl)
		}
		if pl.SKU == "W-BLK" {
			bySub[p.Target.Subscriber] = append(bySub[p.Target.Subscriber], pl.Subscriptions)
		}
	}
	// s1's product subscription and plan make one alert; the white one isn't in any plan.
	if len(bySub["s1"]) != 1 || !slices.Equal(bySub["s1"][0], []string{"sub1", "p1"}) ||
		len(bySub["s2"]) != 1 || !slices.Equal(bySub["s2"][0], []string{"p2"}) {
		t.Errorf("W-BLK alerts: %v", bySub)
	}
	if len(got) != 3 {
		t.Errorf("got %d alerts, want s1's two (both colors) and s2's one", len(got))
	}
}

func TestPlanLinePriceDropsAreGrouped(t *testing.T) {
	h := planSetup(t)
	h.watchPlan("p1", "s1", officePlan, func(p *store.PushPlan) { p.Buyable, p.LinePriceDrop = false, true })
	h.tick()
	h.apply("us", product(widget, "widget", "SoldOut", 9000, "W-BLK", "W-WHT"))
	h.apply("us", product(gadget, "gadget", "SoldOut", 4000, "G-1"))
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("price drops went at once: %+v", got)
	}
	h.now = h.now.Add(11 * time.Minute)
	got := h.tick()
	if len(got) != 1 {
		t.Fatalf("got %d alerts, want one grouped", len(got))
	}
	if pl := payloadOf(t, got[0]); pl.Kind != "prices" || !slices.Equal(pl.Subscriptions, []string{"p1"}) {
		t.Errorf("payload %+v", pl)
	}
}

func TestPlanWatchesSurviveAResync(t *testing.T) {
	h := planSetup(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	h.watchPlan("p1", "s1", officePlan)
	h.watchPlan("p2", "s1", officePlan)
	h.feed.add(store.PushChange{Kind: store.PushChangePlan, ID: "p2"})
	h.tick()
	h.feed.floor = h.feed.last + 1
	h.feed.add(store.PushChange{Kind: store.PushChangeTarget, ID: "t9"})
	h.tick()
	h.apply("us", product(gadget, "gadget", "Available", 5000, "G-1"))
	got := h.tick()
	if len(got) != 1 || payloadOf(t, got[0]).Plan != "key-p1" {
		t.Errorf("got %+v", got)
	}
}
