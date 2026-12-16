package poller

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// checkStatuses warns the owner of any variant status of prod the app has no meaning for, once for each
// status ever, so the UI can be taught it (see unistore.KnownStatus). Until then the UI shows the store's
// own word for it. A warning that can't be sent is tried again the next time the status is seen.
func (p *Poller) checkStatuses(ctx context.Context, regionID string, prod *unistore.Product) {
	for _, v := range prod.Variants {
		if unistore.KnownStatus(v.Status) {
			continue
		}
		p.statusMu.Lock()
		if p.warnedStatuses == nil {
			warned, err := p.store.UnknownStatuses(ctx)
			if err != nil {
				p.statusMu.Unlock()
				slog.Error("failed to load unknown statuses", "err", err)
				return
			}
			p.warnedStatuses = warned
		}
		warned := p.warnedStatuses[v.Status]
		p.statusMu.Unlock()
		if warned {
			continue
		}

		slog.Warn("unknown variant status", "status", v.Status, "item", regionID+"/"+prod.Slug, "variant", v.SKU)
		link := ""
		if region, ok := p.cfg.RegionByID(regionID); ok {
			link = fmt.Sprintf("%s/%s/products/%s", region.BaseURL, region.Path, prod.Slug)
		}
		if err := p.notifier.Send(ctx, notify.Message{
			Title: "Restock Radar: unknown status " + v.Status,
			Body: fmt.Sprintf("The %s store gives %s (%s) a status the app doesn't know: %s. The UI shows it as is until it's taught what it means.",
				strings.ToUpper(regionID), prod.Title, v.SKU, v.Status),
			Click:    link,
			Priority: 3,
			Tags:     []string{"warning"},
		}); err != nil {
			slog.Error("failed to send unknown status warning", "status", v.Status, "err", err)
			continue
		}
		p.statusMu.Lock()
		p.warnedStatuses[v.Status] = true
		p.statusMu.Unlock()
		if err := p.store.RecordUnknownStatus(ctx, v.Status, regionID, prod.Slug, time.Now()); err != nil {
			slog.Error("failed to record unknown status", "status", v.Status, "err", err)
		}
	}
}
