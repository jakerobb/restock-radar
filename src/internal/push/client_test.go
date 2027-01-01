package push

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

// feedJSON is a page of the change feed as the subscriber service serves it
// (worker/README.md).
const feedJSON = `{
  "changes": [
    { "seq": 41, "kind": "target", "id": "t1", "target": { "subscriber": "s1", "kind": "webpush", "endpoint": "https://fcm.googleapis.com/fcm/send/x", "keys": { "p256dh": "BP", "auth": "au" } } },
    { "seq": 42, "kind": "subscription", "id": "a", "subscription": { "subscriber": "s1", "product": "d309d375-e84e-41f1-8f21-5ff63968910f", "sku": null, "region": "us", "events": { "restock": true, "price_drop": true, "sold_out": false, "other_status": true, "price_increase": false }, "price_drop_min": { "percent": 12.5 }, "paused": false } },
    { "seq": 43, "kind": "subscription", "id": "b", "subscription": { "subscriber": "s1", "product": "p2", "sku": "SKU-1", "region": null, "events": { "restock": false, "price_drop": true, "sold_out": true, "other_status": false, "price_increase": true, "date_change": true }, "price_drop_min": { "below": 9900 }, "paused": true } },
    { "seq": 44, "kind": "subscription", "id": "c", "subscription": null },
    { "seq": 45, "kind": "target", "id": "t2", "target": null },
    { "seq": 46, "kind": "target", "id": "t3", "target": { "subscriber": "s1", "kind": "apns", "endpoint": "", "keys": { "p256dh": "", "auth": "" } } },
    { "seq": 47, "kind": "new_products", "id": "n1", "new_products": { "subscriber": "s1", "region": "eu", "created_at": "2027-01-01T07:49:26.000Z" } },
    { "seq": 48, "kind": "new_products", "id": "n2", "new_products": { "subscriber": "s2", "region": null } },
    { "seq": 49, "kind": "new_products", "id": "n3", "new_products": null }
  ],
  "next": 49,
  "more": true
}`

func TestClientChanges(t *testing.T) {
	var gotAuth, gotURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth, gotURL = r.Header.Get("Authorization"), r.URL.String()
		_, _ = io.WriteString(w, feedJSON)
	}))
	defer srv.Close()
	c := NewClient(srv.URL+"/api/", "secret", "test")
	changes, next, more, err := c.Changes(t.Context(), 40)
	if err != nil {
		t.Fatal(err)
	}
	if gotAuth != "Bearer secret" || gotURL != "/api/v1/sync/changes?since=40&limit=500" {
		t.Errorf("request %s with %q", gotURL, gotAuth)
	}
	if next != 49 || !more || len(changes) != 9 {
		t.Fatalf("next %d, more %v, %d changes", next, more, len(changes))
	}
	if tg := changes[0].Target; tg == nil || *tg != (store.PushTarget{ID: "t1", Subscriber: "s1", Endpoint: "https://fcm.googleapis.com/fcm/send/x", P256dh: "BP", Auth: "au"}) {
		t.Errorf("target %+v", tg)
	}
	a := changes[1].Subscription
	if a == nil || a.SKU != "" || a.Region != "us" || !a.Restock || !a.PriceDrop || a.SoldOut || !a.OtherStatus || a.PriceIncrease || a.DateChange ||
		a.PriceDropPercent == nil || *a.PriceDropPercent != 12.5 || a.PriceDropBelow != nil || a.Paused {
		t.Errorf("subscription a %+v", a)
	}
	b := changes[2].Subscription
	if b == nil || b.SKU != "SKU-1" || b.Region != "" || b.Restock || !b.SoldOut || !b.PriceIncrease || !b.DateChange ||
		b.PriceDropBelow == nil || *b.PriceDropBelow != 9900 || b.PriceDropPercent != nil || !b.Paused {
		t.Errorf("subscription b %+v", b)
	}
	if changes[3].Subscription != nil || changes[3].Kind != store.PushChangeSubscription || changes[3].ID != "c" {
		t.Errorf("deleted subscription %+v", changes[3])
	}
	if changes[4].Target != nil || changes[4].ID != "t2" {
		t.Errorf("deleted target %+v", changes[4])
	}
	if changes[5].Target != nil {
		t.Errorf("a target of a kind this server can't send to should read as deleted: %+v", changes[5].Target)
	}
	if n := changes[6].NewProducts; n == nil || *n != (store.PushNewProducts{ID: "n1", Subscriber: "s1", Region: "eu", CreatedAt: time.Date(2027, 1, 1, 7, 49, 26, 0, time.UTC)}) {
		t.Errorf("new products n1 %+v", n)
	}
	if n := changes[7].NewProducts; n == nil || *n != (store.PushNewProducts{ID: "n2", Subscriber: "s2"}) {
		t.Errorf("new products n2 %+v", n)
	}
	if changes[8].NewProducts != nil || changes[8].Kind != store.PushChangeNewProducts || changes[8].ID != "n3" {
		t.Errorf("deleted new products %+v", changes[8])
	}
}

func TestClientErrors(t *testing.T) {
	status := http.StatusGone
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, `{"error":"x","message":"y"}`)
	}))
	defer srv.Close()
	c := NewClient(srv.URL, "secret", "")
	if _, _, _, err := c.Changes(t.Context(), 3); !errors.Is(err, ErrResync) {
		t.Errorf("410: %v", err)
	}
	status = http.StatusUnauthorized
	if _, _, _, err := c.Changes(t.Context(), 3); err == nil || !strings.Contains(err.Error(), "HOME_TOKEN") {
		t.Errorf("401: %v", err)
	}
	status = http.StatusServiceUnavailable
	if err := c.Report(t.Context(), store.PushReports{DeadTargets: []string{"t"}}); err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("503: %v", err)
	}
}

func TestClientReport(t *testing.T) {
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/sync/reports" || r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("request %s %s", r.Method, r.URL)
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = io.WriteString(w, `{"deleted_targets":0,"used":1,"at":"2026-12-15T12:00:00.000Z"}`)
	}))
	defer srv.Close()
	at := time.Date(2026, 12, 15, 12, 0, 0, 0, time.FixedZone("x", 3600))
	err := NewClient(srv.URL, "secret", "").Report(t.Context(), store.PushReports{Used: []store.PushUse{{Subscriber: "s1", At: at}}})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(body)
	if string(b) != `{"dead_targets":[],"used":[{"at":"2026-12-15T11:00:00Z","subscriber":"s1"}]}` {
		t.Errorf("body %s", b)
	}
}

func TestClientAsSubscriber(t *testing.T) {
	const id = "abcdefghijklmnopqrstuvwxyz234567"
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got = append(got, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization")+" "+string(body))
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v1/subscriber":
			_, _ = io.WriteString(w, `{"created_at":"x","limits":{},"targets":[],"subscriptions":[{"id":"s1","product":"p1","sku":null,"region":"us","events":{}}]}`)
		case "POST /api/v1/subscriptions":
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, `{"id":"s2","product":"p2","sku":null,"region":"eu"}`)
		case "DELETE /api/v1/subscriptions/gone":
			w.WriteHeader(http.StatusNotFound)
			_, _ = io.WriteString(w, `{"error":"not_found","message":"No such subscription."}`)
		default:
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":"unknown_id","message":"Unknown ID."}`)
		}
	}))
	defer srv.Close()
	c := NewClient(srv.URL+"/api", "home-token", "test").AsSubscriber(id)

	subs, err := c.Subscriptions(t.Context())
	if err != nil || len(subs) != 1 || subs[0].ID != "s1" || subs[0].SKU != nil || *subs[0].Region != "us" {
		t.Fatalf("Subscriptions = %+v, %v", subs, err)
	}
	if sid, err := c.Subscribe(t.Context(), "p2", "eu"); err != nil || sid != "s2" {
		t.Errorf("Subscribe = %q, %v", sid, err)
	}
	if err := c.Unsubscribe(t.Context(), "gone"); err != nil {
		t.Errorf("unsubscribing from one that is gone: %v", err)
	}
	err = c.Unsubscribe(t.Context(), "other")
	if !IsAPIError(err, http.StatusUnauthorized, "unknown_id") || !strings.Contains(err.Error(), "push.owner_id") {
		t.Errorf("an unknown ID: %v", err)
	}

	want := []string{
		"GET /api/v1/subscriber Bearer " + id + " ",
		"POST /api/v1/subscriptions Bearer " + id + ` {"product":"p2","sku":null,"region":"eu","events":{"restock":true,"price_drop":true,"sold_out":true,"other_status":true,"price_increase":true,"date_change":true},"price_drop_min":null,"paused":false}`,
		"DELETE /api/v1/subscriptions/gone Bearer " + id + " ",
		"DELETE /api/v1/subscriptions/other Bearer " + id + " ",
	}
	for i := range want {
		if i >= len(got) || got[i] != want[i] {
			t.Errorf("request %d:\n got %q\nwant %q", i, got, want[i])
		}
	}
}

func TestClientReportDeadSubscriptions(t *testing.T) {
	answer := `{"deleted_targets":0,"deleted_subscriptions":1,"used":0,"at":"2026-12-15T12:00:00.000Z"}`
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = io.WriteString(w, answer)
	}))
	defer srv.Close()
	c := NewClient(srv.URL, "secret", "")
	r := store.PushReports{DeadSubscriptions: []string{"sub1"}}
	if err := c.Report(t.Context(), r); err != nil {
		t.Fatal(err)
	}
	if b, _ := json.Marshal(body); string(b) != `{"dead_subscriptions":["sub1"],"dead_targets":[],"used":[]}` {
		t.Errorf("body %s", b)
	}
	// A service from before dead_subscriptions would ignore them: they mustn't be taken as deleted.
	answer = `{"deleted_targets":0,"used":0,"at":"2026-12-15T12:00:00.000Z"}`
	if err := c.Report(t.Context(), r); err == nil {
		t.Error("an answer without deleted_subscriptions was taken as success")
	}
	if err := c.Report(t.Context(), store.PushReports{DeadTargets: []string{"t1"}}); err != nil {
		t.Errorf("a report without subscriptions: %v", err)
	}
}
