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
