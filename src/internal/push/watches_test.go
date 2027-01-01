package push

import (
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

func TestWatchesCopiedWithoutTheirTimeAreDated(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "", "us")
	h.watchPlan("p", "s1", []store.PushPlanLine{{Product: widget, SKU: "W-BLK", Region: "us", Qty: 1}})
	h.newProducts("n", "s1", "us")
	h.tick()
	undated := func() bool {
		t.Helper()
		u, err := h.st.UndatedWatches(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return u
	}
	if !undated() {
		t.Fatal("the feed gave no times, but the watches have them")
	}

	// The service now says when each was made, without any of them changing.
	for _, c := range h.feed.changes {
		switch {
		case c.Subscription != nil:
			c.Subscription.CreatedAt = h.now
		case c.Plan != nil:
			c.Plan.CreatedAt = h.now
		case c.NewProducts != nil:
			c.NewProducts.CreatedAt = h.now
		}
	}
	h.tick()
	if !undated() {
		t.Error("asked again at once, rather than after dateRetry")
	}
	h.now = h.now.Add(dateRetry + time.Second)
	h.tick()
	if undated() {
		t.Error("the watches still have no times")
	}
}
