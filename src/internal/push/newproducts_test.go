package push

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

func (h *harness) newProducts(id, sub, region string) {
	h.feed.add(store.PushChange{Kind: store.PushChangeNewProducts, ID: id,
		NewProducts: &store.PushNewProducts{ID: id, Subscriber: sub, Region: region}})
}

// discover has the radar find a product, announcing it as new or tracking it silently.
func (h *harness) discover(region string, announce bool, slug, id string) {
	h.t.Helper()
	p := product(id, slug, "Available", 10000, "X-1")
	if _, err := h.st.Discover(context.Background(), region, p, announce, h.now); err != nil {
		h.t.Fatal(err)
	}
}

func TestNewProductAlertGoesToItsRegion(t *testing.T) {
	h := newHarness(t)
	h.target("t1", "s1")
	h.target("t2", "s2")
	h.target("t3", "s3")
	h.newProducts("n1", "s1", "us")
	h.newProducts("n2", "s2", "eu")
	h.tick()
	h.discover("us", true, "widget", widget)
	got := h.tick()
	if len(got) != 1 || got[0].Target.ID != "t1" {
		t.Fatalf("got %+v", got)
	}
	pl := payloadOf(t, got[0])
	if pl.Kind != "new_product" || pl.Title != "New product! WIDGET" || pl.Body != "In stock, $100.00." ||
		pl.Region != "us" || pl.Slug != "widget" || pl.Product != widget ||
		pl.URL != "https://store.ui.com/us/en/products/widget" || !slices.Equal(pl.Subscriptions, []string{"n1"}) ||
		got[0].Urgency != "normal" || got[0].TTL != newProductTTL {
		t.Errorf("push %+v, payload %+v", got[0], pl)
	}
	// A product tracked silently, or one that changes, is nothing new.
	h.discover("us", false, "gadget", gadget)
	h.apply("us", product(widget, "widget", "SoldOut", 10000, "X-1"))
	if got := h.tick(); len(got) != 0 {
		t.Errorf("got %+v", got)
	}
}

func TestNewProductsFoundTogetherAreOneAlert(t *testing.T) {
	h := newHarness(t)
	h.target("t1", "s1")
	h.newProducts("n1", "s1", "us")
	h.tick()
	h.discover("us", true, "widget", widget)
	h.discover("us", true, "gadget", gadget)
	got := h.tick()
	if len(got) != 1 {
		t.Fatalf("got %d pushes, want 1", len(got))
	}
	pl := payloadOf(t, got[0])
	if pl.Kind != "new_products" || pl.Title != "2 new products" ||
		pl.Body != "WIDGET: In stock, $100.00.\nGADGET: In stock, $100.00." ||
		pl.URL != "/" || pl.Region != "" || pl.Slug != "" || !slices.Equal(pl.Subscriptions, []string{"n1"}) {
		t.Errorf("payload %+v", pl)
	}
}

func TestAnyRegionHearsOfAProductOnce(t *testing.T) {
	h := newHarness(t)
	h.target("t1", "s1")
	h.target("t2", "s2")
	h.newProducts("any", "s1", "")
	h.newProducts("eu", "s2", "eu")
	h.tick()

	// Found in two regions at once: new once anywhere, and new in Europe.
	h.discover("us", true, "widget", widget)
	h.discover("eu", true, "widget", widget)
	got := h.tick()
	if len(got) != 2 {
		t.Fatalf("got %d pushes, want 2: %+v", len(got), got)
	}
	for _, p := range got {
		pl := payloadOf(t, p)
		want := map[string]string{"t1": "us", "t2": "eu"}[p.Target.ID]
		title := map[string]string{"t1": "New product! [US] WIDGET", "t2": "New product! WIDGET"}[p.Target.ID]
		if pl.Kind != "new_product" || pl.Region != want || pl.Title != title {
			t.Errorf("%s got %+v", p.Target.ID, pl)
		}
	}

	// Tracked in the US already, then new in Europe: not new anywhere.
	h.now = h.now.Add(time.Hour)
	h.discover("us", false, "gadget", gadget)
	h.now = h.now.Add(time.Hour)
	h.discover("eu", true, "gadget", gadget)
	got = h.tick()
	if len(got) != 1 || got[0].Target.ID != "t2" {
		t.Errorf("got %+v", got)
	}
}

func TestNewProductAlertsTurnedOffStop(t *testing.T) {
	h := newHarness(t)
	h.target("t1", "s1")
	h.newProducts("n1", "s1", "us")
	h.tick()
	h.feed.add(store.PushChange{Kind: store.PushChangeNewProducts, ID: "n1"})
	h.discover("us", true, "widget", widget)
	if got := h.tick(); len(got) != 0 {
		t.Errorf("alerted after they were turned off: %+v", got)
	}
}

func TestStaleNewProductIsDropped(t *testing.T) {
	h := newHarness(t)
	h.target("t1", "s1")
	h.newProducts("n1", "s1", "us")
	h.tick()
	h.discover("us", true, "widget", widget)
	h.now = h.now.Add(newProductTTL)
	if got := h.tick(); len(got) != 0 {
		t.Errorf("sent a stale alert: %+v", got)
	}
	if h.svc.drops.total() != 1 {
		t.Errorf("dropped %d, want 1", h.svc.drops.total())
	}
}

func TestResyncKeepsNewProductAlerts(t *testing.T) {
	h := newHarness(t)
	h.target("t1", "s1")
	h.newProducts("gone", "s1", "us")
	h.tick()
	h.feed.changes, h.feed.last, h.feed.floor = nil, 9, 5
	h.target("t2", "s2")
	h.newProducts("kept", "s2", "us")
	h.tick()
	h.discover("us", true, "widget", widget)
	got := h.tick()
	if len(got) != 1 || got[0].Target.ID != "t2" {
		t.Errorf("got %+v", got)
	}
}
