package push

import (
	"testing"

	"github.com/jakerobb/restock-radar/internal/store"
)

func TestClassifyPreOrders(t *testing.T) {
	const (
		in   = "Available"
		out  = "SoldOut"
		soon = "ComingSoon"
		pre  = "PreOrderRegister"
	)
	status := func(from, to string, fromFull, toFull bool) store.Event {
		return store.Event{Kind: store.KindStatus, OldStatus: from, NewStatus: to, OldQueueFull: fromFull, NewQueueFull: toFull}
	}
	queue := func(fromFull, toFull bool) store.Event {
		e := status(pre, pre, fromFull, toFull)
		e.Kind = store.KindPreOrderQueue
		return e
	}
	tests := []struct {
		name string
		e    store.Event
		want class
	}{
		{"restock", status(out, in, false, false), classRestock},
		{"sell-out", status(in, out, false, false), classSoldOut},
		{"coming soon", status(out, soon, false, false), classOtherStatus},
		{"pre-orders open", status(soon, pre, false, false), classRestock},
		{"pre-orders open, already full", status(soon, pre, false, true), classOtherStatus},
		{"pre-orders fill up", queue(false, true), classSoldOut},
		{"pre-orders make room", queue(true, false), classRestock},
		{"pre-orders close", status(pre, soon, false, false), classSoldOut},
		{"full pre-orders close", status(pre, soon, true, false), classOtherStatus},
		{"on sale from pre-order", status(pre, in, false, false), classRestock},
		{"from sale to pre-order", status(in, pre, false, false), classSoldOut},
		{"unknown status after pre-orders", status(pre, "PreOrderUnlock", false, false), classSoldOut},
	}
	for _, tt := range tests {
		if got := classify(tt.e); got != tt.want {
			t.Errorf("%s: class %d, want %d", tt.name, got, tt.want)
		}
	}
}

func TestClassifyDates(t *testing.T) {
	eta := func(from, to string) store.Event {
		return store.Event{Kind: store.KindRestockETA, OldStatus: "SoldOut", NewStatus: "SoldOut", OldRestockETA: from, NewRestockETA: to}
	}
	launch := func(from, to string) store.Event {
		return store.Event{Kind: store.KindPreOrderLaunch, OldStatus: "PreOrderRegister", NewStatus: "PreOrderRegister",
			OldLaunchDate: from, NewLaunchDate: to}
	}
	tests := []struct {
		name string
		e    store.Event
		want class
	}{
		{"restock date set", eta("", "2027-01-15"), classDateChange},
		{"restock date moved", eta("2027-01-15", "2027-02-01"), classDateChange},
		{"restock date cleared", eta("2027-01-15", ""), classNone},
		{"launch date set", launch("", "2027-03-01"), classDateChange},
		{"launch date moved", launch("2027-03-01", "2027-02-01"), classDateChange},
		{"launch date cleared", launch("2027-03-01", ""), classNone},
	}
	for _, tt := range tests {
		if got := classify(tt.e); got != tt.want {
			t.Errorf("%s: class %d, want %d", tt.name, got, tt.want)
		}
	}
	e := eta("", "2027-01-15")
	if wants(store.PushSubscription{Restock: true, OtherStatus: true}, e, classDateChange) {
		t.Error("a subscription without date changes wants one")
	}
	if !wants(store.PushSubscription{DateChange: true}, e, classDateChange) {
		t.Error("a subscription with date changes doesn't want one")
	}
	if wants(store.PushSubscription{DateChange: true, Paused: true}, e, classDateChange) {
		t.Error("a paused subscription wants a date change")
	}
}
