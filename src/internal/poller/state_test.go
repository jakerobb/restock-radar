package poller

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// restart makes a new poller over p's database, as a deploy would, and loads
// what the old one left.
func restart(p *Poller, f Fetcher) (*Poller, *fakeNotifier) {
	n := &fakeNotifier{}
	p2 := New(p.cfg, f, p.store, n)
	p2.loadState(context.Background())
	return p2, n
}

func TestFailuresSurviveARestart(t *testing.T) {
	p, f, n := setup(t)
	ctx := context.Background()
	f.err = unistore.ErrSchema
	p.cycle(ctx)
	p.cycle(ctx)
	if len(n.sent) != 1 {
		t.Fatalf("want the failure alert before the restart, got %d", len(n.sent))
	}

	p2, n2 := restart(p, f)
	d := p2.Diagnostics()
	if len(d.Failing) != 1 || d.Failing[0].Item != "us/widget" || d.Failing[0].Consecutive != 2 || !d.Failing[0].Alerted ||
		d.Failing[0].LastError == "" || d.Failing[0].Result != "schema" {
		t.Fatalf("failing after a restart: %+v", d.Failing)
	}

	// Still failing: no second alert, and the count carries on.
	p2.cycle(ctx)
	if len(n2.sent) != 0 {
		t.Fatalf("an item already alerted mustn't alert again after a restart: %+v", n2.sent)
	}
	if d := p2.Diagnostics(); d.Failing[0].Consecutive != 3 {
		t.Errorf("consecutive = %d, want 3", d.Failing[0].Consecutive)
	}

	// It recovers: the alert's pair goes out, and nothing is left to load.
	f.err = nil
	p2.cycle(ctx)
	if len(n2.sent) != 1 || !strings.Contains(n2.sent[0].Title, "is being checked again") {
		t.Fatalf("want the recovery notice, got %+v", n2.sent)
	}
	p3, _ := restart(p2, f)
	if d := p3.Diagnostics(); len(d.Failing) != 0 {
		t.Errorf("a recovered item is still failing after a restart: %+v", d.Failing)
	}
}

func TestFailureBelowTheAlertThresholdSurvivesARestart(t *testing.T) {
	p, f, _ := setup(t)
	ctx := context.Background()
	f.err = unistore.ErrSchema
	p.cycle(ctx) // one failure; the alert needs two

	p2, n2 := restart(p, f)
	p2.cycle(ctx)
	if len(n2.sent) != 1 || !strings.Contains(n2.sent[0].Title, "can't check") {
		t.Fatalf("the second failure, after a restart, should alert: %+v", n2.sent)
	}
}

func TestTechSpecsSkipSurvivesARestartAndExpires(t *testing.T) {
	p, f, _ := setup(t)
	ctx := context.Background()
	const failing = "https://techspecs.ui.com/unifi/wifi/a"
	p.SetTechSpecs(&fakeTechSpecs{errFor: map[string]error{failing: errors.New("boom")}})
	for _, slug := range []string{"a", "b"} {
		pr := listing("id-"+slug, slug, "wifi-flagship", "Available")
		if _, err := p.store.Discover(ctx, "us", &pr, false, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	pace := func() bool { return true }
	p.checkTechSpecs(ctx, pace)

	p2, _ := restart(p, f)
	ts := &fakeTechSpecs{}
	p2.SetTechSpecs(ts)
	p2.checkTechSpecs(ctx, pace)
	if len(ts.calls) != 0 {
		t.Fatalf("a restart mustn't end the skip early: %v", ts.calls)
	}

	// A day on, it is tried again.
	if err := p.store.AddFetchSkip(ctx, store.SkipTechSpecs, "us", "a", time.Now().Add(-fetchSkipFor-time.Minute)); err != nil {
		t.Fatal(err)
	}
	p3, _ := restart(p, f)
	p3.SetTechSpecs(ts)
	p3.checkTechSpecs(ctx, pace)
	if len(ts.calls) != 1 || ts.calls[0] != failing {
		t.Fatalf("an expired skip should be retried, got %v", ts.calls)
	}
}

func TestSkippingExpires(t *testing.T) {
	now := time.Now()
	if skipping(time.Time{}, now) {
		t.Error("nothing failed, yet skipping")
	}
	if !skipping(now.Add(-time.Hour), now) {
		t.Error("an hour-old failure should still be skipped")
	}
	if skipping(now.Add(-fetchSkipFor), now) {
		t.Error("a failure fetchSkipFor ago should no longer be skipped")
	}
}

// When a cycle last finished is kept, so a restart knows it before its own
// first cycle ends.
func TestLastCycleSurvivesARestart(t *testing.T) {
	p, f, _ := setup(t)
	p.cfg.PollInterval = time.Hour
	if p2, _ := restart(p, f); !p2.LastCycle().IsZero() {
		t.Fatalf("before any cycle, LastCycle = %v", p2.LastCycle())
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { p.Run(ctx); close(done) }()
	deadline := time.Now().Add(5 * time.Second)
	for p.LastCycle().IsZero() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	if p.LastCycle().IsZero() {
		t.Fatal("the cycle didn't finish")
	}

	p2, _ := restart(p, f)
	if got := p2.LastCycle(); !got.Equal(p.LastCycle()) {
		t.Errorf("after a restart, LastCycle = %v, want %v", got, p.LastCycle())
	}
}
