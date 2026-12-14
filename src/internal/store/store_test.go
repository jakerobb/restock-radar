package store

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

func product(status string, price int64) *unistore.Product {
	return &unistore.Product{
		ID: "p1", Slug: "widget", Name: "Widget", Title: "Widget",
		Variants: []unistore.Variant{{
			ID: "v1", SKU: "W-1", Title: "US", Status: status,
			Price: &unistore.Money{Amount: price, Currency: "USD"},
		}},
	}
}

func openTest(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

// openBeforeMigration opens a database whose schema stops just short of the migration containing marker, with the
// setup statements run against it, so that opening it applies that migration and every one after.
func openBeforeMigration(t *testing.T, marker string, setup ...string) *Store {
	t.Helper()
	prior := slices.IndexFunc(migrations, func(m string) bool { return strings.Contains(m, marker) })
	if prior < 0 {
		t.Fatalf("no migration contains %q", marker)
	}
	path := filepath.Join(t.TempDir(), "old.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range append(append(slices.Clone(migrations[:prior]), fmt.Sprintf(`PRAGMA user_version = %d`, prior)), setup...) {
		if _, err := raw.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	_ = raw.Close()
	s, err := Open(path)
	if err != nil {
		t.Fatalf("upgrade failed: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	var version int
	if err := s.db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil || version != len(migrations) {
		t.Fatalf("user_version = %d (%v), want %d", version, err, len(migrations))
	}
	return s
}

func TestApplyDetectsChanges(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()

	events, err := s.Apply(ctx, "us", product("SoldOut", 10900), now)
	if err != nil || len(events) != 0 {
		t.Fatalf("first observation is a baseline: events=%v err=%v", events, err)
	}
	events, _ = s.Apply(ctx, "us", product("SoldOut", 10900), now)
	if len(events) != 0 {
		t.Fatalf("no change, want no events, got %v", events)
	}

	events, err = s.Apply(ctx, "us", product("Available", 10900), now)
	if err != nil || len(events) != 1 || events[0].Kind != KindStatus ||
		events[0].OldStatus != "SoldOut" || events[0].NewStatus != "Available" || events[0].ProductSlug != "widget" {
		t.Fatalf("want one status event, got %+v err=%v", events, err)
	}

	events, _ = s.Apply(ctx, "us", product("Available", 9900), now)
	if len(events) != 1 || events[0].Kind != KindPrice || *events[0].OldPriceCents != 10900 || *events[0].NewPriceCents != 9900 {
		t.Fatalf("want one price event, got %+v", events)
	}

	events, _ = s.Apply(ctx, "us", product("SoldOut", 8900), now)
	if len(events) != 2 {
		t.Fatalf("status and price together should yield two events, got %+v", events)
	}
}

func TestPendingAndNotified(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	_, _ = s.Apply(ctx, "us", product("SoldOut", 10900), now)
	events, _ := s.Apply(ctx, "us", product("Available", 10900), now)

	pending, err := s.PendingEvents(ctx)
	if err != nil || len(pending) != 1 {
		t.Fatalf("want 1 pending, got %v err=%v", pending, err)
	}
	if err := s.MarkNotified(ctx, events[0].ID, now); err != nil {
		t.Fatal(err)
	}
	if pending, _ = s.PendingEvents(ctx); len(pending) != 0 {
		t.Fatalf("want none pending, got %v", pending)
	}

	all, _ := s.Events(ctx, "us", 0, 10)
	if len(all) != 1 || all[0].NotifiedAt == nil {
		t.Fatalf("want 1 notified event, got %+v", all)
	}
	if other, _ := s.Events(ctx, "gb", 0, 10); len(other) != 0 {
		t.Fatalf("region filter failed: %+v", other)
	}
}

func TestVariants(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	_, _ = s.Apply(ctx, "us", product("Available", 10900), time.Now())
	vs, err := s.Variants(ctx, "us")
	if err != nil || len(vs) != 1 || vs[0].Status != "Available" || *vs[0].PriceCents != 10900 {
		t.Fatalf("unexpected variants %+v err=%v", vs, err)
	}
}

func TestSyncConfigItems(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()

	added, removed, err := s.SyncConfigItems(ctx, []ItemKey{{"us", "a"}, {"us", "b"}}, now)
	if err != nil || added != 2 || removed != 0 {
		t.Fatalf("first sync: added=%d removed=%d err=%v", added, removed, err)
	}
	if isNew, _ := s.AddItem(ctx, "us", "ui-added", SourceUI, "", now); !isNew {
		t.Fatal("UI item should be new")
	}
	if isNew, _ := s.AddItem(ctx, "us", "ui-added", SourceUI, "", now); isNew {
		t.Fatal("duplicate add should be a no-op")
	}

	// b leaves the config, c joins; the UI item must survive.
	added, removed, err = s.SyncConfigItems(ctx, []ItemKey{{"us", "a"}, {"us", "c"}}, now)
	if err != nil || added != 1 || removed != 1 {
		t.Fatalf("second sync: added=%d removed=%d err=%v", added, removed, err)
	}
	items, _ := s.Items(ctx)
	var got []string
	for _, it := range items {
		got = append(got, it.Slug+":"+it.Source)
	}
	if len(got) != 3 || got[0] != "a:config" || got[1] != "c:config" || got[2] != "ui-added:ui" {
		t.Fatalf("unexpected items: %v", got)
	}

	// A config entry that matches a UI item takes it over.
	if added, _, _ := s.SyncConfigItems(ctx, []ItemKey{{"us", "a"}, {"us", "c"}, {"us", "ui-added"}}, now); added != 1 {
		t.Fatalf("config should claim the UI item, added=%d", added)
	}

	if err := s.LinkItem(ctx, "us", "a", "p1"); err != nil {
		t.Fatal(err)
	}
	items, _ = s.Items(ctx)
	if items[0].ProductID != "p1" {
		t.Fatalf("item not linked: %+v", items[0])
	}
}

func TestMarkFailedStopsRetrying(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	_, _ = s.Apply(ctx, "us", product("SoldOut", 10900), now)
	events, _ := s.Apply(ctx, "us", product("Available", 10900), now)

	if err := s.MarkFailed(ctx, events[0].ID, now); err != nil {
		t.Fatal(err)
	}
	if pending, _ := s.PendingEvents(ctx); len(pending) != 0 {
		t.Fatalf("a failed event must not be pending: %v", pending)
	}
	if st, _ := s.Stats(ctx); st.PendingEvents != 0 {
		t.Fatalf("stats should not count failed events as pending: %+v", st)
	}
	all, _ := s.Events(ctx, "us", 0, 10)
	if len(all) != 1 || all[0].FailedAt == nil || all[0].NotifiedAt != nil {
		t.Fatalf("history should record the failure: %+v", all)
	}
}

func TestUpgradeKeepsPendingEvents(t *testing.T) {
	s := openBeforeMigration(t, "ADD COLUMN failed_at",
		`INSERT INTO events (ts, region, product_id, variant_id, kind) VALUES ('2026-10-05T00:00:00Z', 'us', 'p', 'v', 'status')`)
	if st, err := s.Stats(context.Background()); err != nil || st.PendingEvents != 1 {
		t.Fatalf("existing event lost: %+v %v", st, err)
	}
}

func TestEventPreviousStateSince(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	_, _ = s.Apply(ctx, "us", product("SoldOut", 10900), t0)

	// The price change in between must not reset the clock on the status.
	_, _ = s.Apply(ctx, "us", product("SoldOut", 11900), t0.Add(time.Hour))
	events, _ := s.Apply(ctx, "us", product("Available", 11900), t0.Add(2*time.Hour))
	if len(events) != 1 || !events[0].PreviousStateSince.Equal(t0) || !events[0].PreviousStateSinceFirstSeen ||
		events[0].OldPriceCents == nil || *events[0].OldPriceCents != 11900 {
		t.Fatalf("first change should measure from first seen with the old price, got %+v", events)
	}

	t1 := t0.Add(5 * time.Hour)
	events, _ = s.Apply(ctx, "us", product("SoldOut", 11900), t1)
	if len(events) != 1 || !events[0].PreviousStateSince.Equal(t0.Add(2*time.Hour)) || events[0].PreviousStateSinceFirstSeen {
		t.Fatalf("later change should measure from the previous status event, got %+v", events)
	}
}

func TestHistoryReconstructsTimeline(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	_, _ = s.Apply(ctx, "us", product("SoldOut", 10900), t0)
	_, _ = s.Apply(ctx, "us", product("Available", 10900), t0.Add(24*time.Hour))
	_, _ = s.Apply(ctx, "us", product("Available", 9900), t0.Add(48*time.Hour))
	_, _ = s.Apply(ctx, "us", product("Available", 9900), t0.Add(72*time.Hour))

	h, err := s.History(ctx, t0.Add(-time.Hour))
	if err != nil || len(h) != 1 {
		t.Fatalf("history=%+v err=%v", h, err)
	}
	pts := h[0].Points
	if len(pts) != 3 || pts[0].Status != "SoldOut" || *pts[0].PriceCents != 10900 ||
		pts[1].Status != "Available" || *pts[1].PriceCents != 10900 ||
		pts[2].Status != "Available" || *pts[2].PriceCents != 9900 {
		t.Fatalf("unexpected points: %+v", pts)
	}
	if !h[0].From.Equal(t0) || !h[0].Until.Equal(t0.Add(72*time.Hour)) {
		t.Fatalf("from/until = %v / %v", h[0].From, h[0].Until)
	}

	// A window starting mid-way keeps only the state in effect at its start onward.
	h, _ = s.History(ctx, t0.Add(36*time.Hour))
	pts = h[0].Points
	if len(pts) != 2 || pts[0].Status != "Available" || *pts[0].PriceCents != 10900 || *pts[1].PriceCents != 9900 ||
		!pts[0].Time.Equal(t0.Add(24*time.Hour)) {
		t.Fatalf("unexpected windowed points: %+v", pts)
	}

	// A window it didn't change in has nothing to draw but its current state, which /v1/products has.
	if h, err := s.History(ctx, t0.Add(60*time.Hour)); err != nil || len(h) != 0 {
		t.Fatalf("unchanged variant: %+v (%v)", h, err)
	}
}

func TestHistoryLeavesOutVariantsNoLongerListed(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	other := func(status string) *unistore.Product {
		p := product(status, 10900)
		p.Variants[0].ID = "v9"
		return p
	}
	for i, p := range []*unistore.Product{other("SoldOut"), other("Available"), product("SoldOut", 10900), product("Available", 10900)} {
		if _, err := s.Apply(ctx, "us", p, t0.Add(time.Duration(i)*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	h, err := s.History(ctx, t0.Add(-time.Hour))
	if err != nil || len(h) != 1 || h[0].VariantID != "v1" {
		t.Fatalf("history=%+v err=%v", h, err)
	}
}

func TestHistoryGivesPriceReasons(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	p := product("Available", 10900)
	p.SurchargeTypes = []string{}
	_, _ = s.Apply(ctx, "us", p, t0)
	p.SurchargeTypes = []string{"Memory"}
	p.Variants[0].PriceWithSurcharges = &unistore.Money{Amount: 12000, Currency: "USD"}
	_, _ = s.Apply(ctx, "us", p, t0.Add(time.Hour))
	p.Variants[0].Status = "SoldOut"
	_, _ = s.Apply(ctx, "us", p, t0.Add(2*time.Hour))

	h, err := s.History(ctx, t0.Add(-time.Hour))
	if err != nil || len(h) != 1 {
		t.Fatalf("history=%+v err=%v", h, err)
	}
	pts := h[0].Points
	if len(pts) != 3 || pts[0].PriceReason != "" || pts[1].PriceReason != "Memory surcharge added" || pts[2].PriceReason != "" {
		t.Fatalf("unexpected reasons: %+v", pts)
	}
}

func TestHistoryIncludesSurcharges(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	p := product("Available", 10900)
	p.SurchargeTypes = []string{"Memory"}
	p.Variants[0].PriceWithSurcharges = &unistore.Money{Amount: 12000, Currency: "USD"}
	_, _ = s.Apply(ctx, "us", p, t0)
	p.Variants[0].PriceWithSurcharges = &unistore.Money{Amount: 13000, Currency: "USD"}
	_, _ = s.Apply(ctx, "us", p, t0.Add(24*time.Hour))

	h, err := s.History(ctx, t0.Add(-time.Hour))
	if err != nil || len(h) != 1 || len(h[0].Points) != 2 {
		t.Fatalf("history=%+v err=%v", h, err)
	}
	pts := h[0].Points
	if *pts[0].PriceCents != 10900 || *pts[0].PriceWithSurchargesCents != 12000 || *pts[1].PriceWithSurchargesCents != 13000 {
		t.Fatalf("unexpected points: %+v", pts)
	}
}

func TestDiscover(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	p := product("Available", 10900)
	p.Category = "cat-a"

	// Silent: tracked and baselined, but nothing to announce.
	ev, err := s.Discover(ctx, "us", p, false, now)
	if err != nil || ev != nil {
		t.Fatalf("silent discovery: ev=%v err=%v", ev, err)
	}
	items, _ := s.Items(ctx)
	if len(items) != 1 || items[0].Source != SourceDiscovered || items[0].ProductID != "p1" || items[0].Category != "cat-a" {
		t.Fatalf("discovered item not tracked: %+v", items)
	}
	if pending, _ := s.PendingEvents(ctx); len(pending) != 0 {
		t.Fatalf("silent discovery queued %v", pending)
	}
	known, _ := s.KnownProducts(ctx, "us")
	if !known["p1"] || known["p2"] {
		t.Fatalf("known products wrong: %v", known)
	}

	// Announced: the product and its event arrive together.
	q := &unistore.Product{ID: "p2", Slug: "gadget", Name: "Gadget", Title: "Gadget", Category: "cat-a", Variants: []unistore.Variant{
		{ID: "v2", SKU: "G-1", Status: "SoldOut", Price: &unistore.Money{Amount: 500, Currency: "USD"}},
		{ID: "v3", SKU: "G-2", Status: "Available", Price: &unistore.Money{Amount: 900, Currency: "USD"}}}}
	ev, err = s.Discover(ctx, "us", q, true, now)
	if err != nil || ev == nil || ev.Kind != KindNew || ev.ProductSlug != "gadget" || ev.VariantCount != 2 || ev.NewStatus != "SoldOut" {
		t.Fatalf("announced discovery: ev=%+v err=%v", ev, err)
	}
	if pending, _ := s.PendingEvents(ctx); len(pending) != 1 || pending[0].ID != ev.ID {
		t.Fatalf("want the new-product event pending, got %v", pending)
	}

	// Seeing it again is an ordinary observation, not another discovery.
	if events, err := s.Apply(ctx, "us", q, now); err != nil || len(events) != 0 {
		t.Fatalf("re-observation: events=%v err=%v", events, err)
	}
}

func TestSeenCategories(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	if seen, _ := s.SeenCategories(ctx, "us"); len(seen) != 0 {
		t.Fatalf("nothing should be seen yet: %v", seen)
	}
	for range 2 { // idempotent
		if err := s.RecordCategories(ctx, "us", []string{"a", "b"}, false, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	seen, _ := s.SeenCategories(ctx, "us")
	other, _ := s.SeenCategories(ctx, "ca")
	if len(seen) != 2 || !seen["a"] || len(other) != 0 {
		t.Fatalf("seen=%v other=%v", seen, other)
	}
}

func TestCollectionsHaveTheirOwnBaseline(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	if err := s.SetCategoryBaseline(ctx, "us", time.Now()); err != nil {
		t.Fatal(err)
	}
	if ok, _ := s.CollectionBaselined(ctx, "us"); ok {
		t.Fatal("a category baseline is not a collection baseline")
	}
	for range 2 { // idempotent
		if err := s.SetCollectionBaseline(ctx, "us", time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	us, _ := s.CollectionBaselined(ctx, "us")
	tw, _ := s.CollectionBaselined(ctx, "tw")
	if !us || tw {
		t.Fatalf("baselined: us=%v tw=%v", us, tw)
	}
}

func TestSeenCollections(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	if err := s.RecordCategories(ctx, "us", []string{"wifi-a", "collection:apparel"}, false, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := s.RecordCategories(ctx, "tw", []string{"collection:apparel", "collection:drinkware"}, false, time.Now()); err != nil {
		t.Fatal(err)
	}
	got, err := s.SeenCollections(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got, []string{"collection:apparel", "collection:drinkware"}) {
		t.Fatalf("got %v", got)
	}
}

func TestProductTags(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	tagsOf := func() []string {
		t.Helper()
		vs, err := s.Variants(ctx, "us")
		if err != nil || len(vs) != 1 {
			t.Fatalf("variants=%v err=%v", vs, err)
		}
		return vs[0].ProductTags
	}

	p := product("Available", 10900)
	if _, err := s.Apply(ctx, "us", p, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := tagsOf(); got == nil || len(got) != 0 {
		t.Fatalf("a product with unknown tags should report an empty list, got %#v", got)
	}

	p.Tags = []string{"black-friday", "feature:color-black"}
	_, _ = s.Apply(ctx, "us", p, time.Now())
	if got := tagsOf(); len(got) != 2 || got[0] != "black-friday" {
		t.Fatalf("tags not stored: %v", got)
	}

	// An observation that says nothing about tags keeps what we have...
	p.Tags = nil
	_, _ = s.Apply(ctx, "us", p, time.Now())
	if got := tagsOf(); len(got) != 2 {
		t.Fatalf("unknown tags must not erase known ones: %v", got)
	}
	// ...but an explicit empty list (the sale ended) clears them.
	p.Tags = []string{}
	_, _ = s.Apply(ctx, "us", p, time.Now())
	if got := tagsOf(); len(got) != 0 {
		t.Fatalf("tags the store dropped should go away: %v", got)
	}
}

func TestProductCollection(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	collectionOf := func() string {
		t.Helper()
		vs, err := s.Variants(ctx, "us")
		if err != nil || len(vs) != 1 {
			t.Fatalf("variants=%v err=%v", vs, err)
		}
		return vs[0].ProductCollection
	}

	p := product("Available", 10900)
	_, _ = s.Apply(ctx, "us", p, time.Now())
	if got := collectionOf(); got != "" {
		t.Fatalf("expected no collection, got %q", got)
	}
	p.Collection = "power-distribution"
	_, _ = s.Apply(ctx, "us", p, time.Now())
	if got := collectionOf(); got != "power-distribution" {
		t.Fatalf("collection not stored: %q", got)
	}
	// An observation that doesn't say keeps what we know.
	p.Collection = ""
	_, _ = s.Apply(ctx, "us", p, time.Now())
	if got := collectionOf(); got != "power-distribution" {
		t.Fatalf("unknown collection must not erase a known one: %q", got)
	}
}

func TestSurcharges(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()

	p := product("Available", 129900)
	p.SurchargeTypes = []string{"Memory", "Tariff"}
	p.Variants[0].PriceWithSurcharges = &unistore.Money{Amount: 143100, Currency: "USD"}
	if _, err := s.Apply(ctx, "us", p, now); err != nil {
		t.Fatal(err)
	}
	vs, _ := s.Variants(ctx, "")
	if len(vs) != 1 || vs[0].PriceWithSurchargesCents == nil || *vs[0].PriceWithSurchargesCents != 143100 ||
		len(vs[0].SurchargeTypes) != 2 || vs[0].SurchargeTypes[1] != "Tariff" {
		t.Fatalf("surcharges not stored: %+v", vs)
	}

	// A surcharge change alone is a price event, carrying the totals and types around it.
	p.SurchargeTypes = []string{"Memory"}
	p.Variants[0].PriceWithSurcharges = &unistore.Money{Amount: 150000, Currency: "USD"}
	events, err := s.Apply(ctx, "us", p, now)
	if err != nil || len(events) != 1 || events[0].Kind != KindPrice {
		t.Fatalf("want one price event, got %v err=%v", events, err)
	}
	e := events[0]
	if *e.OldTotalCents != 143100 || *e.NewTotalCents != 150000 || *e.OldPriceCents != 129900 || *e.NewPriceCents != 129900 ||
		len(e.OldSurchargeTypes) != 2 || len(e.NewSurchargeTypes) != 1 {
		t.Errorf("event details wrong: %+v", e)
	}
	vs, _ = s.Variants(ctx, "")
	if *vs[0].PriceWithSurchargesCents != 150000 {
		t.Errorf("latest surcharge price not updated: %v", *vs[0].PriceWithSurchargesCents)
	}

	// Unchanged: nothing to report.
	if events, _ = s.Apply(ctx, "us", p, now); len(events) != 0 {
		t.Fatalf("no change, want no events, got %v", events)
	}

	// An observation that doesn't say keeps the stored types; one that says "none" clears them.
	p.SurchargeTypes = nil
	_, _ = s.Apply(ctx, "us", p, now)
	if vs, _ = s.Variants(ctx, ""); len(vs[0].SurchargeTypes) != 1 {
		t.Errorf("types = %v, want kept", vs[0].SurchargeTypes)
	}
	p.SurchargeTypes = []string{}
	_, _ = s.Apply(ctx, "us", p, now)
	if vs, _ = s.Variants(ctx, ""); len(vs[0].SurchargeTypes) != 0 {
		t.Errorf("types = %v, want cleared", vs[0].SurchargeTypes)
	}
}

func TestSurchargeUnknownIsNotAChange(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()

	// Baseline recorded before surcharges were tracked: nothing known about them.
	if _, err := s.Apply(ctx, "us", product("Available", 129900), now); err != nil {
		t.Fatal(err)
	}
	p := product("Available", 129900)
	p.SurchargeTypes = []string{"Memory"}
	p.Variants[0].PriceWithSurcharges = &unistore.Money{Amount: 143100, Currency: "USD"}
	if events, err := s.Apply(ctx, "us", p, now); err != nil || len(events) != 0 {
		t.Fatalf("first sight of surcharges must not be an event: %v err=%v", events, err)
	}

	// A new surcharge type with a higher total is one.
	p.SurchargeTypes = []string{"Memory", "Tariff"}
	p.Variants[0].PriceWithSurcharges = &unistore.Money{Amount: 148100, Currency: "USD"}
	events, _ := s.Apply(ctx, "us", p, now)
	if len(events) != 1 || len(events[0].NewSurchargeTypes) != 2 {
		t.Fatalf("want a price event with the added type, got %+v", events)
	}
}

func TestUndetailedItemsAndGroups(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()

	// Found on a category page: no breadcrumbs, so no group, and its details are outstanding.
	p := product("Available", 10900)
	p.ShortTitle = "Widget"
	if _, err := s.Discover(ctx, "us", p, false, now); err != nil {
		t.Fatal(err)
	}
	cutoff := now.Add(-time.Hour)
	todo, err := s.DetailsDue(ctx, cutoff)
	if err != nil || len(todo) != 1 || todo[0].Slug != p.Slug {
		t.Fatalf("want the discovered product awaiting details, got %+v (err %v)", todo, err)
	}

	// The product endpoint supplies the group; the product is then done.
	d := *p
	d.Group, d.Detailed = "Widgets", true
	if _, err := s.Apply(ctx, "us", &d, now); err != nil {
		t.Fatal(err)
	}
	if todo, _ := s.DetailsDue(ctx, cutoff); len(todo) != 0 {
		t.Fatalf("a detailed product should not be listed: %+v", todo)
	}
	vs, _ := s.Variants(ctx, "us")
	if len(vs) != 1 || vs[0].ProductGroup != "Widgets" || vs[0].ProductShortTitle != "Widget" {
		t.Fatalf("group and short title not stored: %+v", vs)
	}

	// A later category-page observation, which knows neither, doesn't erase them.
	if _, err := s.Apply(ctx, "us", p, now); err != nil {
		t.Fatal(err)
	}
	vs, _ = s.Variants(ctx, "us")
	if vs[0].ProductGroup != "Widgets" {
		t.Fatalf("group lost: %+v", vs[0])
	}
	if todo, _ := s.DetailsDue(ctx, cutoff); len(todo) != 0 {
		t.Fatalf("detailed_at must survive a category observation: %+v", todo)
	}
}

func TestTechSpecsDueOldestFirst(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	for _, id := range []string{"a", "b", "c"} {
		p := product("Available", 10900)
		p.ID, p.Slug, p.Category = id, id, "wifi-flagship"
		if _, err := s.Discover(ctx, "us", p, false, now); err != nil {
			t.Fatal(err)
		}
	}
	slugs := func(olderThan time.Time) (out []string) {
		due, err := s.TechSpecsDue(ctx, olderThan)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range due {
			out = append(out, c.Slug)
		}
		return out
	}
	cutoff := now.Add(-time.Hour)
	if got := slugs(cutoff); len(got) != 3 {
		t.Fatalf("unchecked products are all due, got %v", got)
	}

	// b was checked long ago, c recently, a never: a, then b; c isn't due.
	if err := s.SetTechSpecsURL(ctx, "us", "b", "https://t/b", now.Add(-48*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := s.SetTechSpecsURL(ctx, "us", "c", "", now); err != nil {
		t.Fatal(err)
	}
	if got := slugs(cutoff); len(got) != 2 || got[0] != "a" || got[1] != "b" {
		t.Fatalf("want never-checked a, then stale b, got %v", got)
	}

	vs, err := s.Variants(ctx, "us")
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range vs {
		want := map[string]string{"a": "", "b": "https://t/b", "c": ""}[v.ProductSlug]
		if v.ProductTechSpecsURL != want {
			t.Errorf("%s: techspecs url %q, want %q", v.ProductSlug, v.ProductTechSpecsURL, want)
		}
	}

	// Products with no known category can't be checked, so aren't offered.
	p := product("Available", 10900)
	p.ID, p.Slug, p.Category = "d", "d", ""
	if _, err := s.Discover(ctx, "us", p, false, now); err != nil {
		t.Fatal(err)
	}
	if got := slugs(cutoff); len(got) != 2 {
		t.Fatalf("a product without a category isn't due, got %v", got)
	}
}

func TestVariantsGetPermanentNumbers(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	p := product("Available", 10900)
	p.Variants = append(p.Variants, unistore.Variant{ID: "v2", SKU: "W-2", Title: "EU", Status: "Available", Price: &unistore.Money{Amount: 12900, Currency: "USD"}})
	_, _ = s.Apply(ctx, "us", p, now)
	_, _ = s.Apply(ctx, "us", p, now.Add(time.Hour)) // seeing it again must not renumber
	other := product("Available", 10900)
	other.ID, other.Slug = "p2", "gadget"
	other.Variants[0].ID, other.Variants[0].SKU = "v3", "G-1"
	_, _ = s.Apply(ctx, "us", other, now.Add(2*time.Hour))

	vs, err := s.Variants(ctx, "us")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]int{}
	for _, v := range vs {
		got[v.SKU] = v.Num
	}
	if len(got) != 3 || got["W-1"] != 1 || got["W-2"] != 2 || got["G-1"] != 3 {
		t.Fatalf("numbers = %v, want W-1:1 W-2:2 G-1:3", got)
	}
}

func TestUpgradeNumbersExistingVariantsOldestFirst(t *testing.T) {
	s := openBeforeMigration(t, "CREATE TABLE variant_numbers",
		`INSERT INTO products (region, id, slug, name, title) VALUES ('us', 'p1', 'widget', 'W', 'Widget')`,
		`INSERT INTO variants (region, id, product_id, sku, title, status, first_seen, last_checked, last_changed) VALUES
			('us', 'late', 'p1', 'W-2', 'B', 'Available', '2026-02-01T00:00:00Z', '', ''),
			('us', 'early', 'p1', 'W-1', 'A', 'Available', '2026-01-01T00:00:00Z', '', '')`)
	vs, err := s.Variants(context.Background(), "us")
	if err != nil || len(vs) != 2 {
		t.Fatalf("variants = %+v, err = %v", vs, err)
	}
	got := map[string]int{}
	for _, v := range vs {
		got[v.SKU] = v.Num
	}
	if got["W-1"] != 1 || got["W-2"] != 2 {
		t.Fatalf("numbers = %v, want the earlier variant first", got)
	}
}

func TestVariantTheStoreTakesOffIsDelisted(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	p := product("Available", 27900)
	p.Variants[0].Title = "Default"
	if _, err := s.Apply(ctx, "us", p, now); err != nil {
		t.Fatal(err)
	}
	// The store renames it: a new variant id, the same SKU, and the old one is gone.
	renamed := product("Available", 27900)
	renamed.Variants[0].ID, renamed.Variants[0].Title = "v9", "US Version"
	if _, err := s.Apply(ctx, "us", renamed, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	state := func() map[string]bool {
		vs, err := s.Variants(ctx, "us")
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]bool{}
		for _, v := range vs {
			out[v.VariantID] = v.Delisted
		}
		return out
	}
	if got := state(); len(got) != 2 || !got["v1"] || got["v9"] {
		t.Fatalf("delisted = %v, want v1 only", got)
	}
	st, err := s.Stats(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if n := st.VariantsByStatus["Available"]; n != 1 {
		t.Fatalf("stats count %d available variants, want 1", n)
	}
	// If the store lists it again it is back.
	if _, err := s.Apply(ctx, "us", p, now.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := state(); got["v1"] || !got["v9"] {
		t.Fatalf("delisted = %v, want v9 only", got)
	}
}

func TestLinkedProductsAreTrackedWithoutBeingWatched(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	ssd := unistore.Product{ID: "s1", Slug: "ssd-1tb", Name: "SSD-1TB", Title: "SSD-1TB", Variants: []unistore.Variant{{ID: "sv1", SKU: "SSD-1TB", Title: "SSD-1TB", Status: "SoldOut", Price: &unistore.Money{Amount: 39000, Currency: "USD"}}}}
	gw := product("Available", 27900)
	gw.Linked = []unistore.Product{ssd}
	if _, err := s.Discover(ctx, "us", gw, true, now); err != nil {
		t.Fatal(err)
	}
	vs, err := s.Variants(ctx, "us")
	if err != nil || len(vs) != 2 {
		t.Fatalf("variants = %+v, err = %v; want the gateway's and the SSD's", vs, err)
	}
	if links, _, _ := s.Linked(ctx); len(links[[2]string{"us", "p1"}]) != 1 || links[[2]string{"us", "p1"}][0].Slug != "ssd-1tb" {
		t.Fatalf("links = %v", links)
	}
	// It isn't a watched item, and a category that later lists it by itself still finds it new.
	items, _ := s.Items(ctx)
	if len(items) != 1 {
		t.Fatalf("items = %+v, want only the gateway", items)
	}
	if known, _ := s.KnownProducts(ctx, "us"); !known["p1"] || known["s1"] {
		t.Fatalf("known = %v, want the gateway only", known)
	}
	// Its stock is followed: it coming back is an event.
	ssd.Variants[0].Status = "Available"
	gw.Linked = []unistore.Product{ssd}
	events, err := s.Apply(ctx, "us", gw, now.Add(time.Hour))
	if err != nil || len(events) != 1 || events[0].VariantID != "sv1" || events[0].NewStatus != "Available" {
		t.Fatalf("events = %+v, err = %v; want the SSD in stock", events, err)
	}
}

func TestLinkedChoicesKeepTheLabelsTheProductPageGave(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Now()
	ssd := unistore.Product{ID: "s1", Slug: "ssd-1tb", Name: "SSD-1TB", Title: "SSD-1TB", Variants: []unistore.Variant{{ID: "sv1", SKU: "SSD-1TB", Title: "SSD-1TB", Status: "Available", Price: &unistore.Money{Amount: 39000, Currency: "USD"}}}}
	gw := product("Available", 27900)
	gw.Linked = []unistore.Product{ssd}
	gw.Detailed, gw.LinkLabels, gw.LinkBaseLabel = true, map[string]string{"s1": "1 TB"}, "No Storage"
	if _, err := s.Discover(ctx, "us", gw, false, now); err != nil {
		t.Fatal(err)
	}
	// A category page, which doesn't word the choices, must not wipe them.
	cat := product("Available", 27900)
	cat.Linked = []unistore.Product{ssd}
	if _, err := s.Apply(ctx, "us", cat, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	links, none, err := s.Linked(ctx)
	key := [2]string{"us", "p1"}
	if err != nil || len(links[key]) != 1 || links[key][0].Label != "1 TB" || none[key] != "No Storage" {
		t.Fatalf("links = %+v, none = %v, err = %v", links, none, err)
	}
}

// relistHistory lists v1, has the store take it off, then lists it again with the given state, and
// returns v1's history over the whole period.
func relistHistory(t *testing.T, t0 time.Time, status string, price int64) VariantHistory {
	t.Helper()
	ctx := context.Background()
	s := openTest(t)
	apply := func(p *unistore.Product, at time.Time) {
		t.Helper()
		if _, err := s.Apply(ctx, "us", p, at); err != nil {
			t.Fatal(err)
		}
	}
	apply(product("Available", 10900), t0)
	apply(product("Available", 10900), t0.Add(24*time.Hour))
	other := product("Available", 10900)
	other.Variants[0].ID = "v9"
	apply(other, t0.Add(48*time.Hour)) // v1 is gone from here until it returns
	apply(product(status, price), t0.Add(5*24*time.Hour))

	all, err := s.History(ctx, t0.Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range all {
		if h.VariantID == "v1" {
			return h
		}
	}
	t.Fatalf("no history for v1 in %+v", all)
	return VariantHistory{}
}

func TestHistoryBreaksWhereAVariantWasNotListed(t *testing.T) {
	t0 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	h := relistHistory(t, t0, "Available", 10900)
	pts := h.Points
	// It was last seen a day in, and its state is restored when it is listed again.
	if len(pts) != 3 || pts[0].Status != "Available" ||
		!pts[1].Time.Equal(t0.Add(24*time.Hour)) || pts[1].Status != "" || pts[1].PriceCents != nil || pts[1].PriceWithSurchargesCents != nil ||
		!pts[2].Time.Equal(t0.Add(5*24*time.Hour)) || pts[2].Status != "Available" || *pts[2].PriceCents != 10900 {
		t.Fatalf("unexpected points: %+v", pts)
	}
	if !h.Until.Equal(t0.Add(5 * 24 * time.Hour)) {
		t.Fatalf("until = %v", h.Until)
	}
}

func TestHistoryShowsAChangeMadeWhileNotListedWhenItReturns(t *testing.T) {
	t0 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	h := relistHistory(t, t0, "SoldOut", 9900)
	pts := h.Points
	back := pts[len(pts)-1]
	if len(pts) < 3 || pts[1].Status != "" || back.Status != "SoldOut" || *back.PriceCents != 9900 || !back.Time.Equal(t0.Add(5*24*time.Hour)) {
		t.Fatalf("unexpected points: %+v", pts)
	}
	for _, p := range pts[2:] {
		if p.Time.Before(t0.Add(5 * 24 * time.Hour)) {
			t.Fatalf("a point inside the gap: %+v", pts)
		}
	}
}

func TestHistoryWindowStartingInAGapOpensBlank(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	other := product("Available", 10900)
	other.Variants[0].ID = "v9"
	for _, step := range []struct {
		p  *unistore.Product
		at time.Time
	}{
		{product("Available", 10900), t0},
		{other, t0.Add(24 * time.Hour)},
		{product("Available", 10900), t0.Add(5 * 24 * time.Hour)},
	} {
		if _, err := s.Apply(ctx, "us", step.p, step.at); err != nil {
			t.Fatal(err)
		}
	}
	all, err := s.History(ctx, t0.Add(3*24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range all {
		if h.VariantID != "v1" {
			continue
		}
		if len(h.Points) != 2 || h.Points[0].Status != "" || h.Points[0].PriceCents != nil || h.Points[1].Status != "Available" {
			t.Fatalf("unexpected points: %+v", h.Points)
		}
		return
	}
	t.Fatal("no history for v1")
}

// A product the store lists in categories of two types keeps the higher-priority
// one, whichever page was read last.
func TestCategoryPriorityAcrossPolls(t *testing.T) {
	ctx := context.Background()
	now := time.Now()
	for _, order := range [][]string{
		{"physical-security-nvr", "door-access-nvrs"},
		{"door-access-nvrs", "physical-security-nvr"},
	} {
		s := openTest(t)
		for i, cat := range order {
			p := product("Available", 32900)
			p.Category = cat
			var err error
			if i == 0 {
				_, err = s.Discover(ctx, "us", p, false, now)
			} else {
				_, err = s.Apply(ctx, "us", p, now.Add(time.Duration(i)*time.Minute))
			}
			if err != nil {
				t.Fatal(err)
			}
		}
		items, err := s.Items(ctx)
		if err != nil || len(items) != 1 || items[0].Category != "physical-security-nvr" {
			t.Errorf("read in order %v: category = %+v, err=%v; want physical-security-nvr", order, items, err)
		}
	}
}

// "Is this product watched?" runs once per product (Status, TechSpecsDue,
// KnownProducts, HotCategories), so it must seek items by product rather than
// scan every item in the region.
func TestWatchedSubqueryUsesIndex(t *testing.T) {
	s := openTest(t)
	rows, err := s.db.Query(`EXPLAIN QUERY PLAN
		SELECT EXISTS (SELECT 1 FROM items i WHERE i.region = p.region AND i.product_id = p.id) FROM products p`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(plan, "\n")
	if want := "USING COVERING INDEX items_product (region=? AND product_id=?)"; !strings.Contains(joined, want) {
		t.Errorf("query plan lacks %q:\n%s", want, joined)
	}
}

// The subqueries in eventSelect run once per event, so each must seek an index
// rather than scan the region; a scan made /v1/products take seconds.
func TestEventSelectSubqueriesUseIndexes(t *testing.T) {
	s := openTest(t)
	rows, err := s.db.Query(`EXPLAIN QUERY PLAN ` + eventSelect + ` WHERE e.id > 0 ORDER BY e.id`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(plan, "\n")
	for _, want := range []string{
		"SEARCH c USING INDEX variants_product (region=? AND product_id=?)",
		"SEARCH x USING INDEX events_variant (region=? AND variant_id=? AND kind=? AND id<?)",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("query plan lacks %q:\n%s", want, joined)
		}
	}
}

func TestEnglishPathsRereadTranslatedSpecs(t *testing.T) {
	var ins []string
	for _, r := range []string{"us", "jp", "br", "tw", "sg"} {
		ins = append(ins, fmt.Sprintf(`INSERT INTO products (region, id, slug, name, title, specs_fetched_at) VALUES ('%s', 'p', 's', 'n', 't', '2026-12-01T00:00:00Z')`, r))
	}
	s := openBeforeMigration(t, "specs_fetched_at = NULL WHERE region IN", ins...)
	rows, err := s.db.Query(`SELECT region FROM products WHERE specs_fetched_at IS NULL ORDER BY region`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var got []string
	for rows.Next() {
		var r string
		if err := rows.Scan(&r); err != nil {
			t.Fatal(err)
		}
		got = append(got, r)
	}
	if want := []string{"br", "jp", "tw"}; !slices.Equal(got, want) {
		t.Errorf("due a re-read: %v, want %v", got, want)
	}
}
