package push

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/notify"
)

// fakeOwner is the ntfy topic: it records what it is sent, failing with err.
type fakeOwner struct {
	sent     []notify.Message
	attempts int
	err      error
}

func (o *fakeOwner) Send(_ context.Context, m notify.Message) error {
	o.attempts++
	if o.err != nil {
		return o.err
	}
	o.sent = append(o.sent, m)
	return nil
}

// captureDrops collects the "dropped an alert" log records from here on.
func captureDrops(t *testing.T) func() []map[string]any {
	t.Helper()
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	return func() []map[string]any {
		var out []map[string]any
		sc := bufio.NewScanner(bytes.NewReader(buf.Bytes()))
		for sc.Scan() {
			var r map[string]any
			if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
				t.Fatal(err)
			}
			if r["msg"] == "push: dropped an alert" {
				out = append(out, r)
			}
		}
		return out
	}
}

func (h *harness) dropped(reason string) int { return h.svc.drops.counts[reason] }

func TestLateAlertIsDroppedAndLogged(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	logs := captureDrops(t)
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	h.now = h.now.Add(restockTTL + time.Minute)
	if got := h.tick(); len(got) != 0 {
		t.Fatalf("sent %d", len(got))
	}
	if h.dropped(metrics.PushDropLate) != 1 || h.svc.drops.restocks != 1 {
		t.Fatalf("counted %+v", h.svc.drops)
	}
	got := logs()
	if len(got) != 1 {
		t.Fatalf("logged %d drops", len(got))
	}
	r := got[0]
	for k, want := range map[string]any{
		"level": "WARN", "reason": "late", "kind": "restock", "subscriber": "s1", "region": "us",
		"product": widget, "sku": "W-BLK", "age": "6m0s", "expires_at": "2026-12-15T12:05:00Z",
	} {
		if r[k] != want {
			t.Errorf("%s = %v, want %v", k, r[k], want)
		}
	}
	if _, ok := r["target"]; ok {
		t.Error("a late alert was never queued for a device")
	}
	if !strings.Contains(fmt.Sprint(r["title"]), "WIDGET") || r["url"] == "" {
		t.Errorf("title %v, url %v", r["title"], r["url"])
	}
	if ev, _ := r["events"].([]any); len(ev) != 1 {
		t.Errorf("events = %v", r["events"])
	}
	if subs, _ := r["subscriptions"].([]any); len(subs) != 1 || subs[0] != "a" {
		t.Errorf("subscriptions = %v", r["subscriptions"])
	}
}

func TestAlertThatKeepsFailingIsDropped(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	logs := captureDrops(t)
	h.pusher.answers["https://fcm.googleapis.com/fcm/send/t1"] = Retry
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	h.tick()
	for _, wait := range []time.Duration{retryFirst, 2 * retryFirst, 4 * retryFirst} {
		h.now = h.now.Add(wait)
		h.tick()
	}
	if h.dropped(metrics.PushDropGaveUp) != 1 {
		t.Fatalf("counted %+v", h.svc.drops)
	}
	got := logs()
	if len(got) != 1 {
		t.Fatalf("logged %d drops", len(got))
	}
	r := got[0]
	for k, want := range map[string]any{
		"reason": "gave_up", "kind": "restock", "subscriber": "s1", "target": "t1", "sku": "W-BLK",
		"attempts": float64(4), "queued_at": "2026-12-15T12:00:00Z", "event_at": "2026-12-15T12:00:00Z",
	} {
		if r[k] != want {
			t.Errorf("%s = %v, want %v", k, r[k], want)
		}
	}
	if ev, _ := r["events"].([]any); len(ev) != 1 {
		t.Errorf("events = %v", r["events"])
	}
}

func TestRefusedAlertIsDropped(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	logs := captureDrops(t)
	h.pusher.answers["https://fcm.googleapis.com/fcm/send/t1"] = Rejected
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	h.tick()
	if h.dropped(metrics.PushDropRefused) != 1 {
		t.Fatalf("counted %+v", h.svc.drops)
	}
	if got := logs(); len(got) != 1 || got[0]["level"] != "ERROR" || got[0]["attempts"] != float64(1) {
		t.Fatalf("logged %v", got)
	}
}

func TestAlertOutOfDateInTheOutboxIsDropped(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	ctx := context.Background()
	if err := h.svc.match(ctx); err != nil {
		t.Fatal(err)
	}
	h.now = h.now.Add(restockTTL)
	if err := h.svc.send(ctx); err != nil {
		t.Fatal(err)
	}
	if got := h.pusher.take(); len(got) != 0 {
		t.Fatalf("sent %d", len(got))
	}
	if h.dropped(metrics.PushDropExpired) != 1 {
		t.Fatalf("counted %+v", h.svc.drops)
	}
}

func TestGoneDeviceIsNotADrop(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	h.pusher.answers["https://fcm.googleapis.com/fcm/send/t1"] = Gone
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	h.tick()
	if n := h.svc.drops.total(); n != 0 {
		t.Fatalf("counted %d drops", n)
	}
}

// lateRestocks makes both the widget's variants restock while the sender
// isn't looking, so each of its three subscribers loses two alerts.
func lateRestocks(h *harness) {
	h.apply("us", product(widget, "widget", "SoldOut", 10000, "W-BLK", "W-WHT"))
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	h.now = h.now.Add(restockTTL)
	h.tick()
}

func setupThree(t *testing.T) *harness {
	h := setup(t)
	for _, s := range []string{"s1", "s2", "s3"} {
		h.target("t-"+s, s)
		h.subscribe("a-"+s, s, widget, "", "us")
	}
	h.tick()
	return h
}

func TestOwnerIsToldOncePerBurst(t *testing.T) {
	h := setupThree(t)
	lateRestocks(h)
	if len(h.owner.sent) != 0 {
		t.Fatal("told before the burst was over")
	}
	h.now = h.now.Add(dropCollect)
	h.tick()
	if len(h.owner.sent) != 1 {
		t.Fatalf("sent %d notices", len(h.owner.sent))
	}
	m := h.owner.sent[0]
	if m.Title != "Restock Radar: 6 push alerts dropped" || m.Priority != 4 ||
		!strings.Contains(m.Body, "6 of them restocks") || !strings.Contains(m.Body, "• 6 were too old") {
		t.Errorf("notice %+v", m)
	}

	// More drops soon after wait out the gap, then go together.
	lateRestocks(h)
	h.now = h.now.Add(dropCollect)
	h.tick()
	if len(h.owner.sent) != 1 {
		t.Fatalf("told again within %v", dropGap)
	}
	h.now = h.now.Add(dropGap)
	h.tick()
	if len(h.owner.sent) != 2 || h.owner.sent[1].Title != "Restock Radar: 6 push alerts dropped" {
		t.Fatalf("notices %+v", h.owner.sent)
	}
	h.now = h.now.Add(dropGap)
	h.tick()
	if len(h.owner.sent) != 2 {
		t.Fatal("told with nothing new dropped")
	}
}

func TestOwnerNoticeIsRetried(t *testing.T) {
	h := setupThree(t)
	h.owner.err = errors.New("ntfy is down")
	lateRestocks(h)
	h.now = h.now.Add(dropCollect)
	h.tick()
	h.now = h.now.Add(time.Minute)
	h.tick()
	if h.owner.attempts != 1 {
		t.Fatalf("%d attempts; want 1 before %v has passed", h.owner.attempts, dropRetry)
	}
	h.owner.err = nil
	h.now = h.now.Add(dropRetry)
	h.tick()
	if len(h.owner.sent) != 1 || !strings.Contains(h.owner.sent[0].Body, "didn't get 6 alerts") {
		t.Fatalf("notices %+v", h.owner.sent)
	}
}

func TestOwnerNoticeRefusedByNtfyIsNotRetried(t *testing.T) {
	h := setupThree(t)
	h.owner.err = &notify.PermanentError{Err: errors.New("400")}
	lateRestocks(h)
	h.now = h.now.Add(dropCollect)
	h.tick()
	if n := h.svc.drops.total(); n != 0 {
		t.Fatalf("still counting %d", n)
	}
}

func TestDropNoticeWording(t *testing.T) {
	d := drops{}
	now := time.Now()
	d.add(metrics.PushDropRefused, false, now)
	for range 2 {
		d.add(metrics.PushDropGaveUp, false, now)
	}
	d.add(metrics.PushDropExpired, true, now)
	m := d.notice()
	want := `Subscribers didn't get 4 alerts, 1 of them restocks.
• 1 was out of date before sending
• 2 were still failing to send at expiry
• 1 was refused by the push service
Each is in the log as "push: dropped an alert".`
	if m.Body != want {
		t.Errorf("body:\n%s\nwant:\n%s", m.Body, want)
	}
	if m.Title != "Restock Radar: 4 push alerts dropped" {
		t.Errorf("title %q", m.Title)
	}

	one := drops{}
	one.add(metrics.PushDropLate, false, now)
	if m := one.notice(); m.Title != "Restock Radar: 1 push alert dropped" || m.Priority != 0 ||
		!strings.HasPrefix(m.Body, "Subscribers didn't get 1 alert.\n") {
		t.Errorf("notice %+v", m)
	}
}
