package push

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

func (h *harness) drop(region, productID string) {
	h.t.Helper()
	ctx := context.Background()
	if _, err := h.st.ProductNotFound(ctx, region, productID, time.Hour, h.now.Add(-2*time.Hour)); err != nil {
		h.t.Fatal(err)
	}
	if dropped, err := h.st.ProductNotFound(ctx, region, productID, time.Hour, h.now); err != nil || !dropped {
		h.t.Fatalf("not dropped: %v", err)
	}
}

func (h *harness) deadSubscriptions() []string {
	var out []string
	for _, r := range h.feed.reports {
		out = append(out, r.DeadSubscriptions...)
	}
	slices.Sort(out)
	return out
}

func TestDroppedProductsSubscriptionsAreRemovedAndToldOnce(t *testing.T) {
	h := setup(t)
	h.apply("eu", product(widget, "widget", "SoldOut", 10000, "W-BLK"))
	h.apply("us", product(gadget, "gadget", "SoldOut", 5000, "G-1"))
	h.target("t2", "s2")
	h.target("t3", "s3")
	h.subscribe("a", "s1", widget, "", "us")
	h.subscribe("b", "s1", widget, "W-BLK", "us", func(p *store.PushSubscription) { p.Paused = true }) // same alert as a
	h.subscribe("c", "s1", gadget, "", "us")                                                           // another product: stays
	h.subscribe("d", "s2", widget, "", "")                                                             // any region: the EU still sells it
	h.subscribe("e", "s3", widget, "", "eu")                                                           // another region: stays
	h.tick()

	h.drop("us", widget)
	got := h.tick()
	if len(got) != 1 || got[0].Target.Subscriber != "s1" {
		t.Fatalf("got %+v, want one alert to s1", got)
	}
	pl := payloadOf(t, got[0])
	if pl.Kind != "dropped" || pl.Title != "WIDGET is no longer sold" ||
		pl.Body != "The US store no longer sells it, so your alerts for it have been removed." ||
		pl.Region != "us" || pl.Slug != "widget" || pl.Product != widget || len(pl.Subscriptions) != 0 ||
		got[0].TTL != droppedTTL || got[0].Urgency != "normal" {
		t.Errorf("push %+v, payload %+v", got[0], pl)
	}
	// Until the service's deletions come back, the subscriptions are still in the copy; they aren't told again.
	if got := h.tick(); len(got) != 0 {
		t.Errorf("told again: %+v", got)
	}
	// The next sync reported them.
	if dead := h.deadSubscriptions(); !slices.Equal(dead, []string{"a", "b"}) {
		t.Errorf("reported %v for deletion", dead)
	}
	h.feed.add(store.PushChange{Kind: store.PushChangeSubscription, ID: "a"})
	h.feed.add(store.PushChange{Kind: store.PushChangeSubscription, ID: "b"})
	h.tick()

	// Once every region has dropped it, a subscription for any region goes too.
	h.drop("eu", widget)
	got = h.tick()
	subs := map[string]Payload{}
	for _, p := range got {
		subs[p.Target.Subscriber] = payloadOf(t, p)
	}
	if len(got) != 2 || subs["s2"].Body != "No store sells it any more, so your alert for it has been removed." ||
		subs["s2"].Title != "WIDGET is no longer sold" ||
		subs["s3"].Title != "WIDGET is no longer sold" ||
		subs["s3"].Body != "The EU store no longer sells it, so your alert for it has been removed." {
		t.Errorf("got %+v", subs)
	}
	h.tick()
	if dead := h.deadSubscriptions(); !slices.Equal(dead, []string{"a", "b", "d", "e"}) {
		t.Errorf("reported %v for deletion", dead)
	}
}

func TestDroppedProductThatComesBackIsKept(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "", "us")
	h.tick()
	ctx := context.Background()
	if dropped, err := h.st.ProductNotFound(ctx, "us", widget, time.Hour, h.now.Add(-2*time.Hour)); err != nil || dropped {
		t.Fatalf("dropped at the first not found: %v", err)
	}
	// A read that finds it starts the clock again.
	h.apply("us", product(widget, "widget", "SoldOut", 10000, "W-BLK", "W-WHT"))
	if dropped, err := h.st.ProductNotFound(ctx, "us", widget, time.Hour, h.now); err != nil || dropped {
		t.Fatalf("dropped after it was found again: %v", err)
	}
	if got := h.tick(); len(got) != 0 || len(h.deadSubscriptions()) != 0 {
		t.Errorf("told %+v, reported %v", got, h.deadSubscriptions())
	}
}
