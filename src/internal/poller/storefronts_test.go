package poller

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// fakeStorefronts lists stores as "us:open", "ph:closed" or "kr:error".
type fakeStorefronts struct{ list []string }

func (f *fakeStorefronts) FetchStorefronts(context.Context, config.Region) ([]unistore.Storefront, error) {
	var out []unistore.Storefront
	for _, s := range f.list {
		id, _, _ := strings.Cut(s, ":")
		out = append(out, unistore.Storefront{ID: id, URL: "https://" + id + ".example/" + id})
	}
	return out, nil
}

func (f *fakeStorefronts) StorefrontOpen(_ context.Context, s unistore.Storefront) (bool, error) {
	for _, l := range f.list {
		if id, state, _ := strings.Cut(l, ":"); id == s.ID {
			if state == "error" {
				return false, &unistore.HTTPError{Status: 503, URL: s.URL}
			}
			return state == "open", nil
		}
	}
	return false, errors.New("not listed")
}

func setupStorefronts(t *testing.T) (look func(list ...string) string, p *Poller, n *fakeNotifier) {
	p, _, n = setup(t)
	f := &fakeStorefronts{}
	p.SetStorefrontLister(f)
	return func(list ...string) string {
		t.Helper()
		f.list = list
		n.sent = nil
		p.storefrontsAt = time.Time{}
		if p.cycle(context.Background()) {
			t.Error("the cycle was abandoned")
		}
		var out []string
		for _, m := range n.sent {
			out = append(out, m.Title+" | "+m.Body+" | "+m.Click)
		}
		return strings.Join(out, "\n")
	}, p, n
}

func TestReportsChangesToTheStoresRegions(t *testing.T) {
	look, _, _ := setupStorefronts(t)
	const title = "Restock Radar: UniFi store regions changed | "
	for _, step := range []struct {
		name string
		list []string
		want string
	}{
		{"the first look is silent", []string{"us:open", "ph:closed"}, ""},
		{"nothing changed", []string{"us:open", "ph:closed"}, ""},
		{"one opens", []string{"us:open", "ph:open"},
			title + "PH has opened. Restock Radar doesn't track it yet. | https://ph.example/ph"},
		{"said once", []string{"us:open", "ph:open"}, ""},
		{"an error says nothing either way", []string{"us:error", "ph:error"}, ""},
		{"one closes", []string{"us:open", "ph:closed"},
			title + "PH has closed: its address no longer leads to its own pages. | https://ph.example/ph"},
		{"several at once", []string{"us:closed", "kr:closed", "au:open"},
			title + "AU is new, and open. Restock Radar doesn't track it yet.\n" +
				"KR is new to the store's list, but not open yet.\n" +
				"PH is gone from the store's list. It wasn't open.\n" +
				"US has closed: its address no longer leads to its own pages. | "},
		{"a tracked one opens", []string{"us:open", "kr:closed", "au:open"}, title + "US has opened. | https://us.example/us"},
		{"an open one goes", []string{"us:open", "kr:closed"}, title + "AU was open, and is gone from the store's list. | "},
		{"a new one that fails waits", []string{"us:open", "kr:closed", "ph:error"}, ""},
		{"until it answers", []string{"us:open", "kr:closed", "ph:closed"},
			title + "PH is new to the store's list, but not open yet. | https://ph.example/ph"},
	} {
		if got := look(step.list...); got != step.want {
			t.Errorf("%s:\n got %q\nwant %q", step.name, got, step.want)
		}
	}
}

func TestStoreRegionsFirstLookWaitsForEveryAnswer(t *testing.T) {
	look, _, _ := setupStorefronts(t)
	// Recording only us here would announce ph as new on the next look.
	for _, list := range [][]string{{"us:open", "ph:error"}, {"us:open", "ph:closed"}} {
		if got := look(list...); got != "" {
			t.Errorf("%v: got %q", list, got)
		}
	}
	if got := look("us:open", "ph:open"); !strings.Contains(got, "PH has opened") {
		t.Errorf("got %q", got)
	}
}

func TestStoreRegionChangeIsRetriedUntilSent(t *testing.T) {
	look, _, n := setupStorefronts(t)
	look("us:open", "ph:closed")
	n.fail = true
	look("us:open", "ph:open")
	n.fail = false
	if got := look("us:open", "ph:open"); !strings.Contains(got, "PH has opened") {
		t.Errorf("got %q", got)
	}
}

func TestAlertsOnceWhenNoStoreRegionsAreListed(t *testing.T) {
	look, p, _ := setupStorefronts(t)
	look("us:open", "ph:closed")
	if got := look(); !strings.Contains(got, "can't list store regions") {
		t.Errorf("got %q", got)
	}
	if got := look(); got != "" {
		t.Errorf("alerted twice: %q", got)
	}
	// An empty list isn't taken for every region leaving.
	if was, err := p.store.Storefronts(context.Background()); err != nil || len(was) != 2 {
		t.Errorf("recorded %v (%v)", was, err)
	}
}

func TestStoreRegionsAreCheckedDaily(t *testing.T) {
	look, p, _ := setupStorefronts(t)
	look("us:open", "ph:closed")
	if d := time.Until(p.storefrontsAt); d < 23*time.Hour {
		t.Errorf("next look in %s, want a day", d)
	}
	look("us:open", "ph:error")
	if d := time.Until(p.storefrontsAt); d > time.Hour {
		t.Errorf("next look after a failure in %s, want an hour", d)
	}
}
