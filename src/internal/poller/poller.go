// Package poller periodically fetches each watched product, records changes,
// and sends notifications for them.
package poller

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/techspecs"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

const maxBackoffFactor = 8

// missingRecheck is how long a region's lack of a category page stands before
// we ask for it again. Regions sell different ranges, so one that has no page
// for a category the others have is normal, and not worth a request every cycle.
const missingRecheck = 24 * time.Hour

// detailBatch is how many products a cycle fetches from the product endpoint
// just to fill in what category pages lack (see backfillDetails), and
// detailRecheck how long what it brought stands before the product is fetched
// again: the endpoint is the only source of a product's specification, which
// UniFi revises now and then.
const (
	detailBatch   = 5
	detailRecheck = 7 * 24 * time.Hour
)

// fetchSkipFor is how long a product whose detail fetch or tech specs check
// failed is left out of those, so one bad product can't use up every cycle's
// batch. It is kept in the database, so a restart doesn't end it early.
const fetchSkipFor = 24 * time.Hour

// dropAfter is how long a product's page must keep saying the store has no
// such product, with no read finding it, before it is taken as dropped in that
// region (store.ProductNotFound), and subscriptions to it are removed. A
// discovered product that leaves its category page is read on its own only
// when its details are due (detailRecheck), and then about daily
// (fetchSkipFor), so it is found dropped some days after that.
const dropAfter = 3 * 24 * time.Hour

// techSpecsBatch is how many products a cycle checks for a tech specs page, and
// techSpecsRecheck how long a result stands before the product is checked again
// (UniFi moves these pages around, and some products never have one).
const (
	techSpecsBatch   = 5
	techSpecsRecheck = 7 * 24 * time.Hour
)

// TechSpecs is the part of techspecs.Client the poller needs.
type TechSpecs interface {
	Exists(ctx context.Context, url string) (bool, error)
}

// Fetcher is the part of unistore.Client the poller needs.
type Fetcher interface {
	FetchProduct(ctx context.Context, region config.Region, slug string) (*unistore.Product, error)
	FetchCategory(ctx context.Context, region config.Region, categoryID string) (*unistore.Category, error)
}

type Poller struct {
	cfg      *config.Config
	fetcher  Fetcher
	store    *store.Store
	notifier notify.Notifier
	metrics  *metrics.Metrics

	// failures counts consecutive failed fetches per item; alerted records
	// which items have already raised a "failing" alert. Both are kept in the
	// database too (item_failures) and loaded when Run starts.
	failures map[string]int
	alerted  map[string]bool
	// detailFailed is when each item's backfill fetch last failed; it is
	// skipped for fetchSkipFor after that.
	detailFailed map[string]time.Time
	// techSpecs checks for tech specs pages; nil disables it. techSpecsFailed is
	// detailFailed's counterpart.
	techSpecs       TechSpecs
	techSpecsFailed map[string]time.Time
	// categories lists the store's categories; nil disables looking for new
	// ones. discoverAt is when each region is next due, and sourceAlerted the
	// empty sources already reported.
	categories    CategoryLister
	discoverAt    map[string]time.Time
	sourceAlerted map[string]bool

	// lastPolled is when a request last covered a category page ("cat:region/id")
	// or a product ("item:region/slug"); rolling regions read what has waited
	// longest. missing is when a region was last found to have no page for a
	// category ("region/id"). Both are only used by the poll loop's goroutine,
	// and both start empty after a restart, which only means a region's pages
	// are all treated as equally overdue and read over the next few cycles.
	lastPolled map[string]time.Time
	missing    map[string]time.Time

	lastCycle atomic.Int64 // unix seconds of the last completed cycle

	// hotEvery is how often hot category pages are read between cycles
	// (hotEvery the constant, but tests shorten it); 0 turns that off.
	hotEvery time.Duration
	// hotRecorded is what each page a hot pass found changed covered, keyed
	// "region/categoryID" for every category in its family. The next cycle
	// skips those pages if they were read within hotEvery, then clears it.
	// Only the poll loop's goroutine uses it.
	hotRecorded map[string]*hotRecord

	// retryAfter is the longest wait a blocking response asked for (its
	// Retry-After) in the current cycle, 0 if none did. Only the poll loop's
	// goroutine uses it.
	retryAfter time.Duration

	// diag is what /v1/debug/poller reports. failures and alerted are written
	// under its lock too, so a snapshot sees them whole.
	diag diagState

	// onChange, when set, is told when the stored data may have changed (see
	// SetOnChange).
	onChange func(reason string)

	// warnedStatuses are the variant statuses the owner has been warned the app doesn't know (see
	// checkStatuses), loaded from the database on first use; statusMu guards it.
	statusMu       sync.Mutex
	warnedStatuses map[string]bool
}

func New(cfg *config.Config, f Fetcher, s *store.Store, n notify.Notifier) *Poller {
	return &Poller{
		cfg: cfg, fetcher: f, store: s, notifier: n,
		metrics:  metrics.New(time.Now()),
		failures: make(map[string]int),
		alerted:  make(map[string]bool),
		diag:     newDiagState(time.Now()),

		lastPolled: make(map[string]time.Time),
		missing:    make(map[string]time.Time),

		detailFailed: make(map[string]time.Time),

		discoverAt:    make(map[string]time.Time),
		sourceAlerted: make(map[string]bool),

		techSpecsFailed: make(map[string]time.Time),

		hotEvery:    hotEvery,
		hotRecorded: make(map[string]*hotRecord),
	}
}

// SetTechSpecs turns on checking products for tech specs pages.
func (p *Poller) SetTechSpecs(t TechSpecs) { p.techSpecs = t }

// SetOnChange has f told, with a reason, whenever the stored data may have
// changed: after each cycle, after a hot pass that read a changed page, and
// after a product is added or refreshed. f is called from the poll loop and
// from API requests, so it must be safe for concurrent use and must not block.
// Call it before Run.
func (p *Poller) SetOnChange(f func(reason string)) { p.onChange = f }

func (p *Poller) changed(reason string) {
	if p.onChange != nil {
		p.onChange(reason)
	}
}

// Metrics returns the counters this poller maintains.
func (p *Poller) Metrics() *metrics.Metrics { return p.metrics }

// LastCycle returns when the last poll cycle finished, or the zero time. Once
// Run has started, that includes one a previous run finished.
func (p *Poller) LastCycle() time.Time {
	secs := p.lastCycle.Load()
	if secs == 0 {
		return time.Time{}
	}
	return time.Unix(secs, 0)
}

// Run polls until ctx is cancelled. After the first cycle, each wait is the
// poll interval plus or minus jitter, doubled (up to 8x) while the store is
// blocking or rate limiting us, and never shorter than the store asked for.
// Hot category pages are read every minute during the wait (see idle).
//
// An offline poller (config.Offline) loads its state, so status still says when
// the copied database was last polled, and then waits for ctx without polling.
func (p *Poller) Run(ctx context.Context) {
	p.loadState(ctx)
	if p.cfg.Offline {
		slog.Info("offline: not polling the store")
		<-ctx.Done()
		return
	}
	backoff := 1
	for {
		started := time.Now()
		p.diag.cycleStarted(started)
		blocked := p.cycle(ctx)
		if blocked {
			backoff = min(backoff*2, maxBackoffFactor)
			slog.Warn("store is blocking or rate limiting; backing off", "factor", backoff)
		} else {
			backoff = 1
		}
		done := time.Now()
		p.lastCycle.Store(done.Unix())
		if err := p.store.SaveLastCycle(ctx, done); err != nil && ctx.Err() == nil {
			slog.Error("failed to save when the poll cycle finished", "err", err)
		}
		p.metrics.CycleDone(done)
		p.changed("poll cycle")

		wait := nextWait(p.cfg.PollInterval, backoff, jitter(p.cfg.PollJitter), p.retryAfter)
		if p.retryAfter > 0 {
			slog.Warn("store asked us to wait", "retry_after", p.retryAfter, "next_cycle_in", wait)
		}
		p.diag.cycleDone(time.Now(), time.Since(started), blocked, backoff, wait, p.retryAfter)
		if !p.idle(ctx, wait, backoff) {
			return
		}
	}
}

// loadState reads back when the last cycle finished, and the failures and
// fetch skips, that a previous run recorded. A failure to read them is logged,
// and the poller starts without them.
func (p *Poller) loadState(ctx context.Context) {
	if t, err := p.store.LastCycle(ctx); err != nil {
		slog.Error("failed to load when the last poll cycle finished", "err", err)
	} else if !t.IsZero() {
		p.lastCycle.CompareAndSwap(0, t.Unix())
	}

	failures, err := p.store.ItemFailures(ctx)
	if err != nil {
		slog.Error("failed to load item failures", "err", err)
	}
	p.diag.mu.Lock()
	for _, f := range failures {
		key := f.Region + "/" + f.Slug
		p.failures[key] = f.Consecutive
		if f.Alerted {
			p.alerted[key] = true
		}
		p.diag.lastErr[key] = failureDetail{Error: f.LastError, At: f.LastAt.UTC(), Result: f.LastResult}
	}
	p.metrics.SetItemsFailing(len(p.failures))
	p.diag.mu.Unlock()

	since := time.Now().Add(-fetchSkipFor)
	for kind, m := range map[string]map[string]time.Time{store.SkipDetails: p.detailFailed, store.SkipTechSpecs: p.techSpecsFailed} {
		skips, err := p.store.FetchSkips(ctx, kind, since)
		if err != nil {
			slog.Error("failed to load fetch skips", "kind", kind, "err", err)
			continue
		}
		maps.Copy(m, skips)
	}
	if len(failures) > 0 {
		slog.Info("loaded failing items", "items", len(failures))
	}
}

// skipping says whether a product whose fetch failed at failedAt (zero if it
// didn't) is still being left out.
func skipping(failedAt time.Time, now time.Time) bool {
	return !failedAt.IsZero() && now.Sub(failedAt) < fetchSkipFor
}

// skip records a failed fetch of kind, in memory and in the database.
func (p *Poller) skip(ctx context.Context, m map[string]time.Time, kind, region, slug string) {
	now := time.Now()
	m[region+"/"+slug] = now
	if err := p.store.AddFetchSkip(ctx, kind, region, slug, now); err != nil {
		slog.Error("failed to record fetch skip", "kind", kind, "item", region+"/"+slug, "err", err)
	}
}

// nextWait is the time until the next cycle: the poll interval times the
// backoff factor, plus jitter, but at least what the store asked for.
func nextWait(interval time.Duration, backoff int, jitter, retryAfter time.Duration) time.Duration {
	return max(interval*time.Duration(backoff)+jitter, retryAfter)
}

func jitter(max time.Duration) time.Duration {
	if max <= 0 {
		return 0
	}
	return time.Duration(rand.Int64N(int64(2*max))) - max
}

func itemKey(it store.Item) string { return it.Region + "/" + it.Slug }

// group is a category in a region and the watched products in it. One request
// for its page covers all of them. A group with no items is a mirror: a
// category other regions have, which this one is asked about so that whatever
// it sells there gets discovered.
type group struct {
	region   config.Region
	category string
	items    []store.Item
}

func (g *group) key() string { return "cat:" + g.region.ID + "/" + g.category }

func itemPollKey(it store.Item) string { return "item:" + itemKey(it) }

// withMirrorGroups adds, for every region, a group for each category that some
// region has products in and this one has no group for. The first read of such
// a page adopts what the region sells silently, and later reads announce new
// products, as for any category. Categories a region has no page for are left
// alone until missingRecheck has passed.
func (p *Poller) withMirrorGroups(groups []*group, items []store.Item, now time.Time) []*group {
	have := map[string]bool{}
	for _, g := range groups {
		have[g.region.ID+"/"+g.category] = true
	}
	var categories []string
	for _, it := range items {
		if it.Category != "" && !slices.Contains(categories, it.Category) {
			categories = append(categories, it.Category)
		}
	}
	slices.Sort(categories)
	for _, r := range p.cfg.Regions {
		for _, c := range categories {
			k := r.ID + "/" + c
			if have[k] {
				continue
			}
			if at, ok := p.missing[k]; ok && now.Sub(at) < missingRecheck {
				continue
			}
			groups = append(groups, &group{region: r, category: c})
		}
	}
	return groups
}

// due picks which of a region's keys to read this cycle. A region with no
// poll_every, or one no longer than the poll interval, reads everything. Else
// it reads the share that fits (poll_interval/poll_every of them, at least
// one), taking those that have waited longest, never-read first.
func (p *Poller) due(r config.Region, keys []string) map[string]bool {
	out := make(map[string]bool, len(keys))
	if r.PollEvery <= p.cfg.PollInterval || len(keys) == 0 {
		for _, k := range keys {
			out[k] = true
		}
		return out
	}
	quota := max(1, int((int64(len(keys))*int64(p.cfg.PollInterval)+int64(r.PollEvery)-1)/int64(r.PollEvery)))
	sorted := slices.Clone(keys)
	slices.SortFunc(sorted, func(a, b string) int {
		if c := p.lastPolled[a].Compare(p.lastPolled[b]); c != 0 {
			return c
		}
		return strings.Compare(a, b)
	})
	for _, k := range sorted[:min(quota, len(sorted))] {
		out[k] = true
	}
	slog.Debug("rolling region", "region", r.ID, "reading", min(quota, len(sorted)), "of", len(keys))
	return out
}

// dueGroups keeps the groups its region is due to read.
func (p *Poller) dueGroups(groups []*group) []*group {
	byRegion := map[string][]string{}
	for _, g := range groups {
		byRegion[g.region.ID] = append(byRegion[g.region.ID], g.key())
	}
	chosen := map[string]bool{}
	for _, r := range p.cfg.Regions {
		for k := range p.due(r, byRegion[r.ID]) {
			chosen[k] = true
		}
	}
	return slices.DeleteFunc(slices.Clone(groups), func(g *group) bool { return !chosen[g.key()] })
}

// dueItems keeps the products (those without a category) their region is due to read.
func (p *Poller) dueItems(items []store.Item) []store.Item {
	byRegion := map[string][]string{}
	for _, it := range items {
		byRegion[it.Region] = append(byRegion[it.Region], itemPollKey(it))
	}
	chosen := map[string]bool{}
	for _, r := range p.cfg.Regions {
		for k := range p.due(r, byRegion[r.ID]) {
			chosen[k] = true
		}
	}
	return slices.DeleteFunc(slices.Clone(items), func(it store.Item) bool { return !chosen[itemPollKey(it)] })
}

// cycle refreshes every watched item and reports whether the store blocked us.
// Items whose category is known are refreshed together: one category page lists
// every product in its family, so a single request covers them all. Items
// without a known category, or missing from their category's page, get their
// own request.
func (p *Poller) cycle(ctx context.Context) (blocked bool) {
	p.retryAfter = 0
	p.flush(ctx) // retry anything a previous cycle failed to deliver

	items, err := p.store.Items(ctx)
	if err != nil {
		slog.Error("failed to load watch list", "err", err)
		return false
	}

	var groups []*group
	byKey := map[string]*group{}
	var singles []store.Item
	for _, it := range items {
		region, ok := p.cfg.RegionByID(it.Region)
		if !ok {
			slog.Warn("skipping item from a region no longer in config", "item", itemKey(it))
			continue
		}
		if it.Category == "" {
			singles = append(singles, it)
			continue
		}
		key := it.Region + "/" + it.Category
		g := byKey[key]
		if g == nil {
			g = &group{region: region, category: it.Category}
			byKey[key] = g
			groups = append(groups, g)
		}
		g.items = append(g.items, it)
	}

	recent := p.hotRecorded
	p.hotRecorded = make(map[string]*hotRecord)

	now := time.Now()
	groups = p.withMirrorGroups(groups, items, now)
	groups = p.dueGroups(groups)
	singles = p.dueItems(singles)

	requests := 0
	// pace sleeps between requests, and reports false if we should stop.
	pace := func() bool {
		if requests > 0 && !p.sleep(ctx, p.requestGap()) {
			return false
		}
		requests++
		return ctx.Err() == nil
	}
	blockedBy := func(item string, err error) bool {
		var he *unistore.HTTPError
		if errors.As(err, &he) && he.Blocked() {
			// Hammering a store that's pushing back only makes it worse.
			slog.Warn("blocked by store; abandoning cycle", "item", item, "status", he.Status, "retry_after", he.RetryAfter)
			p.retryAfter = max(p.retryAfter, he.RetryAfter)
			return true
		}
		return false
	}

	covered := map[string]bool{}     // region/productID refreshed by a category page this cycle
	coveredCats := map[string]bool{} // region/categoryID whose page was read this cycle, as part of a family
	isCovered := func(it store.Item) bool { return it.ProductID != "" && covered[it.Region+"/"+it.ProductID] }
	if p.discoverCategories(ctx, items, covered, coveredCats, pace, blockedBy) {
		return true
	}
	for _, g := range groups {
		// A hot pass may have just read and recorded this page.
		if r := recent[g.region.ID+"/"+g.category]; r != nil && time.Since(r.at) < p.hotEvery {
			r.cover(covered, coveredCats)
		}
		// An earlier page may already have listed this group's products, since
		// a page covers the whole family of sibling categories.
		if coveredCats[g.region.ID+"/"+g.category] ||
			(len(g.items) > 0 && !slices.ContainsFunc(g.items, func(it store.Item) bool { return !isCovered(it) })) {
			continue
		}
		if !pace() {
			return false
		}
		if err := p.pollCategory(ctx, g.region, g.category, covered, coveredCats); blockedBy(g.region.ID+"/"+g.category, err) {
			return true
		}
	}

	var fallback []store.Item
	for _, g := range groups {
		for _, it := range g.items {
			if isCovered(it) {
				p.recordSuccess(ctx, it)
			} else if it.Source != store.SourceDiscovered {
				// Discovered products exist only because of a category page, so when
				// the page no longer lists one (or can't be fetched) we don't chase
				// it individually: that could mean hundreds of requests.
				fallback = append(fallback, it)
			}
		}
	}
	fallback = append(fallback, singles...)

	for _, it := range fallback {
		if !pace() {
			return false
		}
		region, _ := p.cfg.RegionByID(it.Region)
		if blockedBy(itemKey(it), p.pollItem(ctx, region, it)) {
			return true
		}
	}

	if p.backfillDetails(ctx, pace, blockedBy) {
		return true
	}
	p.checkTechSpecs(ctx, pace)
	return false
}

// checkTechSpecs looks for the tech specs page of up to techSpecsBatch watched
// products: those never checked, then those checked longest ago, but none
// checked within techSpecsRecheck. A product whose page is missing is recorded
// as having none, so it isn't retried until its turn comes round. A failure
// skips that product for fetchSkipFor, and a block stops the checks for this cycle.
func (p *Poller) checkTechSpecs(ctx context.Context, pace func() bool) {
	if p.techSpecs == nil {
		return
	}
	now := time.Now()
	due, err := p.store.TechSpecsDue(ctx, now.Add(-techSpecsRecheck))
	if err != nil {
		slog.Error("failed to list products due a tech specs check", "err", err)
		return
	}
	done := 0
	for _, c := range due {
		if done >= techSpecsBatch {
			return
		}
		key := c.Region + "/" + c.Slug
		u := techspecs.URL(c.Category, c.Slug)
		if u == "" || skipping(p.techSpecsFailed[key], now) {
			continue
		}
		if !pace() {
			return
		}
		done++
		found, err := p.techSpecs.Exists(ctx, u)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			slog.Warn("tech specs check failed", "item", key, "err", err)
			p.skip(ctx, p.techSpecsFailed, store.SkipTechSpecs, c.Region, c.Slug)
			var he *techspecs.HTTPError
			if errors.As(err, &he) && he.Blocked() {
				slog.Warn("blocked by tech specs site; skipping its checks this cycle", "status", he.Status)
				return
			}
			continue
		}
		if !found {
			u = ""
		}
		if err := p.store.SetTechSpecsURL(ctx, c.Region, c.ProductID, u, now); err != nil {
			slog.Error("failed to record tech specs page", "item", key, "err", err)
			return
		}
	}
}

// backfillDetails fetches up to detailBatch products from the product endpoint:
// those that have never come from it, then those that last did over
// detailRecheck ago. Category pages carry no breadcrumbs or specification, so
// this is the only way a product's group and specs are learned and kept
// current. It reports whether the store blocked us.
func (p *Poller) backfillDetails(ctx context.Context, pace func() bool, blockedBy func(string, error) bool) (blocked bool) {
	now := time.Now()
	todo, err := p.store.DetailsDue(ctx, now.Add(-detailRecheck))
	if err != nil {
		slog.Error("failed to list products due a details fetch", "err", err)
		return false
	}
	done := 0
	for _, it := range todo {
		if done >= detailBatch {
			break
		}
		if skipping(p.detailFailed[itemKey(it)], now) {
			continue
		}
		region, ok := p.cfg.RegionByID(it.Region)
		if !ok {
			continue
		}
		if !pace() {
			return false
		}
		done++
		err := p.pollItem(ctx, region, it)
		if blockedBy(itemKey(it), err) {
			return true
		}
		if err != nil {
			p.skip(ctx, p.detailFailed, store.SkipDetails, it.Region, it.Slug)
		}
	}
	return false
}

// pollCategory refreshes every product on a category page, marking each in
// covered. Products we've never seen start being tracked right away, and are
// announced if the page's category was already known to us, or the region's
// categories (or collections, for a collection's page) have a baseline
// (otherwise we'd announce the whole catalog the first time we looked at it).
func (p *Poller) pollCategory(ctx context.Context, region config.Region, categoryID string, covered, coveredCats map[string]bool) error {
	return p.readCategory(ctx, p.fetcher.FetchCategory, region, categoryID, covered, coveredCats)
}

// readCategory is pollCategory with the fetch to use, which may be a
// conditional one; an unchanged page is returned as unistore.ErrNotModified,
// with nothing recorded.
func (p *Poller) readCategory(ctx context.Context, fetch func(context.Context, config.Region, string) (*unistore.Category, error),
	region config.Region, categoryID string, covered, coveredCats map[string]bool) error {
	cat, err := fetch(ctx, region, categoryID)
	if ctx.Err() == nil {
		p.metrics.Fetch(fetchResult(err), time.Now())
	}
	if errors.Is(err, unistore.ErrNotFound) {
		// The region doesn't sell anything in this category (or has no page for
		// it), or the collection is in a category whose page lists it.
		p.missing[region.ID+"/"+categoryID] = time.Now()
		slog.Info("region has no page for category", "region", region.ID, "category", categoryID, "reason", err)
		return err
	}
	if errors.Is(err, unistore.ErrNotModified) {
		return err
	}
	if err != nil {
		if ctx.Err() == nil {
			slog.Error("category fetch failed", "region", region.ID, "category", categoryID, "err", err)
		}
		return err
	}
	delete(p.missing, region.ID+"/"+categoryID)
	if cat.Skipped > 0 {
		slog.Warn("category page has products with incomplete data; skipping them", "category", categoryID, "skipped", cat.Skipped)
	}

	known, err := p.store.KnownProducts(ctx, region.ID)
	if err != nil {
		slog.Error("failed to load known products", "err", err)
		return err
	}
	seen, err := p.store.SeenCategories(ctx, region.ID)
	if err != nil {
		slog.Error("failed to load seen categories", "err", err)
		return err
	}

	baselined, err := p.baselined(ctx, region.ID, categoryID)
	if err != nil {
		slog.Error("failed to load category baseline", "err", err)
		return err
	}

	now := time.Now()
	for i := range cat.Products {
		prod := &cat.Products[i]
		key := region.ID + "/" + prod.Slug
		if known[prod.ID] {
			events, err := p.store.Apply(ctx, region.ID, prod, now)
			if err != nil {
				slog.Error("failed to record observation", "item", key, "err", err)
				return err
			}
			p.logEvents(key, events)
			p.checkStatuses(ctx, region.ID, prod)
		} else {
			announce := baselined || seen[prod.Category]
			ev, err := p.store.Discover(ctx, region.ID, prod, announce, now)
			if err != nil {
				slog.Error("failed to record new product", "item", key, "err", err)
				return err
			}
			slog.Info("new product", "item", key, "title", prod.Title, "variants", len(prod.Variants), "announced", announce)
			p.checkStatuses(ctx, region.ID, prod)
			if ev != nil {
				p.metrics.Event(ev.Kind)
			}
		}
		covered[region.ID+"/"+prod.ID] = true
	}
	for _, sub := range cat.Subcategories {
		coveredCats[region.ID+"/"+sub] = true
		p.lastPolled["cat:"+region.ID+"/"+sub] = now
	}
	if err := p.store.RecordCategories(ctx, region.ID, cat.Subcategories, baselined, now); err != nil {
		slog.Warn("failed to record ingested categories", "err", err)
	}
	p.flush(ctx)
	return nil
}

func (p *Poller) logEvents(key string, events []store.Event) {
	for _, e := range events {
		p.metrics.Event(e.Kind)
		slog.Info("change detected", "item", key, "kind", e.Kind, "variant", e.VariantSKU,
			"old_status", e.OldStatus, "new_status", e.NewStatus, "at", e.Timestamp, "inferred", e.Inferred,
			"old_restock_eta", e.OldRestockETA, "new_restock_eta", e.NewRestockETA,
			"old_queue_full", e.OldQueueFull, "new_queue_full", e.NewQueueFull,
			"old_launch_date", e.OldLaunchDate, "new_launch_date", e.NewLaunchDate)
	}
}

func (p *Poller) pollItem(ctx context.Context, region config.Region, it store.Item) error {
	key := itemKey(it)
	prod, err := p.fetcher.FetchProduct(ctx, region, it.Slug)
	if ctx.Err() == nil {
		p.metrics.Fetch(fetchResult(err), time.Now())
	}
	if err != nil {
		if ctx.Err() == nil {
			slog.Error("fetch failed", "item", key, "err", err)
			p.recordFailure(ctx, region, it, err)
			if errors.Is(err, unistore.ErrNotFound) && it.ProductID != "" {
				p.notFound(ctx, it)
			}
		}
		return err
	}
	p.recordSuccess(ctx, it)
	p.lastPolled[itemPollKey(it)] = time.Now()
	if prod.SpecsSkipped > 0 {
		slog.Warn("product has malformed specification entries; skipping them", "item", key, "skipped", prod.SpecsSkipped)
	}

	events, err := p.store.Apply(ctx, it.Region, prod, time.Now())
	if err != nil {
		slog.Error("failed to record observation", "item", key, "err", err)
		return err
	}
	if err := p.store.LinkItem(ctx, it.Region, it.Slug, prod.ID); err != nil {
		slog.Warn("failed to link item to product", "item", key, "err", err)
	}
	p.logEvents(key, events)
	p.checkStatuses(ctx, it.Region, prod)
	p.flush(ctx)
	return nil
}

// recordFailure alerts once when an item has failed several times in a row,
// which usually means the store's JSON changed shape or the slug went away.
// notFound records that the store says it has no product at a watched item's
// page, and logs the product being taken as dropped.
func (p *Poller) notFound(ctx context.Context, it store.Item) {
	dropped, err := p.store.ProductNotFound(ctx, it.Region, it.ProductID, dropAfter, time.Now())
	if err != nil {
		slog.Error("failed to record a product not found", "item", itemKey(it), "err", err)
		return
	}
	if dropped {
		slog.Warn("the store has dropped a product", "item", itemKey(it), "product", it.ProductID, "after", dropAfter.String())
	}
}

func (p *Poller) recordFailure(ctx context.Context, region config.Region, it store.Item, err error) {
	key := itemKey(it)
	p.diag.mu.Lock()
	p.failures[key]++
	failures := p.failures[key]
	detail := failureDetail{Error: truncateError(err), At: time.Now().UTC(), Result: fetchResult(err)}
	p.diag.lastErr[key] = detail
	p.metrics.SetItemsFailing(len(p.failures))
	raise := failures >= p.cfg.FailureAlertAfter && !p.alerted[key]
	if raise {
		p.alerted[key] = true
	}
	alerted := p.alerted[key]
	p.diag.mu.Unlock()
	if err := p.store.SaveItemFailure(ctx, store.ItemFailure{
		Region: it.Region, Slug: it.Slug, Consecutive: failures, Alerted: alerted,
		LastError: detail.Error, LastResult: detail.Result, LastAt: detail.At,
	}); err != nil {
		slog.Error("failed to record item failure", "item", key, "err", err)
	}
	if !raise {
		return
	}
	p.sendAlert(ctx, notify.Message{
		Title:    "Restock Radar: can't check " + it.Slug,
		Body:     fmt.Sprintf("%d consecutive failures. Last error: %v", failures, err),
		Priority: 3,
		Tags:     []string{"warning"},
	})
}

func (p *Poller) recordSuccess(ctx context.Context, it store.Item) {
	key := itemKey(it)
	p.diag.mu.Lock()
	_, wasFailing := p.failures[key]
	wasAlerted := p.alerted[key]
	delete(p.failures, key)
	delete(p.alerted, key)
	delete(p.diag.lastErr, key)
	p.metrics.SetItemsFailing(len(p.failures))
	p.diag.mu.Unlock()
	// Most successes follow successes; only a recovery has anything to clear.
	if wasFailing {
		if err := p.store.ClearItemFailure(ctx, it.Region, it.Slug); err != nil {
			slog.Error("failed to clear item failure", "item", key, "err", err)
		}
	}
	if wasAlerted {
		p.sendAlert(ctx, notify.Message{
			Title: "Restock Radar: " + it.Slug + " is being checked again",
			Tags:  []string{"white_check_mark"},
		})
	}
}

// fetchResult classifies a fetch outcome for the fetches_total metric.
func fetchResult(err error) string {
	var he *unistore.HTTPError
	switch {
	case err == nil:
		return metrics.FetchOK
	case errors.Is(err, unistore.ErrNotModified):
		return metrics.FetchUnchanged
	case errors.Is(err, unistore.ErrNotFound):
		return metrics.FetchNotFound
	case errors.Is(err, unistore.ErrSchema):
		return metrics.FetchSchema
	case errors.As(err, &he) && he.Blocked():
		return metrics.FetchBlocked
	default:
		return metrics.FetchError
	}
}

func (p *Poller) sendAlert(ctx context.Context, m notify.Message) {
	if err := p.notifier.Send(ctx, m); err != nil {
		slog.Error("failed to send alert", "title", m.Title, "err", err)
	}
}

// flush delivers pending events in order. An event is marked notified only
// after a successful send, so failures are retried on the next flush.
func (p *Poller) flush(ctx context.Context) {
	if !p.flushCategories(ctx) {
		return
	}
	events, err := p.store.PendingEvents(ctx)
	if err != nil {
		slog.Error("failed to load pending events", "err", err)
		return
	}
	for _, e := range events {
		region, ok := p.cfg.RegionByID(e.Region)
		if !ok {
			// The region was removed from config; nothing to link to or send.
			_ = p.store.MarkNotified(ctx, e.ID, time.Now())
			continue
		}
		link := fmt.Sprintf("%s/%s/products/%s", region.BaseURL, region.Path, e.ProductSlug)
		err := p.notifier.Send(ctx, notify.FromEvent(e, link))
		var rejected *notify.PermanentError
		if errors.As(err, &rejected) {
			// Retrying can't help, and leaving it at the head of the queue
			// would hold up every notification behind it.
			p.metrics.Notification(metrics.NotifyDropped)
			slog.Error("notification permanently rejected; giving up on it", "event", e.ID, "err", err)
			if err := p.store.MarkFailed(ctx, e.ID, time.Now()); err != nil {
				slog.Error("failed to mark event failed", "event", e.ID, "err", err)
				return
			}
			continue
		}
		if err != nil {
			p.metrics.Notification(metrics.NotifyFailed)
			slog.Error("failed to send notification; will retry", "event", e.ID, "err", err)
			return
		}
		p.metrics.Notification(metrics.NotifySent)
		if err := p.store.MarkNotified(ctx, e.ID, time.Now()); err != nil {
			slog.Error("failed to mark event notified", "event", e.ID, "err", err)
			return
		}
	}
}

// AddResult describes the outcome of Add.
type AddResult struct {
	Region string
	Slug   string
	// Title is the product's display name.
	Title string
	// Variants is how many variants the product has.
	Variants int
	// AlreadyTracked is true when the product was already on the watch list.
	AlreadyTracked bool
}

// Add validates input (a slug or a store URL) against the live store and, if
// it names a real product, adds it to the watch list and records its current
// state as the baseline. Errors from parsing and from a missing product are
// safe to show to users; others are not.
func (p *Poller) Add(ctx context.Context, input, regionID string) (*AddResult, error) {
	if p.cfg.Offline {
		return nil, &UserError{offlineMsg}
	}
	region, slug, err := p.cfg.ParseItem(input, regionID)
	if err != nil {
		return nil, &UserError{err.Error()}
	}
	if p.cfg.MaxItems > 0 {
		items, err := p.store.Items(ctx)
		if err != nil {
			return nil, err
		}
		// Discovered products don't count: they come from category pages, not from anyone's choice.
		listed := len(items) - countDiscovered(items)
		if listed >= p.cfg.MaxItems {
			return nil, &UserError{fmt.Sprintf("the watch list is full (%d products); remove one from the config first", p.cfg.MaxItems)}
		}
	}

	prod, err := p.fetcher.FetchProduct(ctx, region, slug)
	if errors.Is(err, unistore.ErrNotFound) {
		return nil, &UserError{fmt.Sprintf("the %s store has no product with slug %q", region.ID, slug)}
	}
	if err != nil {
		return nil, fmt.Errorf("checking the store: %w", err)
	}

	res := &AddResult{Region: region.ID, Slug: prod.Slug, Title: prod.Title, Variants: len(prod.Variants)}
	if known, err := p.store.HasProduct(ctx, region.ID, prod.ID); err != nil {
		return nil, err
	} else if known {
		res.AlreadyTracked = true
		return res, nil
	}

	// Store the canonical slug rather than an alias that needs a redirect.
	now := time.Now()
	if _, err := p.store.AddItem(ctx, region.ID, prod.Slug, store.SourceUI, prod.ID, now); err != nil {
		return nil, err
	}
	if err := p.store.LinkItem(ctx, region.ID, prod.Slug, prod.ID); err != nil {
		return nil, err
	}
	// The baseline is silent, so a brand-new product never alerts on its first sighting.
	if _, err := p.store.Apply(ctx, region.ID, prod, now); err != nil {
		return nil, err
	}
	p.checkStatuses(ctx, region.ID, prod)
	slog.Info("item added", "item", region.ID+"/"+prod.Slug, "variants", len(prod.Variants))
	p.changed("product added")
	return res, nil
}

func countDiscovered(items []store.Item) int {
	n := 0
	for _, it := range items {
		if it.Source == store.SourceDiscovered {
			n++
		}
	}
	return n
}

// offlineMsg is what Add and Refresh say when the server is offline.
const offlineMsg = "this server is offline (a preview, say) and doesn't contact the store"

// UserError is an error whose message is meant to be shown to the user.
type UserError struct{ Msg string }

func (e *UserError) Error() string { return e.Msg }

// ErrNotTracked is returned by Refresh for a product we have no record of.
var ErrNotTracked = errors.New("product is not tracked")

// RefreshResult describes the outcome of Refresh.
type RefreshResult struct {
	Region string
	Slug   string
	Title  string
	// Variants is how many variants the product has.
	Variants int
	// SpecEntries is how many specification entries the store published.
	SpecEntries int
	// SpecsChanged is true when the stored specification differs from what was
	// stored before, so what is derived from it was rebuilt.
	SpecsChanged bool
	// Events is how many changes (price, stock) the fetch turned up; they are
	// announced by the next poll like any other.
	Events int
}

// Refresh fetches one tracked product from the store right now and records what
// it finds, exactly as a poll would: price and stock, its group, and its
// specification (which is re-derived if it changed). It is for when something
// is known to have changed, and nobody should wait for the next scheduled read.
//
// It does not add a product (see Add), does not count toward the consecutive
// failures that raise an alert (a person asked, and sees the error), and
// leaves notifying to the next poll, which keeps one goroutine sending them.
func (p *Poller) Refresh(ctx context.Context, regionID, slug string) (*RefreshResult, error) {
	if p.cfg.Offline {
		return nil, &UserError{offlineMsg}
	}
	region, ok := p.cfg.RegionByID(regionID)
	if !ok {
		return nil, &UserError{fmt.Sprintf("there is no region %q", regionID)}
	}
	ref, err := p.store.ProductBySlug(ctx, region.ID, slug)
	if err != nil {
		return nil, err
	}
	if ref == nil {
		return nil, ErrNotTracked
	}
	before, err := p.store.SpecsHash(ctx, region.ID, ref.ID)
	if err != nil {
		return nil, err
	}

	prod, err := p.fetcher.FetchProduct(ctx, region, ref.Slug)
	if ctx.Err() == nil {
		p.metrics.Fetch(fetchResult(err), time.Now())
	}
	if errors.Is(err, unistore.ErrNotFound) {
		return nil, &UserError{fmt.Sprintf("the %s store no longer has a product with slug %q", region.ID, ref.Slug)}
	}
	if err != nil {
		return nil, fmt.Errorf("fetching from the store: %w", err)
	}
	if prod.ID != ref.ID {
		// A slug that now names a different product; applying it would graft one product's state onto another.
		return nil, &UserError{fmt.Sprintf("the %s store now has a different product at %q; leaving ours as it is", region.ID, ref.Slug)}
	}

	key := region.ID + "/" + ref.Slug
	if prod.SpecsSkipped > 0 {
		slog.Warn("product has malformed specification entries; skipping them", "item", key, "skipped", prod.SpecsSkipped)
	}
	events, err := p.store.Apply(ctx, region.ID, prod, time.Now())
	if err != nil {
		return nil, err
	}
	p.logEvents(key, events)
	p.checkStatuses(ctx, region.ID, prod)
	after, err := p.store.SpecsHash(ctx, region.ID, ref.ID)
	if err != nil {
		return nil, err
	}
	slog.Info("product refreshed on request", "item", key, "spec_entries", len(prod.Specs), "specs_changed", before != after)
	p.changed("product refreshed")
	return &RefreshResult{
		Region: region.ID, Slug: prod.Slug, Title: prod.Title, Variants: len(prod.Variants),
		SpecEntries: len(prod.Specs), SpecsChanged: before != after, Events: len(events),
	}, nil
}
