package publish

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"sync"
	"time"
)

// Snapshots is what a Runner drives; *Publisher is one.
type Snapshots interface {
	Publish(ctx context.Context) (Result, error)
	LastPublished(ctx context.Context) (time.Time, error)
}

// LastPublished is when the snapshot latest.json names was made; the zero
// time when nothing (readable) has been published.
func (p *Publisher) LastPublished(ctx context.Context) (time.Time, error) {
	b, err := p.opts.Storage.Get(ctx, pointerKey)
	if errors.Is(err, ErrNotFound) {
		return time.Time{}, nil
	}
	if err != nil {
		return time.Time{}, err
	}
	var ptr pointer
	if json.Unmarshal(b, &ptr) != nil {
		return time.Time{}, nil
	}
	return ptr.GeneratedAt, nil
}

// RunnerOptions configure a Runner. Zero values take the defaults below.
type RunnerOptions struct {
	// Settle is how long after a trigger to wait for more (a burst of override
	// edits) before publishing. Default 5s.
	Settle time.Duration
	// MinGap is the least time between the starts of two publishes. Default 1m.
	MinGap time.Duration
	// StaleAfter: at start, if the last publish is older than this (or there is
	// none), publish without waiting for a trigger. Default 5m; the server
	// passes its poll interval.
	StaleAfter time.Duration
	// RetryMin and RetryMax bound the wait after a failed publish, which doubles
	// with each failure in a row. Defaults 1m and 15m.
	RetryMin, RetryMax time.Duration
	// Timeout bounds one publish. Default 10m.
	Timeout time.Duration
	// Ready, when set, holds publishes back while it says false. The server
	// waits for the poller's first cycle since it started: before that,
	// status.json would say it has never polled.
	Ready func() bool
	// PublicURL, when set, is logged with each publish (the site's base URL).
	PublicURL string
	// OnDone, when set, is told how each publish went.
	OnDone func(res Result, err error, took time.Duration)
}

func (o *RunnerOptions) defaults() {
	set := func(d *time.Duration, v time.Duration) {
		if *d <= 0 {
			*d = v
		}
	}
	set(&o.Settle, 5*time.Second)
	set(&o.MinGap, time.Minute)
	set(&o.StaleAfter, 5*time.Minute)
	set(&o.RetryMin, time.Minute)
	set(&o.RetryMax, 15*time.Minute)
	set(&o.Timeout, 10*time.Minute)
}

// readyRecheck is how often a held publish asks Ready again, short of a trigger.
var readyRecheck = 30 * time.Second

// Runner publishes in the background whenever it is told the data changed.
// Triggers that come while one is pending, or while a publish runs, are
// coalesced into one more publish; publishes start at most once every MinGap;
// a failed one is retried on a backoff, leaving the previous snapshot serving.
// Trigger never blocks, so the poller and the API can call it freely.
type Runner struct {
	snaps Snapshots
	opts  RunnerOptions
	wake  chan struct{}

	mu      sync.Mutex
	pending bool
	since   time.Time      // when the oldest pending trigger came
	reasons map[string]int // what the pending triggers were
}

// NewRunner returns a Runner for snaps; start it with Run.
func NewRunner(snaps Snapshots, opts RunnerOptions) *Runner {
	opts.defaults()
	return &Runner{snaps: snaps, opts: opts, wake: make(chan struct{}, 1), reasons: map[string]int{}}
}

// Trigger asks for a publish soon, saying why ("poll cycle", "override").
func (r *Runner) Trigger(reason string) {
	r.mu.Lock()
	r.addLocked(map[string]int{reason: 1}, time.Now())
	r.mu.Unlock()
	select {
	case r.wake <- struct{}{}:
	default:
	}
}

func (r *Runner) addLocked(reasons map[string]int, now time.Time) {
	if !r.pending {
		r.pending, r.since = true, now
	}
	for k, n := range reasons {
		r.reasons[k] += n
	}
}

// Run publishes as triggered until ctx ends.
func (r *Runner) Run(ctx context.Context) {
	slog.Info("publishing enabled", "public_url", r.opts.PublicURL, "min_gap", r.opts.MinGap)
	lctx, cancel := context.WithTimeout(ctx, r.opts.Timeout)
	last, err := r.snaps.LastPublished(lctx)
	cancel()
	if err != nil {
		slog.Warn("publish: can't tell when the snapshot was last published", "err", err)
		r.Trigger("startup")
	} else if last.IsZero() || time.Since(last) > r.opts.StaleAfter {
		r.Trigger("startup")
	}

	var lastStart, notBefore time.Time
	retry := time.Duration(0)
	for {
		r.mu.Lock()
		pending, since := r.pending, r.since
		r.mu.Unlock()
		if !pending {
			select {
			case <-ctx.Done():
				return
			case <-r.wake:
			}
			continue
		}
		at := since.Add(r.opts.Settle)
		for _, t := range []time.Time{lastStart.Add(r.opts.MinGap), notBefore} {
			if t.After(at) {
				at = t
			}
		}
		if d := time.Until(at); d > 0 {
			select {
			case <-ctx.Done():
				return
			case <-time.After(d):
			}
		}
		if r.opts.Ready != nil && !r.opts.Ready() {
			// Still pending; the trigger that comes with readiness (the poll
			// cycle) wakes this, and the timer covers one that doesn't.
			select {
			case <-ctx.Done():
				return
			case <-r.wake:
			case <-time.After(readyRecheck):
			}
			continue
		}

		r.mu.Lock()
		reasons := r.reasons
		r.pending, r.reasons = false, map[string]int{}
		r.mu.Unlock()

		lastStart = time.Now()
		pctx, cancel := context.WithTimeout(ctx, r.opts.Timeout)
		res, err := r.snaps.Publish(pctx)
		cancel()
		took := time.Since(lastStart)
		if ctx.Err() != nil {
			return
		}
		if r.opts.OnDone != nil {
			r.opts.OnDone(res, err, took)
		}
		why := slices.Sorted(maps.Keys(reasons))
		if err != nil {
			retry = min(max(retry*2, r.opts.RetryMin), r.opts.RetryMax)
			notBefore = time.Now().Add(retry)
			slog.Error("publish failed; the previous snapshot is still served", "err", err, "retry_in", retry, "reasons", why)
			r.mu.Lock()
			r.addLocked(reasons, time.Now())
			r.mu.Unlock()
			continue
		}
		retry, notBefore = 0, time.Time{}
		slog.Info("published snapshot", "snapshot", res.Snapshot, "files", res.Files, "uploaded", res.Uploaded,
			"uploaded_bytes", res.UploadedBytes, "reused", res.Reused, "specs_made", res.Rendered,
			"pruned", res.Pruned, "deleted", res.Deleted, "took", took.Round(time.Millisecond), "reasons", why)
	}
}
