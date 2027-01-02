package store

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestHiddenDue(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	week := 7 * 24 * time.Hour
	track := func(region, id string) {
		t.Helper()
		if _, err := s.Discover(ctx, region, listed(id, "cat", "Available", ""), false, now); err != nil {
			t.Fatal(err)
		}
	}
	links := func(region string, slugs ...string) {
		t.Helper()
		if err := s.SetHomeLinks(ctx, region, slugs); err != nil {
			t.Fatal(err)
		}
	}
	check := func(region, slug string, seen bool, at time.Time) {
		t.Helper()
		if err := s.RecordHiddenCheck(ctx, region, slug, seen, at); err != nil {
			t.Fatal(err)
		}
	}
	// due lists what is due in us and me: "*" for linked, "c" for checked before, "s" for seen.
	due := func() string {
		t.Helper()
		got, err := s.HiddenDue(ctx, []string{"us", "me"}, now.Add(-week))
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, c := range got {
			k := c.Region + "/" + c.Slug
			for _, f := range []struct {
				on bool
				as string
			}{{c.Linked, "*"}, {c.Checked, "c"}, {c.Seen, "s"}} {
				if f.on {
					k += f.as
				}
			}
			out = append(out, k)
		}
		return strings.Join(out, " ")
	}
	want := func(what, w string) {
		t.Helper()
		if got := due(); got != w {
			t.Errorf("%s: got %q, want %q", what, got, w)
		}
	}

	track("us", "a")
	track("us", "b")
	track("me", "b")
	track("uk", "c") // tracked there, but not a region asked about
	links("me", "b", "z")
	links("uk", "y")
	want("never checked", "me/z* me/a me/c us/c")

	check("me", "z", false, now)
	check("me", "a", true, now.Add(-week-time.Hour))
	check("me", "c", false, now.Add(-week-2*time.Hour))
	want("stale ones come last, stalest first", "us/c me/cc me/acs")

	links("me", "b", "a")
	want("a new link is due at once, and one gone is no reason to look", "me/a*s us/c me/cc")
	links("me", "b", "a")
	check("me", "a", false, now)
	links("me", "b", "a")
	want("a link that was there before isn't", "us/c me/cc")

	// A product every region has lost isn't worth looking for.
	if _, err := s.ProductNotFound(ctx, "uk", "c", 0, now); err != nil {
		t.Fatal(err)
	}
	want("dropped", "")
}

func TestMarkListed(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	for _, region := range []string{"us", "me"} {
		if _, err := s.DiscoverHidden(ctx, region, listed("a", "cat", "Available", ""), false, now); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.MarkListed(ctx, "us", []string{"a", "b"}); err != nil {
		t.Fatal(err)
	}
	items, err := s.Items(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || items[0].Source != SourceHidden || items[1].Source != SourceDiscovered {
		t.Errorf("got %+v", items)
	}
}
