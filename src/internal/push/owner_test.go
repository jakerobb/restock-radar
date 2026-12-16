package push

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

// fakeOwnerAPI is the subscriber service as the owner's ID sees it.
type fakeOwnerAPI struct {
	subs  []OwnedSubscription
	calls []string
	next  int
	// limit makes subscribing past this many a 409 subscription_limit, as the real one does.
	limit int
	fail  error
}

func (f *fakeOwnerAPI) Subscriptions(context.Context) ([]OwnedSubscription, error) {
	f.calls = append(f.calls, "list")
	return slices.Clone(f.subs), f.fail
}

func (f *fakeOwnerAPI) Subscribe(_ context.Context, product, region string) (string, error) {
	f.calls = append(f.calls, "subscribe "+region+"/"+product)
	// Subscribing again to the same thing replaces its settings, as the real one does.
	for _, s := range f.subs {
		if s.Product == product && s.SKU == nil && s.Region != nil && *s.Region == region {
			return s.ID, nil
		}
	}
	if f.limit > 0 && len(f.subs) >= f.limit {
		return "", &APIError{Status: http.StatusConflict, Code: "subscription_limit"}
	}
	f.next++
	id := fmt.Sprintf("s%d", f.next)
	f.subs = append(f.subs, OwnedSubscription{ID: id, Product: product, Region: &region})
	return id, nil
}

func (f *fakeOwnerAPI) Unsubscribe(_ context.Context, id string) error {
	f.calls = append(f.calls, "unsubscribe "+id)
	f.subs = slices.DeleteFunc(f.subs, func(s OwnedSubscription) bool { return s.ID == id })
	return nil
}

func (f *fakeOwnerAPI) take() []string {
	out := f.calls
	f.calls = nil
	return out
}

func ownerHarness(t *testing.T) (*harness, *fakeOwnerAPI) {
	h := newHarness(t)
	api := &fakeOwnerAPI{}
	h.svc.ownerAPI, h.svc.ownerKey = api, ownerFingerprint("abcdefghijklmnopqrstuvwxyz234567")
	return h, api
}

func (h *harness) watch(region, slug, source, product string) {
	h.t.Helper()
	if _, err := h.st.AddItem(h.t.Context(), region, slug, source, product, h.now); err != nil {
		h.t.Fatal(err)
	}
}

// unwatch takes a config item off the watch list, as a config without it does.
func (h *harness) unwatch(region, slug string) {
	h.t.Helper()
	items, err := h.st.Items(h.t.Context())
	if err != nil {
		h.t.Fatal(err)
	}
	var keep []store.ItemKey
	for _, it := range items {
		if it.Source == store.SourceConfig && (it.Region != region || it.Slug != slug) {
			keep = append(keep, store.ItemKey{Region: it.Region, Slug: it.Slug})
		}
	}
	if _, _, err := h.st.SyncConfigItems(h.t.Context(), keep, h.now); err != nil {
		h.t.Fatal(err)
	}
}

func TestOwnerIsSubscribedToTheWatchList(t *testing.T) {
	h, api := ownerHarness(t)
	h.watch("us", "widget", store.SourceConfig, widget)
	h.watch("eu", "widget", store.SourceConfig, widget)
	h.watch("us", "gadget", store.SourceUI, gadget)
	h.watch("us", "found", store.SourceDiscovered, "p3")
	h.watch("us", "unpolled", store.SourceUI, "")

	h.svc.KeepOwner(t.Context())
	want := []string{"list", "subscribe eu/" + widget, "subscribe us/" + gadget, "subscribe us/" + widget}
	if got := api.take(); !slices.Equal(got, want) {
		t.Errorf("calls %v, want %v", got, want)
	}

	// Nothing changed, so nothing is asked of the service.
	h.svc.KeepOwner(t.Context())
	if got := api.take(); len(got) != 0 {
		t.Errorf("an unchanged watch list made calls: %v", got)
	}
}

func TestOwnerIsUnsubscribedFromWhatLeavesTheWatchList(t *testing.T) {
	h, api := ownerHarness(t)
	h.watch("us", "widget", store.SourceConfig, widget)
	h.svc.KeepOwner(t.Context())
	api.take()

	h.unwatch("us", "widget")
	h.svc.KeepOwner(t.Context())
	if got, want := api.take(), []string{"unsubscribe s1"}; !slices.Equal(got, want) {
		t.Errorf("calls %v, want %v", got, want)
	}
	if kept, _ := h.st.OwnerSubscriptions(t.Context(), h.svc.ownerKey); len(kept) != 0 {
		t.Errorf("still recorded: %v", kept)
	}
}

func TestOwnersOwnSubscriptionsAreLeftAlone(t *testing.T) {
	h, api := ownerHarness(t)
	us, eu := "us", "eu"
	// Made in the web app before the products were watched: one for the
	// region, one for any variant in another region, one for a single SKU.
	sku := "W-1"
	api.subs = []OwnedSubscription{
		{ID: "mine", Product: widget, Region: &us},
		{ID: "any", Product: gadget},
		{ID: "one-sku", Product: gadget, Region: &eu, SKU: &sku},
	}
	h.watch("us", "widget", store.SourceConfig, widget)
	h.watch("eu", "gadget", store.SourceConfig, gadget)
	h.svc.KeepOwner(t.Context())
	// The region's own is adopted, not made again (which would replace its
	// settings); the others aren't the same subscription.
	if got, want := api.take(), []string{"list", "subscribe eu/" + gadget}; !slices.Equal(got, want) {
		t.Errorf("calls %v, want %v", got, want)
	}

	// An adopted one stays when its product leaves the watch list; only the
	// record of it goes.
	h.unwatch("us", "widget")
	h.svc.KeepOwner(t.Context())
	if got := api.take(); len(got) != 0 {
		t.Errorf("calls %v, want none", got)
	}
	if !slices.ContainsFunc(api.subs, func(s OwnedSubscription) bool { return s.ID == "mine" }) {
		t.Error("the owner's own subscription was removed")
	}
	if kept, _ := h.st.OwnerSubscriptions(t.Context(), h.svc.ownerKey); len(kept) != 1 || kept[0].Product != gadget {
		t.Errorf("recorded: %v", kept)
	}

	// The one made for the watch list goes with its product.
	h.unwatch("eu", "gadget")
	h.svc.KeepOwner(t.Context())
	if got, want := api.take(), []string{"unsubscribe s1"}; !slices.Equal(got, want) {
		t.Errorf("calls %v, want %v", got, want)
	}
}

func TestOwnerRemovingOneInTheAppIsRespected(t *testing.T) {
	h, api := ownerHarness(t)
	h.watch("us", "widget", store.SourceConfig, widget)
	h.svc.KeepOwner(t.Context())
	api.take()
	api.subs = nil // removed in the web app

	h.svc.KeepOwner(t.Context())
	if got := api.take(); len(got) != 0 {
		t.Errorf("a subscription the owner removed was made again: %v", got)
	}
}

func TestOwnerAtTheLimitWaitsBeforeTryingAgain(t *testing.T) {
	h, api := ownerHarness(t)
	api.limit = 1
	h.watch("us", "widget", store.SourceConfig, widget)
	h.watch("us", "gadget", store.SourceConfig, gadget)
	h.svc.KeepOwner(t.Context())
	if got, want := api.take(), []string{"list", "subscribe us/" + gadget, "subscribe us/" + widget}; !slices.Equal(got, want) {
		t.Errorf("calls %v, want %v", got, want)
	}

	h.now = h.now.Add(ownerRetry - time.Second)
	h.svc.KeepOwner(t.Context())
	if got := api.take(); len(got) != 0 {
		t.Errorf("tried again too soon: %v", got)
	}

	api.limit = 0
	h.now = h.now.Add(time.Second)
	h.svc.KeepOwner(t.Context())
	if got, want := api.take(), []string{"list", "subscribe us/" + widget}; !slices.Equal(got, want) {
		t.Errorf("calls %v, want %v", got, want)
	}
}

func TestANewOwnerIDStartsAfresh(t *testing.T) {
	h, api := ownerHarness(t)
	h.watch("us", "widget", store.SourceConfig, widget)
	h.svc.KeepOwner(t.Context())
	api.take()

	fresh := &fakeOwnerAPI{}
	h.svc.ownerAPI, h.svc.ownerKey = fresh, ownerFingerprint("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
	h.svc.KeepOwner(t.Context())
	if got, want := fresh.take(), []string{"list", "subscribe us/" + widget}; !slices.Equal(got, want) {
		t.Errorf("calls %v, want %v", got, want)
	}
}

func TestOwnersOlderSubscriptionsAreBroughtUpToDate(t *testing.T) {
	h, api := ownerHarness(t)
	us := "us"
	api.subs = []OwnedSubscription{
		{ID: "old", Product: widget, Region: &us},
		{ID: "theirs", Product: gadget, Region: &us},
		{ID: "remade", Product: "p4", Region: &us},
	}
	for _, o := range []store.OwnerSubscription{
		// Made with the first settings, and still there.
		{WatchedProduct: store.WatchedProduct{Region: us, Product: widget}, Subscription: "old"},
		// Adopted: its settings are the owner's.
		{WatchedProduct: store.WatchedProduct{Region: us, Product: gadget}, Subscription: "theirs", Adopted: true},
		// Removed in the web app.
		{WatchedProduct: store.WatchedProduct{Region: us, Product: "p3"}, Subscription: "gone"},
		// Removed in the web app and made again there, with the owner's settings.
		{WatchedProduct: store.WatchedProduct{Region: us, Product: "p4"}, Subscription: "was"},
	} {
		if err := h.st.RecordOwnerSubscription(t.Context(), h.svc.ownerKey, o); err != nil {
			t.Fatal(err)
		}
	}
	h.watch(us, "widget", store.SourceConfig, widget)
	h.watch(us, "gadget", store.SourceConfig, gadget)
	h.watch(us, "p3", store.SourceConfig, "p3")
	h.watch(us, "p4", store.SourceConfig, "p4")

	h.svc.KeepOwner(t.Context())
	if got, want := api.take(), []string{"list", "subscribe us/" + widget}; !slices.Equal(got, want) {
		t.Errorf("calls %v, want %v", got, want)
	}
	kept, err := h.st.OwnerSubscriptions(t.Context(), h.svc.ownerKey)
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range kept {
		if want := !k.Adopted; (k.Settings == ownerSettings) != want {
			t.Errorf("%s: settings %d", k.Product, k.Settings)
		}
	}
	if len(api.subs) != 3 {
		t.Errorf("subscriptions %v, want the same three", api.subs)
	}

	h.svc.KeepOwner(t.Context())
	if got := api.take(); len(got) != 0 {
		t.Errorf("brought up to date twice: %v", got)
	}
}
