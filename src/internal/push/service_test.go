package push

import (
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// fakeFeed is the subscriber service: a list of changes, served from any seq.
type fakeFeed struct {
	mu      sync.Mutex
	changes []store.PushChange
	last    int64
	// floor makes asking from below it (but above 0) a 410, as the real one does.
	floor   int64
	reports []store.PushReports
}

func (f *fakeFeed) add(c store.PushChange) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.last++
	c.Seq = f.last
	f.changes = append(f.changes, c)
}

func (f *fakeFeed) Changes(_ context.Context, since int64) ([]store.PushChange, int64, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if since > 0 && since < f.floor {
		return nil, 0, false, ErrResync
	}
	var out []store.PushChange
	next := since
	for _, c := range f.changes {
		if c.Seq > since && len(out) < 2 {
			out = append(out, c)
			next = c.Seq
		}
	}
	return out, next, next < f.last, nil
}

func (f *fakeFeed) Report(_ context.Context, r store.PushReports) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reports = append(f.reports, r)
	return nil
}

// fakePusher records pushes and answers each endpoint as told (Delivered by default).
type fakePusher struct {
	mu      sync.Mutex
	answers map[string]Outcome
	pushes  []Push
}

func (p *fakePusher) Send(_ context.Context, push Push) (Outcome, time.Duration, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.pushes = append(p.pushes, push)
	return p.answers[push.Target.Endpoint], 0, nil
}

func (p *fakePusher) take() []Push {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := p.pushes
	p.pushes = nil
	return out
}

type harness struct {
	t      *testing.T
	st     *store.Store
	feed   *fakeFeed
	pusher *fakePusher
	owner  *fakeOwner
	svc    *Service
	now    time.Time
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	h := &harness{t: t, st: st, feed: &fakeFeed{}, pusher: &fakePusher{answers: map[string]Outcome{}}, owner: &fakeOwner{},
		now: time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)}
	cfg := &config.Config{Regions: []config.Region{
		{ID: "us", BaseURL: "https://store.ui.com", Path: "us/en"},
		{ID: "eu", BaseURL: "https://eu.store.ui.com", Path: "eu/en"},
	}}
	h.svc = &Service{
		store: st, feed: h.feed, pusher: h.pusher, metrics: metrics.New(h.now),
		cfg:     config.Push{SyncInterval: 15 * time.Second, GroupWindow: 10 * time.Minute},
		regions: cfg.RegionByID, now: func() time.Time { return h.now }, owner: h.owner,
	}
	h.svc.metrics.EnablePush(h.now)
	return h
}

// product is a product with one variant per SKU, all at status and price.
func product(id, slug, status string, price int64, skus ...string) *unistore.Product {
	p := &unistore.Product{ID: id, Slug: slug, Name: slug, Title: strings.ToUpper(slug)}
	for _, sku := range skus {
		p.Variants = append(p.Variants, unistore.Variant{
			ID: id + "-" + sku, SKU: sku, Title: sku, Status: status,
			Price: &unistore.Money{Amount: price, Currency: "USD"},
		})
	}
	return p
}

const (
	widget = "d309d375-e84e-41f1-8f21-5ff63968910f"
	gadget = "0b7c6a2e-1f4d-4e8a-9c3b-2d5e6f7a8b9c"
)

func (h *harness) apply(region string, p *unistore.Product) {
	h.t.Helper()
	if _, err := h.st.Apply(context.Background(), region, p, h.now); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) target(id, sub string) {
	h.feed.add(store.PushChange{Kind: store.PushChangeTarget, ID: id, Target: &store.PushTarget{
		ID: id, Subscriber: sub, Endpoint: "https://fcm.googleapis.com/fcm/send/" + id, P256dh: "k", Auth: "a"}})
}

func (h *harness) subscribe(id, sub, product, sku, region string, edit ...func(*store.PushSubscription)) {
	p := &store.PushSubscription{ID: id, Subscriber: sub, Product: product, SKU: sku, Region: region, Restock: true, PriceDrop: true}
	for _, e := range edit {
		e(p)
	}
	h.feed.add(store.PushChange{Kind: store.PushChangeSubscription, ID: id, Subscription: p})
}

func (h *harness) tick() []Push {
	h.t.Helper()
	ctx := context.Background()
	h.svc.Sync(ctx)
	h.svc.Deliver(ctx)
	return h.pusher.take()
}

func payloadOf(t *testing.T, p Push) Payload {
	t.Helper()
	var out Payload
	if err := json.Unmarshal(p.Payload, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// setup has the widget sold out in the US before the sender starts, and one
// subscriber with one device.
func setup(t *testing.T) *harness {
	h := newHarness(t)
	h.apply("us", product(widget, "widget", "SoldOut", 10000, "W-BLK", "W-WHT"))
	h.target("t1", "s1")
	return h
}

func TestRestockGoesOutAtOnce(t *testing.T) {
	h := setup(t)
	h.subscribe("sub1", "s1", widget, "", "us")
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("sent %d alerts for events from before the sender started", len(got))
	}
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	got := h.tick()
	if len(got) != 2 {
		t.Fatalf("got %d pushes, want one per variant", len(got))
	}
	slices.SortFunc(got, func(a, b Push) int { return strings.Compare(string(a.Payload), string(b.Payload)) })
	p := got[0]
	pl := payloadOf(t, p)
	if p.Urgency != "high" || p.TTL != restockTTL || !strings.HasPrefix(p.Topic, "r") || len(p.Topic) > 32 || got[1].Topic == p.Topic {
		t.Errorf("push %+v", p)
	}
	if pl.Kind != "restock" || pl.Title != "WIDGET (W-BLK) is in stock" || pl.URL != "https://store.ui.com/us/en/products/widget" ||
		pl.Product != widget || pl.Slug != "widget" || pl.SKU != "W-BLK" || pl.Region != "us" || !slices.Equal(pl.Subscriptions, []string{"sub1"}) {
		t.Errorf("payload %+v", pl)
	}
	if st, _ := h.st.PushStats(context.Background()); st.Outbox != 0 {
		t.Errorf("outbox has %d left", st.Outbox)
	}
	h.tick()
	if len(h.feed.reports) != 1 || len(h.feed.reports[0].Used) != 1 || h.feed.reports[0].Used[0].Subscriber != "s1" {
		t.Errorf("reports %+v", h.feed.reports)
	}
}

func TestSubscriptionsChooseWhatAlerts(t *testing.T) {
	h := setup(t)
	h.apply("eu", product(widget, "widget", "SoldOut", 10000, "W-BLK"))
	h.target("t2", "s2")
	h.target("t3", "s3")
	h.target("t4", "s4")
	h.target("t5", "s5")
	h.target("t6", "s6")
	h.subscribe("a", "s1", widget, "W-BLK", "us")                                                   // the variant: yes
	h.subscribe("b", "s2", widget, "W-WHT", "us")                                                   // another variant: no
	h.subscribe("c", "s3", widget, "", "eu")                                                        // another region: no
	h.subscribe("d", "s4", widget, "", "")                                                          // any region: yes
	h.subscribe("e", "s5", widget, "", "us", func(p *store.PushSubscription) { p.Paused = true })   // paused: no
	h.subscribe("f", "s6", widget, "", "us", func(p *store.PushSubscription) { p.Restock = false }) // no restocks: no
	h.subscribe("g", "s1", widget, "", "")                                                          // s1 again: still one alert
	h.tick()
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	got := h.tick()
	bySub := map[string][]string{}
	for _, p := range got {
		pl := payloadOf(t, p)
		if pl.SKU == "W-BLK" {
			bySub[p.Target.Subscriber] = pl.Subscriptions
		}
	}
	if len(bySub) != 2 || !slices.Equal(bySub["s1"], []string{"a", "g"}) || !slices.Equal(bySub["s4"], []string{"d"}) {
		t.Errorf("W-BLK alerts went to %v", bySub)
	}
}

func TestSoldOutAndOtherStatusAreOptIn(t *testing.T) {
	h := newHarness(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	h.target("t1", "s1")
	h.target("t2", "s2")
	h.subscribe("a", "s1", widget, "", "us")
	h.subscribe("b", "s2", widget, "", "us", func(p *store.PushSubscription) { p.SoldOut, p.OtherStatus = true, true })
	h.tick()
	h.apply("us", product(widget, "widget", "SoldOut", 10000, "W-BLK"))
	got := h.tick()
	if len(got) != 1 || got[0].Target.Subscriber != "s2" || payloadOf(t, got[0]).Kind != "sold_out" || got[0].Urgency != "normal" {
		t.Fatalf("sold out: %+v", got)
	}
	h.apply("us", product(widget, "widget", "ComingSoon", 10000, "W-BLK"))
	got = h.tick()
	if len(got) != 1 || got[0].Target.Subscriber != "s2" || payloadOf(t, got[0]).Kind != "status" {
		t.Fatalf("other status: %+v", got)
	}
}

func TestPriceAlertsAreGroupedPerSubscriber(t *testing.T) {
	h := newHarness(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	h.apply("us", product(gadget, "gadget", "Available", 20000, "G-1"))
	h.target("t1", "s1")
	h.target("t2", "s2")
	h.subscribe("a", "s1", widget, "", "us")
	h.subscribe("b", "s1", gadget, "", "us")
	h.subscribe("c", "s2", gadget, "", "us")
	h.tick()

	h.apply("us", product(widget, "widget", "Available", 8000, "W-BLK"))
	h.apply("us", product(gadget, "gadget", "Available", 15000, "G-1"))
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("price alerts went out before the window closed: %d", len(got))
	}
	h.now = h.now.Add(10 * time.Minute)
	got := h.tick()
	if len(got) != 2 {
		t.Fatalf("got %d pushes, want one per subscriber", len(got))
	}
	for _, p := range got {
		pl := payloadOf(t, p)
		switch p.Target.Subscriber {
		case "s1":
			if pl.Kind != "prices" || pl.Title != "Price dropped on 2 of your products" || p.Topic != groupedTopic ||
				!slices.Equal(pl.Subscriptions, []string{"a", "b"}) || !strings.Contains(pl.Body, "WIDGET (W-BLK): $100.00 → $80.00") {
				t.Errorf("s1: %+v", pl)
			}
			if p.TTL != otherTTL {
				t.Errorf("grouped TTL %v", p.TTL)
			}
		case "s2":
			if pl.Kind != "price" || !strings.HasPrefix(pl.Title, "GADGET (G-1) price decreased") || pl.SKU != "G-1" {
				t.Errorf("s2: %+v", pl)
			}
			if p.TTL != otherTTL-10*time.Minute {
				t.Errorf("single TTL %v, want an hour from the event", p.TTL)
			}
		}
	}
	if st, _ := h.st.PushStats(context.Background()); st.Held != 0 {
		t.Errorf("%d events still held", st.Held)
	}
}

func TestPriceDropMinimum(t *testing.T) {
	h := newHarness(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	pct := func(v float64) func(*store.PushSubscription) {
		return func(p *store.PushSubscription) { p.PriceDropPercent = &v }
	}
	below := func(v int64) func(*store.PushSubscription) {
		return func(p *store.PushSubscription) { p.PriceDropBelow = &v }
	}
	for i, edit := range []func(*store.PushSubscription){
		pct(10), pct(10.5), below(9000), below(8999), func(p *store.PushSubscription) { p.PriceDrop = false },
	} {
		sub := string(rune('a' + i))
		h.target("t"+sub, sub)
		h.subscribe("sub-"+sub, sub, widget, "", "us", edit)
	}
	h.tick()
	h.apply("us", product(widget, "widget", "Available", 9000, "W-BLK")) // 10% off, to 90.00
	h.tick()
	h.now = h.now.Add(10 * time.Minute)
	var subs []string
	for _, p := range h.tick() {
		subs = append(subs, p.Target.Subscriber)
	}
	slices.Sort(subs)
	if !slices.Equal(subs, []string{"a", "c"}) {
		t.Errorf("alerted %v, want a (10%%) and c (below 90.00)", subs)
	}
}

func TestPriceIncreaseIsOptIn(t *testing.T) {
	h := newHarness(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	h.target("t1", "s1")
	h.target("t2", "s2")
	h.subscribe("a", "s1", widget, "", "us")
	h.subscribe("b", "s2", widget, "", "us", func(p *store.PushSubscription) { p.PriceIncrease = true })
	h.tick()
	h.apply("us", product(widget, "widget", "Available", 11000, "W-BLK"))
	h.tick()
	h.now = h.now.Add(10 * time.Minute)
	got := h.tick()
	if len(got) != 1 || got[0].Target.Subscriber != "s2" {
		t.Fatalf("got %+v", got)
	}
}

func TestEveryDeviceGetsTheAlert(t *testing.T) {
	h := setup(t)
	h.target("t2", "s1")
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	got := h.tick()
	if len(got) != 2 || got[0].Target.ID == got[1].Target.ID {
		t.Fatalf("got %+v", got)
	}
}

func TestGoneDeviceIsRemovedAndReported(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	h.pusher.answers["https://fcm.googleapis.com/fcm/send/t1"] = Gone
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	if got := h.tick(); len(got) != 1 {
		t.Fatalf("got %d pushes", len(got))
	}
	if st, _ := h.st.PushStats(context.Background()); st.Targets != 0 || st.Outbox != 0 {
		t.Errorf("stats %+v", st)
	}
	h.tick()
	if len(h.feed.reports) != 1 || !slices.Equal(h.feed.reports[0].DeadTargets, []string{"t1"}) || len(h.feed.reports[0].Used) != 0 {
		t.Errorf("reports %+v", h.feed.reports)
	}
	h.tick()
	if len(h.feed.reports) != 1 {
		t.Errorf("reported again: %+v", h.feed.reports)
	}
}

func TestFailedPushIsRetriedUntilItExpires(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	h.pusher.answers["https://fcm.googleapis.com/fcm/send/t1"] = Retry
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	if got := h.tick(); len(got) != 1 {
		t.Fatalf("got %d pushes", len(got))
	}
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("retried at once: %d", len(got))
	}
	// Each wait doubles from retryFirst: 30s, 1m, 2m. The one after that, 4m,
	// would end past the restock's 5 minutes, so the fourth failure gives up.
	for i, wait := range []time.Duration{retryFirst, 2 * retryFirst, 4 * retryFirst} {
		h.now = h.now.Add(wait)
		got := h.tick()
		if len(got) != 1 {
			t.Fatalf("retry %d: %d pushes", i+1, len(got))
		}
		if st, _ := h.st.PushStats(context.Background()); st.Outbox != 1 && i < 2 {
			t.Fatalf("retry %d: outbox has %d", i+1, st.Outbox)
		}
	}
	if st, _ := h.st.PushStats(context.Background()); st.Outbox != 0 {
		t.Errorf("outbox has %d left after giving up", st.Outbox)
	}
}

func TestStaleRestockIsNotSent(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	h.now = h.now.Add(restockTTL)
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("sent a restock found %v late", restockTTL)
	}
}

func TestInferredRestockIsNotSent(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us", func(p *store.PushSubscription) { p.SoldOut = true })
	h.tick()
	// It came back and sold out again between two reads; the store's sell-out time is how we know.
	p := product(widget, "widget", "SoldOut", 10000, "W-BLK", "W-WHT")
	p.Variants[0].SoldOutAt = h.now.Add(3 * time.Minute)
	h.now = h.now.Add(5 * time.Minute)
	h.apply("us", p)
	events, err := h.st.Events(context.Background(), "us", 0, 100)
	if err != nil || len(events) != 2 || !events[0].Inferred {
		t.Fatalf("events = %+v (%v), want an inferred restock and sell-out", events, err)
	}
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("sent %d alerts for a restock that was over before we knew of it", len(got))
	}
}

func TestEventsTooOldWhenMatchedAreSkipped(t *testing.T) {
	h := newHarness(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	h.target("t1", "s1")
	h.subscribe("a", "s1", widget, "", "us", func(p *store.PushSubscription) { p.SoldOut = true })
	h.tick()
	// The sender was off while these happened: a sold out an hour ago, and a
	// price drop since that is still fresh.
	h.apply("us", product(widget, "widget", "SoldOut", 10000, "W-BLK"))
	h.now = h.now.Add(otherTTL - time.Minute)
	h.apply("us", product(widget, "widget", "SoldOut", 9000, "W-BLK"))
	h.now = h.now.Add(time.Minute)
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("sent %d stale alerts", len(got))
	}
	if st, _ := h.st.PushStats(context.Background()); st.Held != 1 {
		t.Errorf("held %d, want the fresh price drop", st.Held)
	}
}

func TestHeldPriceAlertsFollowSubscriptionChanges(t *testing.T) {
	h := newHarness(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	h.apply("us", product(gadget, "gadget", "Available", 20000, "G-1"))
	h.target("t1", "s1")
	h.subscribe("a", "s1", widget, "", "us")
	h.subscribe("b", "s1", gadget, "", "us")
	h.tick()
	h.apply("us", product(widget, "widget", "Available", 8000, "W-BLK"))
	h.apply("us", product(gadget, "gadget", "Available", 15000, "G-1"))
	h.tick()
	// Within the window, a is deleted.
	h.feed.add(store.PushChange{Kind: store.PushChangeSubscription, ID: "a"})
	h.now = h.now.Add(10 * time.Minute)
	got := h.tick()
	if len(got) != 1 {
		t.Fatalf("got %d pushes", len(got))
	}
	if pl := payloadOf(t, got[0]); pl.Kind != "price" || pl.Product != gadget || !slices.Equal(pl.Subscriptions, []string{"b"}) {
		t.Errorf("payload %+v", pl)
	}
}

func TestPayloadFitsInOnePush(t *testing.T) {
	subs := make([]string, 100)
	for i := range subs {
		subs[i] = strings.Repeat("s", 26)
	}
	out := encodePayload(Payload{Kind: "prices", Title: strings.Repeat("&", 500), Body: strings.Repeat("<&>", 2000), Subscriptions: subs})
	if len(out) > MaxPayload {
		t.Fatalf("payload is %d bytes", len(out))
	}
	var p Payload
	if err := json.Unmarshal([]byte(out), &p); err != nil || len(p.Subscriptions) != maxSubscriptions {
		t.Fatalf("payload %v: %+v", err, p)
	}
}

func TestDeletionsReachTheCopy(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "", "us")
	h.tick()
	h.feed.add(store.PushChange{Kind: store.PushChangeSubscription, ID: "a"})
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("alerted a deleted subscription")
	}
	h.feed.add(store.PushChange{Kind: store.PushChangeTarget, ID: "t1"})
	h.tick()
	if st, _ := h.st.PushStats(context.Background()); st.Targets != 0 || st.Subscriptions != 0 {
		t.Errorf("stats %+v", st)
	}
}

func TestResyncReplacesTheCopy(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "", "us")
	h.tick()
	// While the sender wasn't looking: a and t1 were deleted, b and t2 were
	// added, and the feed forgot the deletions.
	h.feed.changes, h.feed.last, h.feed.floor = nil, 9, 5
	h.target("t2", "s2")
	h.subscribe("b", "s2", widget, "", "us")
	h.feed.add(store.PushChange{Kind: store.PushChangeTarget, ID: "x"})
	h.tick()
	if st, _ := h.st.PushStats(context.Background()); st.Targets != 1 || st.Subscriptions != 1 {
		t.Fatalf("stats %+v", st)
	}
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	got := h.tick()
	if len(got) != 1 || got[0].Target.ID != "t2" {
		t.Fatalf("got %+v", got)
	}
}

func TestUndeliveredAlertIsReplacedBySameTopic(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us", func(p *store.PushSubscription) { p.SoldOut = true })
	h.tick()
	h.pusher.answers["https://fcm.googleapis.com/fcm/send/t1"] = Retry
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	h.tick()
	h.now = h.now.Add(time.Second)
	h.apply("us", product(widget, "widget", "SoldOut", 10000, "W-BLK", "W-WHT"))
	h.now = h.now.Add(time.Second)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	h.tick()
	if st, _ := h.st.PushStats(context.Background()); st.Outbox != 2 {
		t.Errorf("outbox has %d; want the latest restock and the sold out", st.Outbox)
	}
}

func TestDateChangeAlertsOnlyThoseWhoAskedForIt(t *testing.T) {
	h := newHarness(t)
	soldOut := func(eta string) *unistore.Product {
		p := product(widget, "widget", "SoldOut", 10000, "W-BLK")
		p.Variants[0].RestockETA = eta
		return p
	}
	h.apply("us", soldOut(""))
	h.target("t1", "s1")
	h.target("t2", "s2")
	h.subscribe("sub1", "s1", widget, "", "us", func(p *store.PushSubscription) { p.DateChange = true })
	h.subscribe("sub2", "s2", widget, "", "us", func(p *store.PushSubscription) { p.OtherStatus = true })
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("sent %d alerts for events from before the sender started", len(got))
	}

	h.apply("us", soldOut("2027-01-15"))
	got := h.tick()
	if len(got) != 1 || got[0].Target.ID != "t1" {
		t.Fatalf("pushes %+v, want one to t1", got)
	}
	pl := payloadOf(t, got[0])
	if pl.Kind != "date" || pl.Title != "WIDGET (W-BLK): restock expected Jan 15, 2027" || pl.SKU != "W-BLK" ||
		!slices.Equal(pl.Subscriptions, []string{"sub1"}) || !strings.HasPrefix(got[0].Topic, "d") || got[0].Urgency != "normal" {
		t.Errorf("push %+v, payload %+v", got[0], pl)
	}

	h.apply("us", soldOut("2027-02-01"))
	if got := h.tick(); len(got) != 1 || payloadOf(t, got[0]).Title != "WIDGET (W-BLK): restock pushed back to Feb 1, 2027" {
		t.Errorf("moved date: %+v", got)
	}

	h.apply("us", soldOut(""))
	if got := h.tick(); len(got) != 0 {
		t.Errorf("a cleared date sent %d alerts", len(got))
	}
}

// An alert says which region it is about only to a subscriber whose
// subscription covers more than one.
func TestOnlyMultiRegionSubscriptionsAreToldTheRegion(t *testing.T) {
	h := newHarness(t)
	for _, region := range []string{"us", "eu"} {
		h.apply(region, product(widget, "widget", "SoldOut", 10000, "W-BLK"))
		h.apply(region, product(gadget, "gadget", "SoldOut", 10000, "G-1"))
	}
	for _, s := range []string{"one", "any", "both", "plan1", "plan2"} {
		h.target("t-"+s, s)
	}
	h.subscribe("a", "one", widget, "", "us")
	h.subscribe("b", "any", widget, "", "")
	h.subscribe("c", "both", widget, "", "us")
	h.subscribe("d", "both", widget, "", "")
	lines := []store.PushPlanLine{{Product: widget, SKU: "W-BLK", Region: "us", Qty: 1}, {Product: gadget, SKU: "G-1", Region: "us", Qty: 1}}
	lineAlerts := func(p *store.PushPlan) { p.LineBack, p.LinePriceDrop = true, true }
	h.watchPlan("p1", "plan1", lines, lineAlerts)
	h.watchPlan("p2", "plan2", []store.PushPlanLine{lines[0], {Product: gadget, SKU: "G-1", Region: "eu", Qty: 1}}, lineAlerts)
	h.tick()

	check := func(suffix string) {
		t.Helper()
		got := map[string]string{}
		for _, p := range h.tick() {
			got[p.Target.Subscriber] = payloadOf(t, p).Title
		}
		for sub, tag := range map[string]string{"one": "", "any": "[US] ", "both": "[US] ", "plan1": "", "plan2": "[US] "} {
			if want := tag + "WIDGET (W-BLK) " + suffix; got[sub] != want {
				t.Errorf("%s: title %q, want %q", sub, got[sub], want)
			}
		}
	}
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK"))
	check("is in stock")
	h.apply("us", product(widget, "widget", "Available", 9000, "W-BLK"))
	h.tick()
	h.now = h.now.Add(10 * time.Minute) // price alerts are held, then released
	check("price decreased")
}
