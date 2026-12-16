package publish

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fakeSnapshots records when each publish started, failing the first fails.
type fakeSnapshots struct {
	mu      sync.Mutex
	starts  []time.Time
	fails   int
	last    time.Time
	other   bool          // another build made what is published
	block   chan struct{} // when set, each publish waits for it
	started chan struct{}
}

func newFakeSnapshots() *fakeSnapshots {
	return &fakeSnapshots{started: make(chan struct{}, 100), last: time.Now()}
}

func (f *fakeSnapshots) Publish(ctx context.Context) (Result, error) {
	f.mu.Lock()
	f.starts = append(f.starts, time.Now())
	fail := len(f.starts) <= f.fails
	block := f.block
	f.mu.Unlock()
	f.started <- struct{}{}
	if block != nil {
		select {
		case <-block:
		case <-ctx.Done():
			return Result{}, ctx.Err()
		}
	}
	if fail {
		return Result{}, errors.New("bucket unreachable")
	}
	return Result{Snapshot: "s"}, nil
}

func (f *fakeSnapshots) Published(context.Context) (Published, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return Published{At: f.last, OtherBuild: f.other}, nil
}

func (f *fakeSnapshots) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.starts)
}

func (f *fakeSnapshots) startTimes() []time.Time {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]time.Time(nil), f.starts...)
}

func (f *fakeSnapshots) await(t *testing.T, n int) {
	t.Helper()
	for range n {
		select {
		case <-f.started:
		case <-time.After(5 * time.Second):
			t.Fatalf("waited for publish; %d so far", f.count())
		}
	}
}

func runRunner(t *testing.T, f *fakeSnapshots, opts RunnerOptions) *Runner {
	t.Helper()
	r := NewRunner(f, opts)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.Run(ctx); close(done) }()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("Run didn't return after its context ended")
		}
	})
	return r
}

var quick = RunnerOptions{Settle: 20 * time.Millisecond, MinGap: 150 * time.Millisecond, StaleAfter: time.Hour, RetryMin: 100 * time.Millisecond, RetryMax: 200 * time.Millisecond}

func TestRunnerCoalescesTriggers(t *testing.T) {
	f := newFakeSnapshots()
	r := runRunner(t, f, quick)
	for range 5 {
		r.Trigger("override")
	}
	f.await(t, 1)
	// Triggers while the first publish is recent wait out the gap, as one.
	r.Trigger("poll cycle")
	r.Trigger("hot pass")
	f.await(t, 1)
	time.Sleep(3 * quick.MinGap)
	if n := f.count(); n != 2 {
		t.Fatalf("%d publishes, want 2", n)
	}
	if s := f.startTimes(); s[1].Sub(s[0]) < quick.MinGap {
		t.Errorf("publishes %s apart, less than MinGap", s[1].Sub(s[0]))
	}
}

func TestRunnerPublishesAtStartOnlyWhenStaleOrAnotherBuild(t *testing.T) {
	stale := newFakeSnapshots()
	stale.last = time.Time{}
	runRunner(t, stale, quick)
	stale.await(t, 1)

	// A fresh snapshot another build made: a new web UI, say.
	other := newFakeSnapshots()
	other.other = true
	runRunner(t, other, quick)
	other.await(t, 1)

	fresh := newFakeSnapshots()
	runRunner(t, fresh, quick)
	time.Sleep(3 * quick.Settle)
	if n := fresh.count(); n != 0 {
		t.Errorf("published %d times at start with a fresh snapshot", n)
	}
}

func TestRunnerRetriesFailures(t *testing.T) {
	f := newFakeSnapshots()
	f.fails = 2
	var mu sync.Mutex
	var errs []error
	opts := quick
	opts.OnDone = func(_ Result, err error, _ time.Duration) {
		mu.Lock()
		errs = append(errs, err)
		mu.Unlock()
	}
	r := runRunner(t, f, opts)
	r.Trigger("poll cycle")
	f.await(t, 3) // two failures, then the retry that works, with no new trigger
	s := f.startTimes()
	if d := s[1].Sub(s[0]); d < opts.RetryMin {
		t.Errorf("first retry after %s, want at least %s", d, opts.RetryMin)
	}
	if d := s[2].Sub(s[1]); d < opts.RetryMax {
		t.Errorf("second retry after %s, want the backoff doubled to %s", d, opts.RetryMax)
	}
	time.Sleep(2 * opts.RetryMax)
	mu.Lock()
	defer mu.Unlock()
	if len(errs) != 3 || errs[0] == nil || errs[1] == nil || errs[2] != nil {
		t.Errorf("OnDone saw %v", errs)
	}
	if n := f.count(); n != 3 {
		t.Errorf("%d publishes, want 3", n)
	}
}

func TestTriggerNeverBlocks(t *testing.T) {
	f := newFakeSnapshots()
	f.block = make(chan struct{})
	r := runRunner(t, f, quick)
	r.Trigger("poll cycle")
	f.await(t, 1) // now stuck in Publish
	start := time.Now()
	for range 10000 {
		r.Trigger("hot pass")
	}
	if d := time.Since(start); d > time.Second {
		t.Errorf("triggers took %s while a publish was running", d)
	}
	close(f.block)
	f.await(t, 1) // the triggers made one more publish
}

// A pending publish waits for Ready, and goes once it says yes.
func TestRunnerWaitsUntilReady(t *testing.T) {
	f := newFakeSnapshots()
	f.last = time.Time{} // stale: a publish is due at start
	var ready atomic.Bool
	opts := quick
	opts.Ready = ready.Load
	r := runRunner(t, f, opts)
	r.Trigger("hot pass")
	time.Sleep(4 * opts.Settle)
	if n := f.count(); n != 0 {
		t.Fatalf("published %d times before ready", n)
	}
	ready.Store(true)
	r.Trigger("poll cycle")
	f.await(t, 1)
	time.Sleep(2 * opts.MinGap)
	if n := f.count(); n != 1 {
		t.Errorf("%d publishes, want the held ones as one", n)
	}
}
