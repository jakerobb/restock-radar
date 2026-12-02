package poller

import (
	"context"
	"strings"
	"testing"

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
		for _, m := range n.sent {
			out = append(out, m.Title)
		}
		n.sent = nil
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
