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

	// Nor is one the region keeps off its pages, unless the home page is all we have to go by.
	old := listed("d", "cat", "Available", "")
	old.Tags = []string{"exclude-from-store-grid:me"}
	if _, err := s.Discover(ctx, "uk", old, false, now); err != nil {
		t.Fatal(err)
	}
	want("unlisted in one region", "us/c us/d me/cc")
	check("us", "d", false, now)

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

func TestUnlistedMigration(t *testing.T) {
	ctx := context.Background()
	product := func(region, id, tags, source string) string {
		return strings.NewReplacer("$region", region, "$id", id, "$tags", tags, "$source", source).Replace(`
			INSERT INTO products (region, id, slug, name, title, tags) VALUES ('$region', '$id', '$id', '$id', '$id', '$tags');
			INSERT INTO items (region, slug, source, product_id, added_at) VALUES ('$region', '$id', '$source', '$id', '2027-01-02T16:00:00Z');
			INSERT INTO variants (region, id, product_id, sku, title, status, first_seen, last_checked, last_changed)
				VALUES ('$region', 'v-$id', '$id', '$id', '$id', 'Available', '2027-01-02T16:00:00Z', '2027-01-02T16:00:00Z', '2027-01-02T16:00:00Z');
			INSERT INTO variant_numbers (region, variant_id) VALUES ('$region', 'v-$id');
			INSERT INTO product_metrics (region, product_id, name, value) VALUES ('$region', '$id', 'm', 1);
			INSERT INTO events (ts, region, product_id, variant_id, kind) VALUES ('2027-01-02T16:00:00Z', '$region', '$id', 'v-$id', 'status');`)
	}
	const tag = `["exclude-from-store-grid:ca","exclude-from-store-grid:us"]`
	s := openBeforeMigration(t, "TABLE unlisted",
		product("ca", "old", tag, "hidden"),
		product("ca", "watched", tag, "hidden"),
		product("ca", "listed", tag, "discovered"),
		product("me", "old", tag, "hidden"), // tagged, but not for this region
		product("me", "nas", `[]`, "hidden"),
		`INSERT INTO push_subscriptions (id, subscriber, product, sku, region, restock, price_drop, sold_out, other_status, price_increase, paused)
			VALUES ('s1', 'a', 'watched', '', 'ca', 1, 0, 0, 0, 0, 0), ('s2', 'a', 'old', '', '', 1, 0, 0, 0, 0, 0)`,
		`INSERT INTO hidden_checks (region, slug, checked_at, seen_at) VALUES
			('me', 'sold-out', '2027-01-02T16:00:00Z', '2027-01-02T16:00:00Z'), ('me', 'gone', '2027-01-02T16:00:00Z', '')`)

	column := func(query string) string {
		t.Helper()
		rows, err := s.db.QueryContext(ctx, query)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = rows.Close() }()
		var out []string
		for rows.Next() {
			var v string
			if err := rows.Scan(&v); err != nil {
				t.Fatal(err)
			}
			out = append(out, v)
		}
		return strings.Join(out, " ")
	}
	const kept = "ca/listed ca/watched me/nas me/old"
	for table, id := range map[string]string{"products": "id", "items": "product_id", "variants": "product_id", "product_metrics": "product_id", "events": "product_id"} {
		if got := column(`SELECT region || '/' || ` + id + ` FROM ` + table + ` ORDER BY 1`); got != kept {
			t.Errorf("%s has %q, want %q", table, got, kept)
		}
	}
	if got := column(`SELECT COUNT(*) FROM variant_numbers`); got != "5" {
		t.Errorf("kept %s variant numbers, want all 5", got)
	}
	if got := column(`SELECT slug FROM hidden_checks WHERE checked_at = ''`); got != "sold-out" {
		t.Errorf("due another look: %q", got)
	}
}
