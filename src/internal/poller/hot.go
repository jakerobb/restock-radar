package poller

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"math/rand/v2"
	"slices"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// Between cycles, the category pages whose products are likely to come back
// into stock soon are read again every hotEvery, so a restock that lasts only
// minutes is caught. A product is hot when it is out of stock and sold out
// within hotSoldWithin, or its published restock date has come (within
// hotEtaWithin, so a date the store never cleared doesn't keep it hot for ever).
// Restocks cluster soon after a sell-out: in the 30 days to December 3, 2026,
// 77% of US restocks came within a day of the product selling out, and 46%
// within half an hour.
// Only the hotLimit pages with the most hot products are read.
const (
	hotEvery      = time.Minute
	hotSoldWithin = 24 * time.Hour
	hotEtaWithin  = 7 * 24 * time.Hour
	hotLimit      = 10
)

// conditionalFetcher is a Fetcher that can ask for a category page only if it
// changed since it was last read, as unistore.Client can.
type conditionalFetcher interface {
	FetchCategoryIfChanged(ctx context.Context, region config.Region, categoryID string) (*unistore.Category, error)
}

// hotRecord is what a hot read that found its page changed recorded, and when.
type hotRecord struct {
	at       time.Time
	products []string // region/productID
	cats     []string // region/categoryID
}

// cover marks what r recorded as covered, as if the cycle had read it.
func (r *hotRecord) cover(covered, coveredCats map[string]bool) {
	for _, k := range r.products {
		covered[k] = true
	}
	for _, k := range r.cats {
		coveredCats[k] = true
	}
}

// idle waits until the next cycle is due, wait from now, running a hot pass
// every hotEvery meanwhile. Hot passes are skipped while the store is pushing
// back (backoff above 1), and stop once one is blocked, which also holds the
// next cycle off for as long as the store asked. It returns false when ctx ends.
func (p *Poller) idle(ctx context.Context, wait time.Duration, backoff int) bool {
	due := time.Now().Add(wait)
	hot := p.hotEvery > 0 && backoff == 1
	for {
		next, last := due, true
		if hot {
			if at := time.Now().Add(p.hotEvery); at.Before(due) {
				next, last = at, false
			}
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(time.Until(next)):
		}
		if last {
			return true
		}
		if retryAfter, blocked := p.hotPass(ctx); blocked {
			hot = false
			if at := time.Now().Add(retryAfter); at.After(due) {
				due = at
			}
			p.diag.nextCycle(due)
			slog.Warn("store blocked a hot read; none until the next cycle", "retry_after", retryAfter, "next_cycle", due)
		}
		if ctx.Err() != nil {
			return false
		}
	}
}

// hotPass reads the pinned category pages, then the hot ones, at most hotLimit
// of those, asking only for those that changed if the fetcher can. A page the last cycle (or an
// earlier page of this pass) already read within hotEvery is left out. It
// reports whether the store blocked a read, and how long it asked us to wait.
// What a changed page recorded is kept in hotRecorded, so the next cycle can
// leave the page out if it comes within hotEvery.
func (p *Poller) hotPass(ctx context.Context) (retryAfter time.Duration, blocked bool) {
	now := time.Now()
	pinned, err := p.store.PinnedCategories(ctx)
	if err != nil {
		slog.Error("failed to load pinned categories", "err", err)
		return 0, false
	}
	auto, err := p.store.HotCategories(ctx, now.Add(-hotSoldWithin), now.Add(-hotEtaWithin), now, hotLimit)
	if err != nil {
		slog.Error("failed to load hot categories", "err", err)
		return 0, false
	}
	// Pins come first and don't take the automatic pages' places; a page both pinned and hot is read once,
	// which coveredCats sees to.
	hot := make([]store.HotCategory, 0, len(pinned)+len(auto))
	for _, c := range pinned {
		hot = append(hot, store.HotCategory{Region: c.Region, Category: c.Category})
	}
	hot = append(hot, auto...)
	fetch := p.fetcher.FetchCategory
	if cf, ok := p.fetcher.(conditionalFetcher); ok {
		fetch = cf.FetchCategoryIfChanged
	}

	coveredCats := map[string]bool{}
	var read, changed []string
	for _, h := range hot {
		key := h.Region + "/" + h.Category
		region, ok := p.cfg.RegionByID(h.Region)
		if !ok || coveredCats[key] || time.Since(p.lastPolled["cat:"+key]) < p.hotEvery {
			continue
		}
		if len(read) > 0 && !p.sleep(ctx, p.requestGap()) {
			break
		}
		read = append(read, key)
		got, gotCats := map[string]bool{}, map[string]bool{}
		err := p.readCategory(ctx, fetch, region, h.Category, got, gotCats)
		maps.Copy(coveredCats, gotCats)
		var he *unistore.HTTPError
		switch {
		case err == nil:
			changed = append(changed, key)
			r := &hotRecord{at: time.Now(), products: slices.Collect(maps.Keys(got)), cats: slices.Collect(maps.Keys(gotCats))}
			for _, c := range r.cats {
				p.hotRecorded[c] = r
			}
		case errors.As(err, &he) && he.Blocked():
			p.hotPassDone(read, changed)
			return he.RetryAfter, true
		}
	}
	p.hotPassDone(read, changed)
	if len(read) > 0 {
		slog.Debug("hot pass", "read", len(read), "changed", changed)
	}
	return 0, false
}

// hotPassDone records a hot pass, and says the data changed if a page it read had.
func (p *Poller) hotPassDone(read, changed []string) {
	p.diag.hotPassDone(time.Now(), read, changed)
	if len(changed) > 0 {
		p.changed("hot pass")
	}
}

// requestGap is a pause between two requests: RequestDelay, give or take half.
func (p *Poller) requestGap() time.Duration {
	if p.cfg.RequestDelay <= 0 {
		return 0
	}
	return p.cfg.RequestDelay/2 + time.Duration(rand.Int64N(int64(p.cfg.RequestDelay)))
}

// sleep waits d, reporting false if ctx ended first.
func (p *Poller) sleep(ctx context.Context, d time.Duration) bool {
	if d <= 0 {
		return ctx.Err() == nil
	}
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}
