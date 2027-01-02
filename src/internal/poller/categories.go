package poller

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/category"
	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// How often a region is asked what categories it has, and how soon again when
// that didn't fully work.
const (
	categoryDiscoveryEvery = 24 * time.Hour
	categoryDiscoveryRetry = time.Hour
)

// CategoryLister is the part of unistore.Client that lists categories.
type CategoryLister interface {
	FetchCategoryIDs(ctx context.Context, region config.Region) (unistore.CategoryIDs, error)
}

// SetCategoryLister turns on looking for categories we don't watch.
func (p *Poller) SetCategoryLister(l CategoryLister) { p.categories = l }

// discoverCategories reads, for each region due, the pages of the categories and
// collections the store mentions that we have never read or hold no product of.
// What is on them is tracked from then on like any category page's. It reports
// whether the store blocked us.
func (p *Poller) discoverCategories(ctx context.Context, items []store.Item, covered, coveredCats map[string]bool,
	pace func() bool, blockedBy func(string, error) bool) (blocked bool) {
	if p.categories == nil {
		return false
	}
	held := map[string]bool{}
	for _, it := range items {
		held[it.Region+"/"+it.Category] = true
	}
	for _, region := range p.cfg.Regions {
		if time.Now().Before(p.discoverAt[region.ID]) {
			continue
		}
		if !pace() {
			return false
		}
		ids, err := p.categories.FetchCategoryIDs(ctx, region)
		if ctx.Err() != nil {
			return false
		}
		p.discoverAt[region.ID] = time.Now().Add(categoryDiscoveryRetry)
		if blockedBy(region.ID+"/categories", err) {
			return true
		}
		if err != nil {
			slog.Error("failed to list categories", "region", region.ID, "err", err)
			continue
		}
		p.checkCategorySources(ctx, region.ID, ids)

		if len(ids.Products) == 0 {
			slog.Warn("the home page links to no products", "region", region.ID)
		} else if err := p.store.SetHomeLinks(ctx, region.ID, ids.Products); err != nil {
			slog.Error("failed to record the home page's products", "region", region.ID, "err", err)
		}

		seen, err := p.store.SeenCategories(ctx, region.ID)
		if err != nil {
			slog.Error("failed to load seen categories", "err", err)
			continue
		}
		// A home page doesn't link every collection its region sells (Taiwan's
		// sells apparel without a link to it), so those other regions have read
		// are asked about too. Reading them before the region's collections have
		// a baseline adopts them silently, where finding them later would
		// announce them as new.
		elsewhere, err := p.store.SeenCollections(ctx)
		if err != nil {
			slog.Error("failed to load seen collections", "err", err)
			continue
		}
		all := slices.Concat(ids.Listed, ids.Linked, ids.Collections, elsewhere)
		// Parents ("all-...") go last: reading a leaf covers its whole family.
		slices.SortFunc(all, func(a, b string) int {
			if x, y := strings.HasPrefix(a, "all-"), strings.HasPrefix(b, "all-"); x != y {
				if x {
					return 1
				}
				return -1
			}
			return strings.Compare(a, b)
		})
		complete := len(ids.Listed) > 0 && len(ids.Linked) > 0
		for _, id := range slices.Compact(all) {
			k := region.ID + "/" + id
			if coveredCats[k] || (seen[id] && held[k]) {
				continue
			}
			if at, ok := p.missing[k]; ok && time.Since(at) < missingRecheck {
				continue
			}
			if !pace() {
				return false
			}
			err := p.pollCategory(ctx, region, id, covered, coveredCats)
			if blockedBy(k, err) {
				return true
			}
			if err != nil && !errors.Is(err, unistore.ErrNotFound) {
				complete = false
			}
		}
		if !complete || ctx.Err() != nil {
			continue
		}
		if err := p.store.SetCategoryBaseline(ctx, region.ID, time.Now()); err != nil {
			slog.Error("failed to record category baseline", "region", region.ID, "err", err)
			continue
		}
		if err := p.store.SetCollectionBaseline(ctx, region.ID, time.Now()); err != nil {
			slog.Error("failed to record collection baseline", "region", region.ID, "err", err)
			continue
		}
		p.discoverAt[region.ID] = time.Now().Add(categoryDiscoveryEvery)
	}
	return false
}

// checkCategorySources alerts once when a source of category ids comes up empty,
// which would otherwise quietly stop new categories from being found.
func (p *Poller) checkCategorySources(ctx context.Context, region string, ids unistore.CategoryIDs) {
	for _, source := range []struct {
		name string
		n    int
	}{{"home page links", len(ids.Linked)}, {"JavaScript bundle", len(ids.Listed)}} {
		key := region + "/" + source.name
		if source.n > 0 {
			delete(p.sourceAlerted, key)
			continue
		}
		slog.Warn("no category ids found", "region", region, "source", source.name)
		if p.sourceAlerted[key] {
			continue
		}
		p.sourceAlerted[key] = true
		p.sendAlert(ctx, notify.Message{
			Title:    "Restock Radar: can't list categories",
			Body:     fmt.Sprintf("The %s store's %s gave no category ids.", strings.ToUpper(region), source.name),
			Priority: 3,
			Tags:     []string{"warning"},
		})
	}
}

// flush sends the owner the announcements of new store categories still
// waiting, in order, stopping at one that can't be sent yet. Product events
// reach people as push alerts (package push), not here.
func (p *Poller) flush(ctx context.Context) {
	notices, err := p.store.PendingCategoryNotices(ctx)
	if err != nil {
		slog.Error("failed to load pending category notices", "err", err)
		return
	}
	for _, n := range notices {
		if region, ok := p.cfg.RegionByID(n.Region); ok {
			link := fmt.Sprintf("%s/%s/%s", region.BaseURL, region.Path, category.PagePath(n.IDs[0]))
			err := p.notifier.Send(ctx, notify.FromCategory(n, link, len(p.cfg.Regions) > 1))
			var rejected *notify.PermanentError
			switch {
			case errors.As(err, &rejected):
				p.metrics.Notification(metrics.NotifyDropped)
				slog.Error("category notification permanently rejected; giving up on it", "categories", n.IDs, "err", err)
			case err != nil:
				p.metrics.Notification(metrics.NotifyFailed)
				slog.Error("failed to send category notification; will retry", "categories", n.IDs, "err", err)
				return
			default:
				p.metrics.Notification(metrics.NotifySent)
			}
		}
		if err := p.store.ClearCategoryNotice(ctx, n); err != nil {
			slog.Error("failed to mark category notice sent", "categories", n.IDs, "err", err)
			return
		}
	}
}

// baselined reports whether the region's pages of id's kind have all been
// recorded once, so that one we haven't seen since is new to the store.
// Categories and collections have a baseline each.
func (p *Poller) baselined(ctx context.Context, region, id string) (bool, error) {
	if _, ok := category.CollectionSlug(id); ok {
		return p.store.CollectionBaselined(ctx, region)
	}
	return p.store.CategoryBaselined(ctx, region)
}
