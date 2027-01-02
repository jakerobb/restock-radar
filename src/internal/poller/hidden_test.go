package poller

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// hiddenFetcher is a store with two regions: pages are its category pages and
// products its product pages, both by "region/id". Anything else isn't found.
type hiddenFetcher struct {
	pages    map[string]*unistore.Category
	products map[string]unistore.Product
	errs     map[string]error
	asked    []string // the product pages asked for
}

func (f *hiddenFetcher) FetchCategory(_ context.Context, r config.Region, id string) (*unistore.Category, error) {
	if c := f.pages[r.ID+"/"+id]; c != nil {
		return c, nil
	}
	return nil, unistore.ErrNotFound
}

func (f *hiddenFetcher) FetchProduct(_ context.Context, r config.Region, slug string) (*unistore.Product, error) {
	k := r.ID + "/" + slug
	f.asked = append(f.asked, k)
	if err := f.errs[k]; err != nil {
		return nil, err
	}
	if p, ok := f.products[k]; ok {
		p.Detailed = true
		return &p, nil
	}
	return nil, fmt.Errorf("%w: %s", unistore.ErrNotFound, slug)
}

// take returns the product pages asked for since the last call, sorted.
func (f *hiddenFetcher) take() string {
	out := slices.Sorted(slices.Values(f.asked))
	f.asked = nil
	return strings.Join(out, " ")
}

// hiddenSetup is a US store listing nas and cam, and a UAE one listing cam only.
func hiddenSetup(t *testing.T) (*Poller, *hiddenFetcher, *fakeNotifier, regionLister) {
	t.Helper()
	p, _, n := setup(t)
	ctx := context.Background()
	if _, _, err := p.store.SyncConfigItems(ctx, nil, time.Now()); err != nil { // no watched products
		t.Fatal(err)
	}
	p.cfg.Regions = append(p.cfg.Regions, config.Region{ID: "me", BaseURL: "https://me.store.example", Path: "me/en"})
	nas, cam := listing("nas", "nas", "storage", "Available"), listing("cam", "cam", "cameras", "Available")
	f := &hiddenFetcher{
		pages: map[string]*unistore.Category{
			"us/storage": {Subcategories: []string{"storage"}, Products: []unistore.Product{nas}},
			"us/cameras": {Subcategories: []string{"cameras"}, Products: []unistore.Product{cam}},
			"me/cameras": {Subcategories: []string{"cameras"}, Products: []unistore.Product{cam}},
		},
		products: map[string]unistore.Product{"us/nas": nas, "us/cam": cam, "me/cam": cam},
		errs:     map[string]error{},
	}
	p.fetcher = f
	ids := unistore.CategoryIDs{Linked: []string{"cameras"}, Listed: []string{"cameras", "storage"}, Products: []string{"cam"}}
	l := regionLister{"us": ids, "me": ids}
	p.SetCategoryLister(l)
	return p, f, n, l
}

// sources is what is tracked, by "region/slug", and how each was found.
func sources(t *testing.T, p *Poller) map[string]string {
	t.Helper()
	items, err := p.store.Items(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, it := range items {
		out[it.Region+"/"+it.Slug] = it.Source
	}
	return out
}

func titles(t *testing.T, p *Poller, n *fakeNotifier) string {
	t.Helper()
	var out []string
	for _, m := range n.take(t, p) {
		out = append(out, m.Title)
	}
	return strings.Join(out, "|")
}

func TestFindsAndPollsAProductNoCategoryPageLists(t *testing.T) {
	p, f, n, _ := hiddenSetup(t)
	ctx := context.Background()
	// The UAE sells the NAS, but has no page for its category.
	f.products["me/nas"] = listing("nas", "nas", "storage", "Available")

	p.cycle(ctx)
	if got := sources(t, p); got["me/nas"] != store.SourceHidden || got["us/nas"] != store.SourceDiscovered {
		t.Fatalf("tracked %v", got)
	}
	if got := titles(t, p, n); got != "" {
		t.Fatalf("the first look through a region must be silent, got %q", got)
	}

	// It is read by its own page each cycle, so a sell-out and restock are seen.
	f.take()
	f.products["me/nas"] = listing("nas", "nas", "storage", "SoldOut")
	p.cycle(ctx)
	if got := f.take(); got != "me/nas" {
		t.Fatalf("asked for %q", got)
	}
	f.products["me/nas"] = listing("nas", "nas", "storage", "Available")
	p.cycle(ctx)
	if got := titles(t, p, n); !strings.Contains(got, "Nas") {
		t.Fatalf("a restock should be recorded, got %q", got)
	}

	// Once a category page lists it, that page is enough.
	f.pages["me/storage"] = f.pages["us/storage"]
	clear(p.missing)
	p.cycle(ctx)
	f.take()
	p.cycle(ctx)
	if got := f.take(); got != "" {
		t.Errorf("a listed product needs no request of its own, asked for %q", got)
	}
	if got := sources(t, p)["me/nas"]; got != store.SourceDiscovered {
		t.Errorf("source is %q", got)
	}
}

func TestLeavesAloneWhatTheStoreKeepsOffItsPages(t *testing.T) {
	p, f, n, l := hiddenSetup(t)
	ctx := context.Background()
	tagged := func(pr unistore.Product, region string) unistore.Product {
		pr.Tags = []string{"exclude-from-store-grid:" + region}
		return pr
	}
	// The US lists an old camera that the UAE keeps off its pages. The UAE's home
	// page still links to an old router, in stock, and to a page that has gone.
	old := tagged(listing("old", "old", "cameras", "Available"), "me")
	f.pages["us/cameras"].Products = append(f.pages["us/cameras"].Products, old)
	f.products["us/old"], f.products["me/old"] = old, old
	f.products["me/router"] = tagged(listing("router", "router", "routers", "Available"), "me")
	// One kept off another region's pages is as good as any here.
	f.products["me/hub"] = tagged(listing("hub", "hub", "hubs", "SoldOut"), "us")
	// The UAE's store has a page for the NAS, but sells it only through distributors.
	f.products["me/nas"] = listing("nas", "nas", "storage", unistore.StatusRegionNotAvailable)
	ids := l["me"]
	ids.Products = []string{"cam", "gone", "hub", "router"}
	l["me"] = ids

	p.cycle(ctx)
	got := sources(t, p)
	if got["me/hub"] != store.SourceHidden {
		t.Errorf("a sold-out product should be tracked: %v", got)
	}
	for _, k := range []string{"me/gone", "me/nas", "me/old", "me/router"} {
		if got[k] != "" {
			t.Errorf("%s shouldn't be tracked", k)
		}
	}
	if asked := f.take(); strings.Contains(asked, "me/old") || !strings.Contains(asked, "me/router") {
		t.Errorf("only a product whose tags we don't know needs asking for, asked for %q", asked)
	}

	// The hub is polled, but not looked for in the US, whose tag it has. The
	// others aren't asked for again until their week is up.
	p.cycle(ctx)
	if got := f.take(); got != "me/hub" {
		t.Errorf("asked for %q", got)
	}

	// Without its tag the router is tracked, but it isn't new to the store.
	f.products["me/router"] = listing("router", "router", "routers", "Available")
	if err := p.store.RecordHiddenCheck(ctx, "me", "router", true, time.Now().Add(-hiddenRecheck-time.Hour)); err != nil {
		t.Fatal(err)
	}
	p.cycle(ctx)
	if got := sources(t, p)["me/router"]; got != store.SourceHidden {
		t.Errorf("source is %q", got)
	}
	if got := titles(t, p, n); got != "" {
		t.Errorf("announced %q", got)
	}
}

func TestAnnouncesHiddenProductsAfterTheBaseline(t *testing.T) {
	p, f, n, l := hiddenSetup(t)
	ctx := context.Background()
	p.cycle(ctx)
	if got := titles(t, p, n); got != "" {
		t.Fatalf("announced %q", got)
	}

	// A home page's new link is looked at once the page is read again.
	f.products["me/hub"] = listing("hub", "hub", "hubs", "Available")
	ids := l["me"]
	ids.Products = []string{"cam", "hub"}
	l["me"] = ids
	clear(p.discoverAt)
	p.cycle(ctx)
	if got := titles(t, p, n); got != "New product! [ME] Hub" {
		t.Errorf("got %q", got)
	}
}

func TestHiddenSearchIsPaced(t *testing.T) {
	p, f, n, _ := hiddenSetup(t)
	ctx := context.Background()
	page := f.pages["us/storage"]
	for i := range hiddenBatch + 2 {
		slug := fmt.Sprintf("disk-%d", i)
		pr := listing(slug, slug, "storage", "Available")
		page.Products = append(page.Products, pr)
		f.products["us/"+slug], f.products["me/"+slug] = pr, pr
	}
	hidden := func() (n int) {
		for _, s := range sources(t, p) {
			if s == store.SourceHidden {
				n++
			}
		}
		return n
	}
	p.cycle(ctx)
	if got := hidden(); got != hiddenBatch {
		t.Errorf("found %d in the first cycle, want %d", got, hiddenBatch)
	}
	if done, _ := p.store.HiddenBaselined(ctx, "me"); done {
		t.Error("the region hasn't been looked through yet")
	}
	p.cycle(ctx)
	if got := hidden(); got != hiddenBatch+2 {
		t.Errorf("found %d after two cycles, want %d", got, hiddenBatch+2)
	}
	if done, _ := p.store.HiddenBaselined(ctx, "me"); !done {
		t.Error("the region has been looked through")
	}
	if got := titles(t, p, n); got != "" {
		t.Errorf("announced %q", got)
	}
}

func TestHiddenSearchFailures(t *testing.T) {
	p, f, _, _ := hiddenSetup(t)
	ctx := context.Background()
	f.errs["me/nas"] = &unistore.HTTPError{Status: 403}
	if !p.cycle(ctx) {
		t.Error("a block should end the cycle")
	}
	if done, _ := p.store.HiddenBaselined(ctx, "me"); done {
		t.Error("a blocked search isn't complete")
	}

	// A page that fails is left alone for a day, and doesn't hold the region up.
	f.errs["me/nas"] = errors.New("timeout")
	p.cycle(ctx)
	f.take()
	p.cycle(ctx)
	if got := f.take(); got != "" {
		t.Errorf("asked for %q", got)
	}
	if done, _ := p.store.HiddenBaselined(ctx, "me"); !done {
		t.Error("a failing page shouldn't keep the region from being complete")
	}
}

func TestHiddenSearchStopsAtTheMost(t *testing.T) {
	p, f, n, _ := hiddenSetup(t)
	ctx := context.Background()
	p.cycle(ctx)
	for i := range maxHidden {
		id := fmt.Sprintf("h%d", i)
		pr := listing(id, id, "odds", "Available")
		f.products["us/"+id] = pr
		if _, err := p.store.DiscoverHidden(ctx, "us", &pr, false, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	n.sent, f.asked = nil, nil
	p.cycle(ctx)
	p.cycle(ctx)
	if strings.Contains(f.take(), "me/") {
		t.Error("the search should have stopped")
	}
	if len(n.sent) != 1 || !strings.Contains(n.sent[0].Title, "too many hidden products") {
		t.Errorf("want one alert, got %+v", n.sent)
	}
}

func TestHiddenSearchWaitsForCategories(t *testing.T) {
	p, f, _, l := hiddenSetup(t)
	ids := l["me"]
	ids.Listed = nil // the region's categories can't all be read yet
	l["me"] = ids
	f.products["me/nas"] = listing("nas", "nas", "storage", "Available")
	p.cycle(context.Background())
	if got := f.take(); strings.Contains(got, "me/nas") {
		t.Errorf("asked for %q", got)
	}
}

func TestDroppedHiddenProductsAreNotPolled(t *testing.T) {
	p, f, _, _ := hiddenSetup(t)
	ctx := context.Background()
	f.products["me/nas"] = listing("nas", "nas", "storage", "Available")
	p.cycle(ctx)
	delete(f.products, "me/nas")
	long := time.Now().Add(-dropAfter - time.Hour)
	if _, err := p.store.ProductNotFound(ctx, "me", "nas", dropAfter, long); err != nil {
		t.Fatal(err)
	}
	p.cycle(ctx) // says so again, long enough after
	f.take()
	p.cycle(ctx)
	if got := f.take(); got != "" {
		t.Errorf("asked for %q", got)
	}
}
