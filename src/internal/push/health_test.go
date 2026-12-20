package push

import (
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/notify"
)

// told returns the owner's messages whose title contains s.
func (h *harness) told(s string) []notify.Message {
	var out []notify.Message
	for _, m := range h.owner.sent {
		if strings.Contains(m.Title, s) {
			out = append(out, m)
		}
	}
	return out
}

const t1 = "https://fcm.googleapis.com/fcm/send/t1"

// restock has the widget sell out and come back, for an alert to the subscriber of W-BLK.
func (h *harness) restock() {
	h.apply("us", product(widget, "widget", "SoldOut", 10000, "W-BLK", "W-WHT"))
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
}

func TestFailingPushesWarnTheOwnerThenWaitOutTheQuiet(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	h.pusher.answers[t1] = Retry
	h.apply("us", product(widget, "widget", "Available", 10000, "W-BLK", "W-WHT"))
	h.tick()
	got := h.told("push alerts failing")
	if len(got) != 1 {
		t.Fatalf("want one warning at the first failure, got %+v", h.owner.sent)
	}
	if m := got[0]; m.Priority != 4 || !strings.Contains(m.Body, "1 failure since Dec 15 12:00 UTC") ||
		!strings.Contains(m.Body, "a push to fcm.googleapis.com") || strings.Contains(m.Body, "/fcm/send/") {
		t.Errorf("warning %+v", m)
	}

	// Its retries fail too, and so do later alerts', but the owner has been told.
	for range 3 {
		h.now = h.now.Add(retryFirst * 2)
		h.tick()
	}
	h.now = h.now.Add(time.Hour)
	h.restock()
	h.tick()
	h.now = h.now.Add(retryFirst)
	h.tick()
	if got := h.told("push alerts failing"); len(got) != 1 {
		t.Fatalf("warned again within %v: %+v", failQuiet, got)
	}

	// After the quiet period, a failure is told again with the count since.
	h.now = h.now.Add(failQuiet)
	h.restock()
	h.tick()
	got = h.told("push alerts failing")
	if len(got) != 2 {
		t.Fatalf("want a second warning after %v, got %+v", failQuiet, got)
	}
	if !strings.Contains(got[1].Body, " failures since Dec 15 12:01 UTC") {
		t.Errorf("second warning %q", got[1].Body)
	}
	if len(h.told("going out again")) != 0 {
		t.Error("told of a recovery with nothing delivered")
	}
}

func TestOwnerHearsWhenPushesRecover(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	h.pusher.answers[t1] = Rejected
	h.restock()
	h.tick()
	if got := h.told("push alerts failing"); len(got) != 1 || !strings.Contains(got[0].Body, "a push refused by fcm.googleapis.com") {
		t.Fatalf("want a warning of the refusal, got %+v", h.owner.sent)
	}

	delete(h.pusher.answers, t1)
	h.now = h.now.Add(time.Hour)
	h.restock()
	h.tick()
	got := h.told("going out again")
	if len(got) != 1 || got[0].Body != "1 alert delivered with no failure since the last warning." {
		t.Fatalf("want one recovery notice, got %+v", h.owner.sent)
	}
	h.now = h.now.Add(time.Hour)
	h.restock()
	h.tick()
	if len(h.told("going out again")) != 1 {
		t.Fatal("told of the recovery twice")
	}
}

func TestADayWithoutAlertsWarnsTheOwner(t *testing.T) {
	h := setup(t)
	h.tick() // the quiet stretch starts now: nothing was ever delivered
	h.now = h.now.Add(quietAfter - time.Minute)
	h.tick()
	if len(h.owner.sent) != 0 {
		t.Fatalf("warned early: %+v", h.owner.sent)
	}
	h.now = h.now.Add(time.Minute)
	h.tick()
	got := h.told("no push alerts")
	if len(got) != 1 {
		t.Fatalf("want one warning, got %+v", h.owner.sent)
	}
	if m := got[0]; m.Title != "Restock Radar: no push alerts for 24 hours" ||
		!strings.Contains(m.Body, "None delivered since Dec 15 12:00 UTC") || !strings.Contains(m.Body, "recorded 0 events; 1 device is registered") ||
		!strings.Contains(m.Body, "check that the poller is running") {
		t.Errorf("warning %+v", m)
	}

	// Once a day while it lasts, and a restart doesn't make it early.
	h.now = h.now.Add(quietAfter / 2)
	h.svc.health = health{}
	h.tick()
	if len(h.told("no push alerts")) != 1 {
		t.Fatal("warned again within the day")
	}
	h.now = h.now.Add(quietAfter / 2)
	h.tick()
	got = h.told("no push alerts")
	if len(got) != 2 || got[1].Title != "Restock Radar: no push alerts for 2 days" {
		t.Fatalf("want the second day's warning, got %+v", got)
	}
}

func TestDeliveriesKeepTheQuietWarningAway(t *testing.T) {
	h := setup(t)
	h.subscribe("a", "s1", widget, "W-BLK", "us")
	h.tick()
	h.now = h.now.Add(quietAfter - time.Hour)
	h.restock()
	if got := h.tick(); len(got) != 1 {
		t.Fatalf("sent %d", len(got))
	}
	// A restart reads the delivery back from the store.
	h.svc.health = health{}
	h.now = h.now.Add(quietAfter - time.Minute)
	h.tick()
	if len(h.owner.sent) != 0 {
		t.Fatalf("warned: %+v", h.owner.sent)
	}
	h.now = h.now.Add(time.Minute)
	h.tick()
	if got := h.told("no push alerts for 24 hours"); len(got) != 1 || !strings.Contains(got[0].Body, "None delivered since Dec 16 11:00 UTC") {
		t.Fatalf("want a warning a day after the delivery, got %+v", h.owner.sent)
	}
}
