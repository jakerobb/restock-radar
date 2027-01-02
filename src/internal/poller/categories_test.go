package poller

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

type fakeLister struct{ ids unistore.CategoryIDs }

func (l *fakeLister) FetchCategoryIDs(context.Context, config.Region) (unistore.CategoryIDs, error) {
	return l.ids, nil
}

func TestAnnouncesCategoriesThatAppearAfterTheBaseline(t *testing.T) {
	p, base, n := setup(t)
	ctx := context.Background()
	f := &regionFetcher{fakeFetcher: *base, pages: map[string]*unistore.Category{}}
	p.fetcher = f
	l := &fakeLister{unistore.CategoryIDs{Linked: []string{"wifi-a"}, Listed: []string{"wifi-a"}}}
	p.SetCategoryLister(l)
	page := func(id string, subs []string, products ...unistore.Product) {
		f.pages["us/"+id] = &unistore.Category{Subcategories: subs, Products: products}
	}
	titles := func() string {
		var out []string
		for _, m := range n.take(t, p) {
			out = append(out, m.Title)
		}
		clear(p.discoverAt)
		return strings.Join(out, "|")
	}

	page("wifi-a", []string{"wifi-a"}, listing("a", "alpha", "wifi-a", "Available"))
	p.cycle(ctx)
	if got := titles(); got != "" {
		t.Fatalf("the first look must be silent, got %q", got)
	}

	page("wifi-a", []string{"wifi-a", "wifi-b"}, listing("a", "alpha", "wifi-a", "Available"), listing("b", "beta", "wifi-b", "Available"))
	p.cycle(ctx)
	if got := titles(); got != "New subcategory! Wifi B|New product! Beta" {
		t.Fatalf("new subcategory: got %q", got)
	}

	l.ids.Listed = []string{"wifi-a", "lamps-desk"}
	page("lamps-desk", []string{"lamps-desk", "lamps-floor"}, listing("l", "lamp", "lamps-desk", "Available"))
	p.cycle(ctx)
	if got := titles(); got != "New category! Lamps Desk and more|New product! Lamp" {
		t.Fatalf("new category: got %q", got)
	}
	p.cycle(ctx)
	if got := titles(); got != "" {
		t.Fatalf("announced twice: %q", got)
	}
}

func TestAlertsOnceWhenACategorySourceIsEmpty(t *testing.T) {
	p, _, n := setup(t)
	p.SetCategoryLister(&fakeLister{unistore.CategoryIDs{Linked: []string{"wifi-a"}}})
	p.fetcher = &regionFetcher{pages: map[string]*unistore.Category{}, fakeFetcher: fakeFetcher{status: "SoldOut"}}
	p.cycle(context.Background())
	clear(p.discoverAt)
	p.cycle(context.Background())
	if len(n.sent) != 1 || !strings.Contains(n.sent[0].Title, "list categories") {
		t.Fatalf("want one alert, got %+v", n.sent)
	}
}

// regionLister answers each region with ids of its own.
type regionLister map[string]unistore.CategoryIDs

func (l regionLister) FetchCategoryIDs(_ context.Context, r config.Region) (unistore.CategoryIDs, error) {
	return l[r.ID], nil
}

func TestCollectionsAreAdoptedThenAnnounced(t *testing.T) {
	p, base, n := setup(t)
	ctx := context.Background()
	p.cfg.Regions = append(p.cfg.Regions, config.Region{ID: "tw", BaseURL: "https://tw.store.example", Path: "tw/en"})
	f := &regionFetcher{fakeFetcher: *base, pages: map[string]*unistore.Category{}}
	f.details = map[string]unistore.Product{}
	f.unsold = map[string]bool{"us/ua-baseballcap-blk": true, "tw/ui-hoodie": true, "tw/ui-shirt": true, "tw/mug": true}
	p.fetcher = f
	page := func(key string, products ...unistore.Product) {
		_, id, _ := strings.Cut(key, "/")
		f.pages[key] = &unistore.Category{Subcategories: []string{id}, Products: products}
		for _, pr := range products {
			// The product endpoint names no category for a collection's products.
			pr.Category = ""
			f.details[pr.Slug] = pr
		}
	}
	sent := func() []string {
		var out []string
		for _, m := range n.take(t, p) {
			out = append(out, m.Title)
		}
		clear(p.discoverAt)
		return out
	}

	// Collections arrive in regions whose categories have long had a baseline.
	cats := unistore.CategoryIDs{Linked: []string{"wifi-a"}, Listed: []string{"wifi-a"}}
	for _, r := range []string{"us", "tw"} {
		if err := p.store.SetCategoryBaseline(ctx, r, time.Now()); err != nil {
			t.Fatal(err)
		}
		if err := p.store.RecordCategories(ctx, r, []string{"wifi-a"}, false, time.Now()); err != nil {
			t.Fatal(err)
		}
		page(r + "/wifi-a")
	}
	us := cats
	// usw-industrial is filed in a category, so it has no page of its own to read.
	us.Collections = []string{"collection:apparel", "collection:usw-industrial"}
	// Taiwan sells apparel without linking to it.
	p.SetCategoryLister(regionLister{"us": us, "tw": cats})
	page("us/collection:apparel", listing("h", "ui-hoodie", "collection:apparel", "SoldOut"))
	page("tw/collection:apparel", listing("c", "ua-baseballcap-blk", "collection:apparel", "SoldOut"))

	p.cycle(ctx)
	if got := sent(); len(got) != 0 {
		t.Fatalf("the first look at collections must be silent, got %q", got)
	}
	items, err := p.store.Items(ctx)
	if err != nil {
		t.Fatal(err)
	}
	tracked := map[string]string{}
	for _, it := range items {
		tracked[it.Region+"/"+it.Slug] = it.Category
	}
	if tracked["us/ui-hoodie"] != "collection:apparel" || tracked["tw/ua-baseballcap-blk"] != "collection:apparel" {
		t.Fatalf("apparel should be tracked in both regions, got %v", tracked)
	}

	// From then on, a product new to a collection is announced, and so is a new collection.
	page("us/collection:apparel", listing("h", "ui-hoodie", "collection:apparel", "SoldOut"), listing("s", "ui-shirt", "collection:apparel", "Available"))
	us.Collections = append(us.Collections, "collection:drinkware")
	p.SetCategoryLister(regionLister{"us": us, "tw": cats})
	page("us/collection:drinkware", listing("m", "mug", "collection:drinkware", "Available"))
	clicks := map[string]string{}
	p.cycle(ctx)
	var got []string
	for _, m := range n.take(t, p) {
		clicks[m.Title] = m.Click
		got = append(got, m.Title)
	}
	clear(p.discoverAt)
	if got := strings.Join(got, "|"); got != "New collection! [US] Drinkware|New product! [US] Mug|New product! [US] Ui-shirt" {
		t.Fatalf("got %q", got)
	}
	if got := clicks["New collection! [US] Drinkware"]; got != "https://store.example/us/en/collections/drinkware" {
		t.Errorf("the announcement should link the collection's page, got %q", got)
	}

	p.cycle(ctx)
	if got := sent(); len(got) != 0 {
		t.Fatalf("announced twice: %q", got)
	}
	if calls := f.callsTo("us/collection:usw-industrial"); calls != 1 {
		t.Errorf("a collection with no page of its own should be left alone for a day, asked %d times", calls)
	}
}
