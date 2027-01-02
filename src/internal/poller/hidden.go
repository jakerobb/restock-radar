package poller

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// hiddenBatch is how many product pages a cycle asks for in search of products
// no category page lists, and hiddenRecheck how long a page that had nothing to
// track stands before it is asked for again. At a cycle every six minutes or so,
// 13 regions' 3,600 pages take about three days.
const (
	hiddenBatch   = 5
	hiddenRecheck = 7 * 24 * time.Hour
)

// maxHidden is how many hidden products are tracked before the search stops.
// Each costs a request whenever its region is read, where a category page
// covers dozens, so a store that stopped listing its products must not turn
// them all into requests of their own. In January 2027 about 300 pages read in
// five regions turned up five.
const maxHidden = 30

// searchHidden asks for the pages of up to hiddenBatch products that a region
// may sell without listing them (store.HiddenDue), and tracks those it finds.
// They are announced as new once the region has been looked through (its
// baseline), unless an earlier look had found the product and left it alone.
//
// One the store keeps off the region's category pages on purpose
// (Product.Unlisted) is left alone, whether or not it is in stock or on the
// home page, and looked at again after hiddenRecheck: nearly all of those are
// old models, some with stock left over. What remains is missing only because
// the region has no page for its category, and is tracked even when sold out.
//
// A region is searched only once its categories and collections have a
// baseline, since until then a product may be untracked just because its
// category's page hasn't been read. It reports whether the store blocked us.
func (p *Poller) searchHidden(ctx context.Context, items []store.Item, pace func() bool, blockedBy func(string, error) bool) (blocked bool) {
	tracked := 0
	for _, it := range items {
		if it.Source == store.SourceHidden && !it.Dropped {
			tracked++
		}
	}
	var regions []string
	baselined := map[string]bool{}
	for _, r := range p.cfg.Regions {
		categories, err1 := p.store.CategoryBaselined(ctx, r.ID)
		collections, err2 := p.store.CollectionBaselined(ctx, r.ID)
		hidden, err3 := p.store.HiddenBaselined(ctx, r.ID)
		if err := errors.Join(err1, err2, err3); err != nil {
			slog.Error("failed to load baselines", "region", r.ID, "err", err)
			return false
		}
		if categories && collections {
			regions = append(regions, r.ID)
			baselined[r.ID] = hidden
		}
	}
	if len(regions) == 0 {
		return false
	}
	now := time.Now()
	due, err := p.store.HiddenDue(ctx, regions, now.Add(-hiddenRecheck))
	if err != nil {
		slog.Error("failed to list products to look for", "err", err)
		return false
	}

	// unchecked are the regions with a page still to be asked for the first time.
	unchecked := map[string]bool{}
	done := 0
	for _, c := range due {
		key := c.Region + "/" + c.Slug
		if skipping(p.hiddenFailed[key], now) {
			continue
		}
		if done >= hiddenBatch {
			if !c.Checked {
				unchecked[c.Region] = true
			}
			continue
		}
		if tracked >= maxHidden {
			p.hiddenFull(ctx)
			return false
		}
		if !pace() {
			return false
		}
		done++
		found, err := p.checkHidden(ctx, c, baselined[c.Region])
		if ctx.Err() != nil {
			return false
		}
		if blockedBy(key, err) {
			return true
		}
		if err != nil {
			slog.Warn("failed to look for a hidden product", "item", key, "err", err)
			p.skip(ctx, p.hiddenFailed, store.SkipHidden, c.Region, c.Slug)
		}
		if found {
			tracked++
		}
	}
	for _, r := range regions {
		if baselined[r] || unchecked[r] {
			continue
		}
		if err := p.store.SetHiddenBaseline(ctx, r, now); err != nil {
			slog.Error("failed to record hidden products baseline", "region", r, "err", err)
			continue
		}
		slog.Info("region looked through for hidden products", "region", r)
	}
	return false
}

// checkHidden asks for one product's page, and reports whether it now tracks
// the product there.
func (p *Poller) checkHidden(ctx context.Context, c store.HiddenCandidate, baselined bool) (found bool, err error) {
	region, _ := p.cfg.RegionByID(c.Region)
	prod, err := p.fetcher.FetchProduct(ctx, region, c.Slug)
	if ctx.Err() == nil {
		p.metrics.Fetch(fetchResult(err), time.Now())
	}
	now := time.Now()
	if errors.Is(err, unistore.ErrNotFound) {
		return false, p.store.RecordHiddenCheck(ctx, c.Region, c.Slug, false, now)
	}
	if err != nil {
		return false, err
	}
	// An old slug leads to the product's current one, which we may well have.
	known, err := p.store.HasProduct(ctx, c.Region, prod.ID)
	if err != nil {
		return false, err
	}
	if !known && !prod.Unlisted(c.Region) && soldIn(prod) {
		announce := baselined && !c.Seen
		ev, err := p.store.DiscoverHidden(ctx, c.Region, prod, announce, now)
		if err != nil {
			return false, err
		}
		found = true
		slog.Info("found a product no category page lists", "item", c.Region+"/"+prod.Slug, "title", prod.Title,
			"linked", c.Linked, "announced", announce)
		p.checkStatuses(ctx, c.Region, prod)
		if ev != nil {
			p.metrics.Event(ev.Kind)
		}
	}
	return found, p.store.RecordHiddenCheck(ctx, c.Region, c.Slug, !known, now)
}

// soldIn says whether the region whose page this is sells any variant, in stock
// or not.
func soldIn(prod *unistore.Product) bool {
	return slices.ContainsFunc(prod.Variants, func(v unistore.Variant) bool {
		return v.Status != unistore.StatusRegionNotAvailable
	})
}

// hiddenFull alerts, once a run, that the search has stopped at maxHidden.
func (p *Poller) hiddenFull(ctx context.Context) {
	if p.hiddenAlerted {
		return
	}
	p.hiddenAlerted = true
	slog.Warn("too many hidden products; not looking for more", "max", maxHidden)
	p.sendAlert(ctx, notify.Message{
		Title:    "Restock Radar: too many hidden products",
		Body:     fmt.Sprintf("%d products that no category page lists are tracked, each with requests of its own, so the search for more has stopped.", maxHidden),
		Priority: 3,
		Tags:     []string{"warning"},
	})
}
