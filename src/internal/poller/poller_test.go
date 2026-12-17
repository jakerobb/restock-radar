package poller

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/techspecs"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

type fakeFetcher struct {
	status string
	err    error
	price  int64  // cents; 0 means the default
	cat    string // category reported for the widget; empty means unknown
	// specs and specsSkipped are the specification the product endpoint reports
	// for the widget; nil means it reports none.
	specs        []unistore.Spec
	specsSkipped int

	// category is what the category page returns; categoryErr makes it fail.
	category    *unistore.Category
	categoryErr error
	// details are what the product endpoint returns for slugs other than the widget.
	details map[string]unistore.Product
	// Request counts.
	productCalls, categoryCalls int
	productSlugs                []string
	productErrFor               map[string]error
}

func (f *fakeFetcher) FetchProduct(_ context.Context, _ config.Region, slug string) (*unistore.Product, error) {
	f.productCalls++
	f.productSlugs = append(f.productSlugs, slug)
	if f.err != nil {
		return nil, f.err
	}
	if err := f.productErrFor[slug]; err != nil {
		return nil, err
	}
	if d, ok := f.details[slug]; ok {
		d.Detailed = true
		return &d, nil
	}
	return &unistore.Product{ID: "p1", Slug: "widget", Name: "W", Title: "Widget", Category: f.cat, Detailed: true, Specs: f.specs, SpecsSkipped: f.specsSkipped, Variants: []unistore.Variant{{
		ID: "v1", SKU: "W-1", Title: "US", Status: f.status,
		Price: &unistore.Money{Amount: cmp.Or(f.price, 10900), Currency: "USD"},
	}}}, nil
}

func (f *fakeFetcher) FetchCategory(context.Context, config.Region, string) (*unistore.Category, error) {
	f.categoryCalls++
	if f.categoryErr != nil {
		return nil, f.categoryErr
	}
	return f.category, nil
}

// listing builds a product as it appears on a category page.
func listing(id, slug, cat, status string) unistore.Product {
	return unistore.Product{ID: id, Slug: slug, Name: slug, Title: strings.ToUpper(slug[:1]) + slug[1:], Category: cat,
		Variants: []unistore.Variant{{ID: "v-" + id, SKU: "S-" + id, Title: "US", Status: status,
			Price: &unistore.Money{Amount: 5000, Currency: "USD"}}}}
}

type fakeNotifier struct {
	sent []notify.Message
	fail bool
	// reject, when set, permanently rejects messages whose title contains it.
	reject string
}

func (n *fakeNotifier) Send(_ context.Context, m notify.Message) error {
	if n.reject != "" && strings.Contains(m.Title, n.reject) {
		return &notify.PermanentError{Err: errors.New("ntfy returned HTTP 400")}
	}
	if n.fail {
		return errors.New("ntfy down")
	}
	n.sent = append(n.sent, m)
	return nil
}

func setup(t *testing.T) (*Poller, *fakeFetcher, *fakeNotifier) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	cfg := &config.Config{
		FailureAlertAfter: 2,
		Regions:           []config.Region{{ID: "us", BaseURL: "https://store.example", Path: "us/en"}},
	}
	if _, _, err := st.SyncConfigItems(context.Background(), []store.ItemKey{{Region: "us", Slug: "widget"}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	f, n := &fakeFetcher{status: "SoldOut"}, &fakeNotifier{}
	return New(cfg, f, st, n), f, n
}

func TestNotifiesOnRestockNotOnBaseline(t *testing.T) {
	p, f, n := setup(t)
	ctx := context.Background()

	p.cycle(ctx)
	if len(n.sent) != 0 {
		t.Fatalf("baseline must not notify, got %v", n.sent)
	}
	f.status = "Available"
	p.cycle(ctx)
	if len(n.sent) != 1 || n.sent[0].Click != "https://store.example/us/en/products/widget" {
		t.Fatalf("want one in-stock notification, got %+v", n.sent)
	}
	p.cycle(ctx)
	if len(n.sent) != 1 {
		t.Fatalf("no duplicate notification expected, got %d", len(n.sent))
	}
}

func TestRetriesFailedDelivery(t *testing.T) {
	p, f, n := setup(t)
	ctx := context.Background()
	p.cycle(ctx)
	f.status = "Available"
	n.fail = true
	p.cycle(ctx)
	if len(n.sent) != 0 {
		t.Fatal("send should have failed")
	}
	n.fail = false
	p.cycle(ctx)
	if len(n.sent) != 1 {
		t.Fatalf("undelivered event should be retried, got %d sent", len(n.sent))
	}
}

func TestFailureAlertOnceThenRecovery(t *testing.T) {
	p, f, n := setup(t)
	ctx := context.Background()
	f.err = unistore.ErrSchema
	p.cycle(ctx)
	if len(n.sent) != 0 {
		t.Fatal("one failure shouldn't alert")
	}
	p.cycle(ctx)
	p.cycle(ctx)
	if len(n.sent) != 1 {
		t.Fatalf("want exactly one failure alert, got %d", len(n.sent))
	}
	f.err = nil
	p.cycle(ctx)
	if len(n.sent) != 2 {
		t.Fatalf("want a recovery notice, got %d", len(n.sent))
	}
}

func TestBlockedAbandonsCycle(t *testing.T) {
	p, f, _ := setup(t)
	f.err = &unistore.HTTPError{Status: 429}
	if !p.cycle(context.Background()) {
		t.Fatal("429 should report blocked")
	}
}

func TestNextWait(t *testing.T) {
	for _, tc := range []struct {
		backoff            int
		jitter, retryAfter time.Duration
		want               time.Duration
	}{
		{1, 0, 0, 5 * time.Minute},
		{2, time.Minute, 0, 11 * time.Minute},
		{2, 0, time.Minute, 10 * time.Minute}, // the backoff is already longer
		{2, 0, time.Hour, time.Hour},          // the store asked for longer
		{8, -time.Minute, 39 * time.Minute, 39 * time.Minute},
	} {
		if got := nextWait(5*time.Minute, tc.backoff, tc.jitter, tc.retryAfter); got != tc.want {
			t.Errorf("nextWait(5m, %d, %v, %v) = %v, want %v", tc.backoff, tc.jitter, tc.retryAfter, got, tc.want)
		}
	}
}

// The longest Retry-After seen in a cycle is kept for the wait after it, and
// a cycle that isn't blocked forgets it.
func TestCycleRecordsRetryAfter(t *testing.T) {
	p, f, _ := setup(t)
	ctx := context.Background()
	f.err = &unistore.HTTPError{Status: 503, RetryAfter: 20 * time.Minute}
	if !p.cycle(ctx) || p.retryAfter != 20*time.Minute {
		t.Fatalf("blocked cycle: retryAfter = %v", p.retryAfter)
	}
	f.err = &unistore.HTTPError{Status: 429} // blocked, but says nothing
	if !p.cycle(ctx) || p.retryAfter != 0 {
		t.Fatalf("a block without Retry-After: retryAfter = %v, want 0", p.retryAfter)
	}
	f.err = &unistore.HTTPError{Status: 429, RetryAfter: time.Minute}
	p.cycle(ctx)
	f.err = nil
	if p.cycle(ctx) || p.retryAfter != 0 {
		t.Fatalf("after an unblocked cycle: retryAfter = %v, want 0", p.retryAfter)
	}
}

func TestJitterBounds(t *testing.T) {
	for range 1000 {
		if j := jitter(time.Minute); j < -time.Minute || j >= time.Minute {
			t.Fatalf("jitter out of range: %v", j)
		}
	}
	if jitter(0) != 0 {
		t.Fatal("zero jitter must be zero")
	}
}

func TestAdd(t *testing.T) {
	ctx := context.Background()
	p, f, n := setup(t)
	f.status = "SoldOut"
	var changes []string
	p.SetOnChange(func(r string) { changes = append(changes, r) })

	if _, err := p.Add(ctx, "bad slug", ""); err == nil {
		t.Fatal("invalid input should fail")
	} else if ue := new(UserError); !errors.As(err, &ue) {
		t.Fatalf("want a UserError, got %T", err)
	}

	f.err = unistore.ErrNotFound
	if _, err := p.Add(ctx, "nope", ""); err == nil || !errors.As(err, new(*UserError)) {
		t.Fatalf("missing product should be a UserError, got %v", err)
	}

	f.err = nil
	if _, err := p.Add(ctx, "https://other.example/us/en/products/widget", ""); err == nil {
		t.Fatal("a URL from an unknown store should fail")
	}
	res, err := p.Add(ctx, "Widget", "")
	if err != nil || res.AlreadyTracked || res.Slug != "widget" || res.Variants != 1 {
		t.Fatalf("unexpected result %+v err=%v", res, err)
	}
	items, _ := p.store.Items(ctx)
	var found bool
	for _, it := range items {
		found = found || (it.Slug == "widget" && it.ProductID == "p1")
	}
	if !found {
		t.Fatalf("item not recorded: %+v", items)
	}

	res, err = p.Add(ctx, "widget", "")
	if err != nil || !res.AlreadyTracked {
		t.Fatalf("second add should report already tracked: %+v err=%v", res, err)
	}
	// Only the add that stored something says the data changed.
	if !slices.Equal(changes, []string{"product added"}) {
		t.Errorf("changes %v", changes)
	}

	// The baseline is silent, and a later restock alerts normally.
	f.status = "Available"
	p.cycle(ctx)
	if len(n.sent) != 1 {
		t.Fatalf("want one restock notification, got %d", len(n.sent))
	}
}

func TestMetricsFollowThePoll(t *testing.T) {
	p, f, n := setup(t)
	ctx := context.Background()
	render := func() string {
		var buf strings.Builder
		p.Metrics().Render(&buf, metrics.Gauges{})
		return buf.String()
	}

	p.cycle(ctx)
	f.status = "Available"
	p.cycle(ctx)
	out := render()
	for _, want := range []string{`fetches_total{result="ok"} 2`, `events_total{kind="status"} 1`, `notifications_total{result="sent"} 1`, "items_failing 0"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}

	f.err = &unistore.HTTPError{Status: 429}
	p.cycle(ctx)
	f.err = unistore.ErrSchema
	p.cycle(ctx)
	n.fail = true
	out = render()
	for _, want := range []string{`fetches_total{result="blocked"} 1`, `fetches_total{result="schema"} 1`, "items_failing 1"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}

	f.err = nil
	f.status = "SoldOut"
	p.cycle(ctx) // restock reverses; delivery fails
	if out = render(); !strings.Contains(out, `notifications_total{result="failed"} 1`) || !strings.Contains(out, "items_failing 0") {
		t.Errorf("failure metrics wrong:\n%s", out)
	}
}

func TestPermanentRejectionDoesNotBlockTheQueue(t *testing.T) {
	p, f, n := setup(t)
	ctx := context.Background()
	p.cycle(ctx) // baseline

	// Two changes in one pass: a status change, then a price change. The
	// status notification is the one the server will refuse.
	f.status = "Available"
	f.price = 9900
	n.reject = "in stock"
	p.cycle(ctx)

	if len(n.sent) != 1 || !strings.Contains(n.sent[0].Title, "price decreased") {
		t.Fatalf("the price alert behind the rejected one must still go out: %+v", n.sent)
	}
	pending, _ := p.store.PendingEvents(ctx)
	if len(pending) != 0 {
		t.Fatalf("a rejected event must not stay pending: %+v", pending)
	}
	var buf strings.Builder
	p.Metrics().Render(&buf, metrics.Gauges{})
	if !strings.Contains(buf.String(), `notifications_total{result="dropped"} 1`) {
		t.Errorf("dropped metric missing:\n%s", buf.String())
	}

	// It is not retried on later cycles.
	n.reject = ""
	p.cycle(ctx)
	if len(n.sent) != 1 {
		t.Fatalf("a dropped event must stay dropped, got %d sent", len(n.sent))
	}
}

// A wrong or expired ntfy token is a configuration problem, not a bad
// message: the events wait, in order, until the token works again.
func TestNtfyAuthFailureKeepsEventsPending(t *testing.T) {
	p, f, _ := setup(t)
	ctx := context.Background()
	var mu sync.Mutex
	status, got := http.StatusUnauthorized, []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if status == http.StatusOK {
			got = append(got, r.Header.Get("Title"))
		}
		w.WriteHeader(status)
	}))
	defer srv.Close()
	p.notifier = notify.NewNtfy(srv.URL, "topic", "expired")
	p.cycle(ctx) // baseline

	f.status = "Available"
	f.price = 9900
	for _, code := range []int{http.StatusUnauthorized, http.StatusForbidden} {
		mu.Lock()
		status = code
		mu.Unlock()
		p.cycle(ctx)
		if pending, _ := p.store.PendingEvents(ctx); len(pending) != 2 {
			t.Fatalf("HTTP %d: %d events pending, want both kept", code, len(pending))
		}
	}
	var buf strings.Builder
	p.Metrics().Render(&buf, metrics.Gauges{})
	if strings.Contains(buf.String(), `notifications_total{result="dropped"} 1`) || strings.Contains(buf.String(), `notifications_total{result="dropped"} 2`) {
		t.Errorf("nothing should be dropped:\n%s", buf.String())
	}

	// The token is fixed: both go out, in order.
	mu.Lock()
	status = http.StatusOK
	mu.Unlock()
	p.cycle(ctx)
	if pending, _ := p.store.PendingEvents(ctx); len(pending) != 0 {
		t.Fatalf("%d events still pending", len(pending))
	}
	if len(got) != 2 || !strings.Contains(got[0], "in stock") || !strings.Contains(got[1], "price decreased") {
		t.Errorf("sent %q", got)
	}
}

func TestAddRefusesWhenTheWatchListIsFull(t *testing.T) {
	p, f, _ := setup(t)
	f.status = "SoldOut"
	p.cfg.MaxItems = 1 // setup already put one item on the list
	_, err := p.Add(context.Background(), "other", "")
	var ue *UserError
	if !errors.As(err, &ue) || !strings.Contains(ue.Msg, "full") {
		t.Fatalf("want a 'full' UserError, got %v", err)
	}
}

func TestCategoryPageReplacesPerItemRequests(t *testing.T) {
	p, f, n := setup(t)
	ctx := context.Background()
	f.status = "SoldOut"
	f.cat = "c1"
	f.details = map[string]unistore.Product{}
	page := func(products ...unistore.Product) {
		f.category = &unistore.Category{Subcategories: []string{"c1"}, Products: products}
		for _, pr := range products {
			f.details[pr.Slug] = pr
		}
	}

	// The first pass doesn't know the widget's category, so it asks for the widget itself.
	p.cycle(ctx)
	if f.productCalls != 1 || f.categoryCalls != 0 {
		t.Fatalf("first cycle: %d product / %d category requests", f.productCalls, f.categoryCalls)
	}

	// From then on one category request covers it. The page's other products are
	// adopted silently, because this is the first look at the category.
	page(listing("p1", "widget", "c1", "SoldOut"), listing("p2", "gadget", "c1", "Available"))
	p.cycle(ctx)
	if f.productCalls != 2 || f.categoryCalls != 1 { // the discovered gadget is fetched once for its details
		t.Fatalf("second cycle: %d product / %d category requests", f.productCalls, f.categoryCalls)
	}
	if len(n.sent) != 0 {
		t.Fatalf("the first look at a category must not announce its products: %+v", n.sent)
	}
	var gadget *store.Item
	items, _ := p.store.Items(ctx)
	for i := range items {
		if items[i].Slug == "gadget" {
			gadget = &items[i]
		}
	}
	if gadget == nil || gadget.Source != store.SourceDiscovered || gadget.ProductID != "p2" || gadget.Category != "c1" {
		t.Fatalf("gadget should be tracked as discovered: %+v", items)
	}

	// A product that appears later is announced, and tracked from then on.
	page(listing("p1", "widget", "c1", "Available"), listing("p2", "gadget", "c1", "Available"), listing("p3", "gizmo", "c1", "SoldOut"))
	p.cycle(ctx)
	if f.productCalls != 3 || f.categoryCalls != 2 { // ...and so is the new gizmo
		t.Fatalf("third cycle: %d product / %d category requests", f.productCalls, f.categoryCalls)
	}
	if len(n.sent) != 2 {
		t.Fatalf("want a restock and a new-product notification, got %+v", n.sent)
	}
	var announced notify.Message
	for _, m := range n.sent {
		if strings.HasPrefix(m.Title, "New product!") {
			announced = m
		}
	}
	if announced.Title != "New product! Gizmo" || announced.Click != "https://store.example/us/en/products/gizmo" || announced.Body != "Sold out, $50.00." {
		t.Fatalf("unexpected announcement: %+v", announced)
	}
	// The announcement fires once.
	p.cycle(ctx)
	if len(n.sent) != 2 {
		t.Fatalf("no repeat notifications expected, got %d", len(n.sent))
	}

	// When the page stops listing a discovered product we leave it alone, but a
	// product someone chose to watch is checked directly.
	page(listing("p2", "gadget", "c1", "Available"))
	p.cycle(ctx)
	if f.productCalls != 4 {
		t.Fatalf("only the widget should be fetched individually, got %d product requests", f.productCalls)
	}
}

func TestCategoryFailureFallsBackToWatchedItems(t *testing.T) {
	p, f, _ := setup(t)
	ctx := context.Background()
	f.status = "SoldOut"
	f.cat = "c1"
	p.cycle(ctx) // learns the category

	f.categoryErr = unistore.ErrSchema
	p.cycle(ctx)
	if f.categoryCalls != 1 || f.productCalls != 2 {
		t.Fatalf("a failed category page should fall back to the widget: %d category / %d product", f.categoryCalls, f.productCalls)
	}

	f.categoryErr = &unistore.HTTPError{Status: 429}
	if !p.cycle(ctx) {
		t.Fatal("a blocked category page should report blocked")
	}
	if f.productCalls != 2 {
		t.Fatalf("a blocked cycle must stop asking: %d product requests", f.productCalls)
	}
}

func TestMaxItemsIgnoresDiscoveredProducts(t *testing.T) {
	p, f, _ := setup(t)
	ctx := context.Background()
	f.status = "SoldOut"
	f.cat = "c1"
	p.cycle(ctx)
	f.category = &unistore.Category{Subcategories: []string{"c1"}, Products: []unistore.Product{
		listing("p1", "widget", "c1", "SoldOut"), listing("p2", "gadget", "c1", "SoldOut"), listing("p3", "gizmo", "c1", "SoldOut")}}
	p.cycle(ctx)

	p.cfg.MaxItems = 2 // one listed item (the widget), two discovered
	if _, err := p.Add(ctx, "other", ""); err != nil {
		t.Fatalf("discovered products must not fill the watch list: %v", err)
	}
}

func TestBackfillFetchesDetailsForUndetailedProductsInBatches(t *testing.T) {
	p, f, _ := setup(t)
	ctx := context.Background()
	f.status = "SoldOut"
	f.cat = "c1"
	f.details = map[string]unistore.Product{}
	var page []unistore.Product
	for _, slug := range []string{"a", "b", "c", "d", "e", "f", "g"} {
		pr := listing("id-"+slug, slug, "c1", "Available")
		pr.Group = "The Group"
		f.details[slug] = pr
		page = append(page, pr)
	}
	// Category pages carry no group.
	listed := []unistore.Product{listing("p1", "widget", "c1", "SoldOut")}
	for _, pr := range page {
		pr.Group = ""
		listed = append(listed, pr)
	}
	f.category = &unistore.Category{Subcategories: []string{"c1"}, Products: listed}

	p.cycle(ctx) // learns the widget's category
	p.cycle(ctx) // adopts the seven discovered products, then backfills five of them
	if got := f.productCalls - 1; got != detailBatch {
		t.Fatalf("want %d backfill fetches, got %d (%v)", detailBatch, got, f.productSlugs)
	}
	p.cycle(ctx) // the remaining two
	if got := f.productCalls - 1; got != 7 {
		t.Fatalf("want 7 backfill fetches in all, got %d (%v)", got, f.productSlugs)
	}
	p.cycle(ctx) // nothing left
	if got := f.productCalls - 1; got != 7 {
		t.Fatalf("details are fetched once per product, got %d fetches (%v)", got, f.productSlugs)
	}

	vs, err := p.store.Variants(ctx, "us")
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range vs {
		if v.ProductSlug != "widget" && v.ProductGroup != "The Group" {
			t.Fatalf("%s: group %q not recorded", v.ProductSlug, v.ProductGroup)
		}
	}
}

func TestBackfillSkipsProductsThatFail(t *testing.T) {
	p, f, _ := setup(t)
	ctx := context.Background()
	f.status = "SoldOut"
	f.cat = "c1"
	f.details = map[string]unistore.Product{}
	var page []unistore.Product
	for _, slug := range []string{"a", "b", "c", "d", "e", "f", "g"} {
		page = append(page, listing("id-"+slug, slug, "c1", "Available"))
	}
	// Only "g" has details; the rest answer "not found".
	f.details["g"] = page[6]
	f.category = &unistore.Category{Subcategories: []string{"c1"}, Products: page}
	f.productErrFor = map[string]error{}
	for _, slug := range []string{"a", "b", "c", "d", "e", "f"} {
		f.productErrFor[slug] = unistore.ErrNotFound
	}

	p.cycle(ctx)
	p.cycle(ctx) // tries a-e, which fail
	p.cycle(ctx) // skips them: f, then g
	if !slices.Contains(f.productSlugs, "g") {
		t.Fatalf("a failing product must not starve the others: %v", f.productSlugs)
	}
}

type fakeTechSpecs struct {
	missing map[string]bool  // URLs with no page
	errFor  map[string]error // URLs that can't be checked
	calls   []string
}

func (f *fakeTechSpecs) Exists(_ context.Context, u string) (bool, error) {
	f.calls = append(f.calls, u)
	if err := f.errFor[u]; err != nil {
		return false, err
	}
	return !f.missing[u], nil
}

func TestTechSpecsChecksAreBatchedAndRepeatedOldestFirst(t *testing.T) {
	p, _, _ := setup(t)
	ctx := context.Background()
	ts := &fakeTechSpecs{missing: map[string]bool{"https://techspecs.ui.com/unifi/wifi/c": true}}
	p.SetTechSpecs(ts)
	now := time.Now()
	for _, slug := range []string{"a", "b", "c", "d", "e", "f", "g"} {
		pr := listing("id-"+slug, slug, "wifi-flagship", "Available")
		if _, err := p.store.Discover(ctx, "us", &pr, false, now); err != nil {
			t.Fatal(err)
		}
	}
	pace := func() bool { return true }
	urls := func() map[string]string {
		vs, err := p.store.Variants(ctx, "us")
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, v := range vs {
			out[v.ProductSlug] = v.ProductTechSpecsURL
		}
		return out
	}

	p.checkTechSpecs(ctx, pace)
	if len(ts.calls) != techSpecsBatch {
		t.Fatalf("want %d checks, got %v", techSpecsBatch, ts.calls)
	}
	p.checkTechSpecs(ctx, pace) // the remaining two
	if len(ts.calls) != 7 {
		t.Fatalf("want 7 checks in all, got %v", ts.calls)
	}
	p.checkTechSpecs(ctx, pace) // everything is fresh now
	if len(ts.calls) != 7 {
		t.Fatalf("a fresh result must not be checked again, got %v", ts.calls)
	}
	got := urls()
	if got["a"] != "https://techspecs.ui.com/unifi/wifi/a" || got["c"] != "" {
		t.Fatalf("want a URL for a product with a page and none for c: %v", got)
	}

	// Once a result is a week old it is checked again, oldest first, a batch at a time.
	for i, slug := range []string{"g", "f", "e", "d", "c", "b", "a"} {
		id := "id-" + slug
		if err := p.store.SetTechSpecsURL(ctx, "us", id, "x", now.Add(-techSpecsRecheck-time.Duration(10-i)*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	ts.calls = nil
	ts.missing["https://techspecs.ui.com/unifi/wifi/g"] = true // g's page has since gone
	p.checkTechSpecs(ctx, pace)
	want := []string{"g", "f", "e", "d", "c"}
	if len(ts.calls) != len(want) {
		t.Fatalf("want %d rechecks, got %v", len(want), ts.calls)
	}
	for i, slug := range want {
		if ts.calls[i] != "https://techspecs.ui.com/unifi/wifi/"+slug {
			t.Fatalf("recheck %d: want %s, got %v", i, slug, ts.calls)
		}
	}
	if got := urls(); got["g"] != "" || got["c"] != "" || got["f"] == "" {
		t.Fatalf("g should have lost its URL and f kept it: %v", got)
	}
}

func TestTechSpecsFailureSkipsProductAndBlockStopsCycle(t *testing.T) {
	p, _, _ := setup(t)
	ctx := context.Background()
	ts := &fakeTechSpecs{errFor: map[string]error{"https://techspecs.ui.com/unifi/wifi/a": errors.New("boom")}}
	p.SetTechSpecs(ts)
	for _, slug := range []string{"a", "b", "c"} {
		pr := listing("id-"+slug, slug, "wifi-flagship", "Available")
		if _, err := p.store.Discover(ctx, "us", &pr, false, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	pace := func() bool { return true }
	p.checkTechSpecs(ctx, pace)
	if len(ts.calls) != 3 {
		t.Fatalf("one failure mustn't stop the others, got %v", ts.calls)
	}
	ts.calls = nil
	p.checkTechSpecs(ctx, pace)
	if len(ts.calls) != 0 {
		t.Fatalf("a failed product is skipped for a while and the rest are fresh, got %v", ts.calls)
	}

	// A block ends the cycle's checks.
	p2, _, _ := setup(t)
	ts2 := &fakeTechSpecs{errFor: map[string]error{"https://techspecs.ui.com/unifi/wifi/a": &techspecs.HTTPError{Status: 429}}}
	p2.SetTechSpecs(ts2)
	for _, slug := range []string{"a", "b"} {
		pr := listing("id-"+slug, slug, "wifi-flagship", "Available")
		if _, err := p2.store.Discover(ctx, "us", &pr, false, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	p2.checkTechSpecs(ctx, pace)
	if len(ts2.calls) != 1 {
		t.Fatalf("a block should stop further checks, got %v", ts2.calls)
	}
}

// spec is a one-entry specification; value distinguishes revisions of it.
func spec(value string) []unistore.Spec {
	return []unistore.Spec{{SectionID: "s", Section: "Hardware", SectionType: "Standard", FeatureID: "f-weight", Label: "Weight", Kind: unistore.SpecText, Value: value}}
}

func specValue(t *testing.T, p *Poller, productID string) string {
	t.Helper()
	got, err := p.store.ProductSpecs(context.Background(), "us", productID)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) == 0 {
		return ""
	}
	return got[0].Value
}

// discoveredSetup watches the widget in category c1, whose page also lists the
// given extra products, and runs the two cycles it takes to adopt them. Each
// extra's product endpoint answers with specs "<slug>-v1".
func discoveredSetup(t *testing.T, slugs ...string) (*Poller, *fakeFetcher) {
	t.Helper()
	p, f, _ := setup(t)
	f.status, f.cat = "SoldOut", "c1"
	f.details = map[string]unistore.Product{}
	listed := []unistore.Product{listing("p1", "widget", "c1", "SoldOut")}
	for _, slug := range slugs {
		pr := listing("id-"+slug, slug, "c1", "Available")
		listed = append(listed, pr)
		pr.Specs = spec(slug + "-v1")
		f.details[slug] = pr
	}
	f.category = &unistore.Category{Subcategories: []string{"c1"}, Products: listed}
	p.cycle(context.Background()) // learns the widget's category
	return p, f
}

// age makes a product's last fetch from the product endpoint old enough to be
// repeated, by recording it as having happened long ago.
func age(t *testing.T, p *Poller, f *fakeFetcher, slug string) {
	t.Helper()
	pr := f.details[slug]
	pr.Detailed = true
	if _, err := p.store.Apply(context.Background(), "us", &pr, time.Now().Add(-detailRecheck-time.Hour)); err != nil {
		t.Fatal(err)
	}
}

func TestSpecsAreStoredFromTheProductEndpoint(t *testing.T) {
	p, f, _ := setup(t)
	f.specs = spec("680 g")
	p.cycle(context.Background())
	if got := specValue(t, p, "p1"); got != "680 g" {
		t.Errorf("stored spec = %q", got)
	}
}

func TestSpecsAreFetchedForDiscoveredProducts(t *testing.T) {
	p, f := discoveredSetup(t, "a", "b")
	p.cycle(context.Background()) // adopts a and b, then fetches them from the product endpoint
	for _, slug := range []string{"a", "b"} {
		if got := specValue(t, p, "id-"+slug); got != slug+"-v1" {
			t.Errorf("%s: spec = %q", slug, got)
		}
	}
	calls := f.productCalls
	p.cycle(context.Background())
	if f.productCalls != calls {
		t.Errorf("products with specs were fetched again straight away: %v", f.productSlugs)
	}
}

func TestSpecsAreRefreshedOnceTheyAreOld(t *testing.T) {
	ctx := context.Background()
	p, f := discoveredSetup(t, "a")
	p.cycle(ctx)
	if got := specValue(t, p, "id-a"); got != "a-v1" {
		t.Fatalf("spec = %q", got)
	}

	// Just under the recheck interval: left alone.
	pr := f.details["a"]
	pr.Detailed = true
	if _, err := p.store.Apply(ctx, "us", &pr, time.Now().Add(-detailRecheck+time.Hour)); err != nil {
		t.Fatal(err)
	}
	calls := f.productCalls
	p.cycle(ctx)
	if f.productCalls != calls {
		t.Fatalf("fetched a product whose specs are not yet old: %v", f.productSlugs)
	}

	// Past it, and UniFi has revised the specification meanwhile.
	age(t, p, f, "a")
	revised := f.details["a"]
	revised.Specs = spec("a-v2")
	f.details["a"] = revised
	p.cycle(ctx)
	if f.productCalls != calls+1 {
		t.Fatalf("want one refetch of a, got %v", f.productSlugs[calls-1:])
	}
	if got := specValue(t, p, "id-a"); got != "a-v2" {
		t.Errorf("spec after refresh = %q", got)
	}
	p.cycle(ctx)
	if f.productCalls != calls+1 {
		t.Errorf("refreshed product fetched again: %v", f.productSlugs)
	}
}

func TestRefreshesShareTheBatchWithFirstFetches(t *testing.T) {
	ctx := context.Background()
	slugs := []string{"a", "b", "c", "d", "e", "f", "g"}
	p, f := discoveredSetup(t, slugs...)
	for range 3 { // five, then two; then nothing left
		p.cycle(ctx)
	}
	for _, slug := range slugs {
		age(t, p, f, slug)
	}
	calls := f.productCalls

	p.cycle(ctx)
	if got := f.productCalls - calls; got != detailBatch {
		t.Fatalf("a cycle refreshed %d products, want the batch of %d", got, detailBatch)
	}
	p.cycle(ctx)
	if got := f.productCalls - calls; got != len(slugs) {
		t.Fatalf("two cycles refreshed %d products, want %d", got, len(slugs))
	}
	p.cycle(ctx)
	if got := f.productCalls - calls; got != len(slugs) {
		t.Errorf("a product was refreshed twice: %v", f.productSlugs[calls:])
	}
}

func TestFailedRefreshIsNotRetriedEveryCycle(t *testing.T) {
	ctx := context.Background()
	p, f := discoveredSetup(t, "a", "b")
	p.cycle(ctx)
	age(t, p, f, "a")
	age(t, p, f, "b")
	f.productErrFor = map[string]error{"a": unistore.ErrNotFound}
	calls := f.productCalls

	p.cycle(ctx) // a fails, b succeeds
	if got := specValue(t, p, "id-b"); got != "b-v1" {
		t.Errorf("b's refresh was lost: %q", got)
	}
	after := f.productCalls
	if after-calls != 2 {
		t.Fatalf("want a and b fetched once each, got %v", f.productSlugs[calls:])
	}
	p.cycle(ctx)
	p.cycle(ctx)
	if f.productCalls != after {
		t.Errorf("a failing product is retried every cycle: %v", f.productSlugs[after:])
	}
	// The old specification stands.
	if got := specValue(t, p, "id-a"); got != "a-v1" {
		t.Errorf("a's spec = %q", got)
	}
}

func TestAResponseWithoutSpecsIsNotRefetchedEveryCycle(t *testing.T) {
	ctx := context.Background()
	p, f := discoveredSetup(t, "a")
	pr := f.details["a"]
	pr.Specs = nil // the product endpoint says nothing about specs
	f.details["a"] = pr
	p.cycle(ctx)
	calls := f.productCalls
	p.cycle(ctx)
	p.cycle(ctx)
	if f.productCalls != calls {
		t.Errorf("fetched again: %v", f.productSlugs[calls:])
	}
	if got := specValue(t, p, "id-a"); got != "" {
		t.Errorf("spec = %q", got)
	}
}

func TestMalformedSpecEntriesDoNotStopTheProductBeingTracked(t *testing.T) {
	p, f, n := setup(t)
	f.specs, f.specsSkipped = spec("680 g"), 3
	ctx := context.Background()
	p.cycle(ctx)
	f.status = "Available"
	p.cycle(ctx)
	if len(n.sent) != 1 {
		t.Errorf("the restock went unnoticed: %+v", n.sent)
	}
	if got := specValue(t, p, "p1"); got != "680 g" {
		t.Errorf("spec = %q", got)
	}
}

func TestCategoryPagesDoNotTouchSpecs(t *testing.T) {
	ctx := context.Background()
	p, f := discoveredSetup(t, "a")
	p.cycle(ctx)
	// Later cycles read the category page again, which carries no specs.
	f.status = "Available"
	for range 3 {
		p.cycle(ctx)
	}
	if got := specValue(t, p, "id-a"); got != "a-v1" {
		t.Errorf("spec = %q", got)
	}
}

func TestRefreshFetchesNowAndStoresNewSpecs(t *testing.T) {
	ctx := context.Background()
	p, f, _ := setup(t)
	p.cycle(ctx) // the widget is tracked, with an empty specification

	f.specs = spec("680 g")
	calls := f.productCalls
	var changes []string
	p.SetOnChange(func(r string) { changes = append(changes, r) })
	res, err := p.Refresh(ctx, "us", "widget")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(changes, []string{"product refreshed"}) {
		t.Errorf("changes %v", changes)
	}
	if f.productCalls != calls+1 {
		t.Errorf("product fetches = %d, want %d", f.productCalls, calls+1)
	}
	if res.Slug != "widget" || res.Title != "Widget" || res.Variants != 1 || res.SpecEntries != 1 || !res.SpecsChanged {
		t.Errorf("result = %+v", res)
	}
	if got := specValue(t, p, "p1"); got != "680 g" {
		t.Errorf("stored spec = %q", got)
	}
	if d, err := p.store.Derived(ctx, "us", "p1"); err != nil || d == nil {
		t.Errorf("what is derived from the new specification wasn't built: %v, %v", d, err)
	}

	// Again with nothing new: fetched, but nothing changed.
	res, err = p.Refresh(ctx, "us", "widget")
	if err != nil {
		t.Fatal(err)
	}
	if res.SpecsChanged {
		t.Errorf("an unchanged specification was reported as changed: %+v", res)
	}
}

func TestRefreshRecordsPriceAndStockButLeavesNotifyingToThePoll(t *testing.T) {
	ctx := context.Background()
	p, f, n := setup(t)
	p.cycle(ctx)

	f.status = "Available"
	res, err := p.Refresh(ctx, "us", "widget")
	if err != nil {
		t.Fatal(err)
	}
	if res.Events != 1 {
		t.Errorf("events = %d, want the restock", res.Events)
	}
	if len(n.sent) != 0 {
		t.Errorf("a refresh sent %d notifications itself", len(n.sent))
	}
	p.cycle(ctx)
	if len(n.sent) != 1 {
		t.Errorf("the next poll sent %d notifications, want the one restock", len(n.sent))
	}
}

func TestRefreshOfAProductWeDoNotTrack(t *testing.T) {
	ctx := context.Background()
	p, f, _ := setup(t)
	p.cycle(ctx)
	calls := f.productCalls

	if _, err := p.Refresh(ctx, "us", "nope"); !errors.Is(err, ErrNotTracked) {
		t.Errorf("err = %v, want ErrNotTracked", err)
	}
	if f.productCalls != calls {
		t.Error("the store was asked about a product we don't track")
	}
	var ue *UserError
	if _, err := p.Refresh(ctx, "mars", "widget"); !errors.As(err, &ue) {
		t.Errorf("an unknown region gave %v, want a user error", err)
	}
}

func TestRefreshFailuresAreReportedButDoNotRaiseTheFailureAlert(t *testing.T) {
	ctx := context.Background()
	p, f, n := setup(t)
	p.cycle(ctx)

	f.err = errors.New("store exploded")
	for range 5 { // well past FailureAlertAfter
		if _, err := p.Refresh(ctx, "us", "widget"); err == nil {
			t.Fatal("want the error")
		}
	}
	if len(n.sent) != 0 {
		t.Errorf("manual refreshes raised alerts: %+v", n.sent)
	}

	f.err = unistore.ErrNotFound
	var ue *UserError
	if _, err := p.Refresh(ctx, "us", "widget"); !errors.As(err, &ue) {
		t.Errorf("a product the store dropped gave %v, want a user error", err)
	}
}

func TestRefreshWontGraftADifferentProductOntoOurs(t *testing.T) {
	ctx := context.Background()
	p, f, _ := setup(t)
	f.specs = spec("680 g")
	p.cycle(ctx)

	// The store has reused the slug for another product.
	other := listing("p-other", "widget", "c1", "Available")
	other.Specs = spec("1 kg")
	f.details = map[string]unistore.Product{"widget": other}
	var ue *UserError
	if _, err := p.Refresh(ctx, "us", "widget"); !errors.As(err, &ue) {
		t.Fatalf("err = %v, want a user error", err)
	}
	if got := specValue(t, p, "p1"); got != "680 g" {
		t.Errorf("our product's spec became %q", got)
	}
	if got := specValue(t, p, "p-other"); got != "" {
		t.Errorf("the other product's spec was stored: %q", got)
	}
}

func TestProductNotFoundStartsTheDropClock(t *testing.T) {
	p, f, _ := setup(t)
	ctx := context.Background()
	p.cycle(ctx)
	// droppedLater reports whether the product would be taken as dropped by a
	// not found just past dropAfter from now: only if this cycle started the clock.
	droppedLater := func() bool {
		t.Helper()
		dropped, err := p.store.ProductNotFound(ctx, "us", "p1", dropAfter, time.Now().Add(dropAfter+time.Minute))
		if err != nil {
			t.Fatal(err)
		}
		return dropped
	}
	f.err = unistore.ErrSchema
	p.lastPolled = map[string]time.Time{}
	p.cycle(ctx)
	if droppedLater() {
		t.Fatal("a failure other than not found started the clock")
	}
	f.err = nil
	p.lastPolled = map[string]time.Time{}
	p.cycle(ctx) // found again: clears the probe's mark

	f.err = unistore.ErrNotFound
	p.lastPolled = map[string]time.Time{}
	p.cycle(ctx)
	if !droppedLater() {
		t.Fatal("not found didn't start the clock")
	}
}

func TestOfflineNeverContactsTheStore(t *testing.T) {
	ctx := context.Background()
	p, f, n := setup(t)
	p.cycle(ctx)
	if err := p.store.SaveLastCycle(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	calls, cats, sent := f.productCalls, f.categoryCalls, len(n.sent)
	p.cfg.Offline = true

	var ue *UserError
	if _, err := p.Add(ctx, "gadget", ""); !errors.As(err, &ue) {
		t.Errorf("Add gave %v, want a user error", err)
	}
	if _, err := p.Refresh(ctx, "us", "widget"); !errors.As(err, &ue) {
		t.Errorf("Refresh gave %v, want a user error", err)
	}

	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { p.Run(runCtx); close(done) }()
	time.Sleep(50 * time.Millisecond)
	cancel()
	<-done

	if f.productCalls != calls || f.categoryCalls != cats {
		t.Error("an offline poller asked the store")
	}
	if len(n.sent) != sent {
		t.Errorf("an offline poller sent %d notifications", len(n.sent)-sent)
	}
	if p.LastCycle().IsZero() {
		t.Error("the stored last cycle wasn't loaded")
	}
}
