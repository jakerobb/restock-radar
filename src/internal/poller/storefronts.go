package poller

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// How often the store's list of regional stores is checked, and how soon again
// when that didn't fully work.
const (
	storefrontsEvery = 24 * time.Hour
	storefrontsRetry = time.Hour
)

// StorefrontLister is the part of unistore.Client that lists regional stores.
type StorefrontLister interface {
	FetchStorefronts(ctx context.Context, region config.Region) ([]unistore.Storefront, error)
	StorefrontOpen(ctx context.Context, s unistore.Storefront) (bool, error)
}

// SetStorefrontLister turns on watching the store's list of regional stores.
func (p *Poller) SetStorefrontLister(l StorefrontLister) { p.storefronts = l }

// checkStorefronts tells the owner when a regional store joins or leaves the
// store's own list, opens or closes. The first look is silent. It reports
// whether the store blocked us.
func (p *Poller) checkStorefronts(ctx context.Context, pace func() bool, blockedBy func(string, error) bool) (blocked bool) {
	if p.storefronts == nil || time.Now().Before(p.storefrontsAt) {
		return false
	}
	if !pace() {
		return false
	}
	listed, err := p.storefronts.FetchStorefronts(ctx, p.cfg.Regions[0])
	if ctx.Err() != nil {
		return false
	}
	p.storefrontsAt = time.Now().Add(storefrontsRetry)
	if blockedBy("storefronts", err) {
		return true
	}
	if err != nil {
		slog.Error("failed to list regional stores", "err", err)
		return false
	}
	if p.checkStorefrontSource(ctx, len(listed)); len(listed) == 0 {
		return false
	}
	was, err := p.store.Storefronts(ctx)
	if err != nil {
		slog.Error("failed to load regional stores", "err", err)
		return false
	}

	now := map[string]bool{}
	urls := map[string]string{}
	complete := true
	for _, s := range listed {
		if !pace() {
			return false
		}
		urls[s.ID] = s.URL
		open, err := p.storefronts.StorefrontOpen(ctx, s)
		if ctx.Err() != nil {
			return false
		}
		if err != nil {
			// Not a reason to abandon the cycle, even when it looks like a
			// block: this may be a store we don't read, half way to opening. What
			// was known of it stands, and one that is new waits for an answer.
			slog.Warn("couldn't tell whether a regional store is open", "region", s.ID, "err", err)
			complete = false
			if o, ok := was[s.ID]; ok {
				now[s.ID] = o
			} else {
				delete(urls, s.ID)
			}
			continue
		}
		now[s.ID] = open
	}
	if len(was) == 0 && !complete {
		return false // a store missing from the first record would be announced as new
	}

	if changes := p.storefrontChanges(was, now); len(was) > 0 && len(changes) > 0 {
		slog.Info("the store's regional stores changed", "changes", changes)
		m := notify.Message{
			Title:    "Restock Radar: UniFi store regions changed",
			Body:     strings.Join(changes, "\n"),
			Priority: 3,
			Tags:     []string{"globe_with_meridians"},
		}
		if id := onlyChange(was, now); id != "" {
			m.Click = urls[id]
		}
		err := p.notifier.Send(ctx, m)
		var rejected *notify.PermanentError
		if err != nil && !errors.As(err, &rejected) {
			// Left unrecorded, so the next check finds and sends it again.
			slog.Error("failed to send regional store changes; will retry", "err", err)
			return false
		}
		if err != nil {
			slog.Error("regional store changes permanently rejected; giving up on them", "err", err)
		}
	}
	if err := p.store.SetStorefronts(ctx, now, time.Now()); err != nil {
		slog.Error("failed to record regional stores", "err", err)
		return false
	}
	if complete {
		p.storefrontsAt = time.Now().Add(storefrontsEvery)
	}
	return false
}

// storefrontChanges describes, a line each and in order of region, how now
// differs from was: whether each regional store listed is open.
func (p *Poller) storefrontChanges(was, now map[string]bool) []string {
	var out []string
	for _, id := range changedStorefronts(was, now) {
		name := strings.ToUpper(id)
		before, known := was[id]
		open, listed := now[id]
		var line string
		switch {
		case !listed && before:
			line = name + " was open, and is gone from the store's list."
		case !listed:
			line = name + " is gone from the store's list. It wasn't open."
		case !known && open:
			line = name + " is new, and open."
		case !known:
			line = name + " is new to the store's list, but not open yet."
		case open:
			line = name + " has opened."
		default:
			line = name + " has closed: its address no longer leads to its own pages."
		}
		if _, tracked := p.cfg.RegionByID(id); open && !tracked {
			line += " Restock Radar doesn't track it yet."
		}
		out = append(out, line)
	}
	return out
}

// changedStorefronts returns the regions that differ between was and now, sorted.
func changedStorefronts(was, now map[string]bool) []string {
	ids := map[string]bool{}
	for id, open := range now {
		if before, known := was[id]; !known || before != open {
			ids[id] = true
		}
	}
	for id := range was {
		if _, listed := now[id]; !listed {
			ids[id] = true
		}
	}
	return slices.Sorted(maps.Keys(ids))
}

// onlyChange returns the region that changed when just one did, else "".
func onlyChange(was, now map[string]bool) string {
	if ids := changedStorefronts(was, now); len(ids) == 1 {
		return ids[0]
	}
	return ""
}

// checkStorefrontSource alerts once when the store's code lists no regional
// stores, which would otherwise quietly stop changes from being noticed.
func (p *Poller) checkStorefrontSource(ctx context.Context, n int) {
	const key = "storefronts"
	if n > 0 {
		delete(p.sourceAlerted, key)
		return
	}
	slog.Warn("no regional stores found in the JavaScript bundle")
	if p.sourceAlerted[key] {
		return
	}
	p.sourceAlerted[key] = true
	p.sendAlert(ctx, notify.Message{
		Title:    "Restock Radar: can't list store regions",
		Body:     "The store's JavaScript bundle gave no list of regional stores, so new ones won't be noticed.",
		Priority: 3,
		Tags:     []string{"warning"},
	})
}
