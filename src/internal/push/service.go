package push

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"sync"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/store"
)

// deliverEvery is how often new events are matched and the outbox sent. It
// adds at most this much to a restock alert, on top of the poll that found it.
const deliverEvery = 5 * time.Second

// batch is how many events are matched, and alerts sent, at once.
const batch = 200

// sendConcurrency is how many pushes are in flight at once.
const sendConcurrency = 8

// Retries back off from retryFirst, doubling up to retryMax, until the alert expires.
const (
	retryFirst = 30 * time.Second
	retryMax   = 10 * time.Minute
)

// Pusher sends one push; *Sender is the real one.
type Pusher interface {
	Send(ctx context.Context, p Push) (Outcome, time.Duration, error)
}

// Feed is the subscriber service; *Client is the real one.
type Feed interface {
	Changes(ctx context.Context, since int64) ([]store.PushChange, int64, bool, error)
	Report(ctx context.Context, r store.PushReports) error
}

// Service keeps the copy of subscribers in step with the subscriber service
// and sends them their alerts.
type Service struct {
	store   *store.Store
	feed    Feed
	pusher  Pusher
	metrics *metrics.Metrics
	cfg     config.Push
	regions func(id string) (config.Region, bool)
	now     func() time.Time
	// owner is told about dropped alerts (the ntfy topic); drops counts them
	// until it is, and health keeps what it is told about failures and quiet
	// stretches (health.go). Only the delivery loop touches either.
	owner  notify.Notifier
	drops  drops
	health health
	// ownerAPI acts as the owner's subscriber ID, when push.owner_id is set
	// (owner.go); ownerKey tells that ID's records from another's. Only
	// KeepOwner's loop touches ownerRetryAt.
	ownerAPI     OwnerAPI
	ownerKey     string
	ownerRetryAt time.Time
	// dateRetryAt is when to ask again when the undated watches were made; only Sync's loop touches it.
	dateRetryAt time.Time
}

// New sets up the push sender from cfg, telling owner about alerts it drops.
// It fails on a VAPID key that isn't one.
func New(cfg *config.Config, st *store.Store, m *metrics.Metrics, owner notify.Notifier) (*Service, *VAPID, error) {
	vapid, err := NewVAPID(cfg.Push.VAPIDPrivateKey, cfg.Push.Subject)
	if err != nil {
		return nil, nil, fmt.Errorf("push.vapid_private_key: %w", err)
	}
	m.EnablePush(time.Now())
	client := NewClient(cfg.Push.APIURL, cfg.Push.Token, cfg.UserAgent)
	s := &Service{
		store: st, metrics: m, cfg: cfg.Push, regions: cfg.RegionByID, now: time.Now, owner: owner,
		feed:   client,
		pusher: NewSender(vapid),
	}
	if cfg.Push.OwnerID != "" {
		s.ownerAPI, s.ownerKey = client.AsSubscriber(cfg.Push.OwnerID), ownerFingerprint(cfg.Push.OwnerID)
	}
	return s, vapid, nil
}

// Run syncs and delivers until ctx is cancelled.
func (s *Service) Run(ctx context.Context) {
	if _, _, err := s.store.PushState(ctx); err != nil {
		slog.Error("push: failed to read its state; not sending", "err", err)
		return
	}
	var wg sync.WaitGroup
	wg.Go(func() { every(ctx, s.cfg.SyncInterval, s.Sync) })
	wg.Go(func() { every(ctx, deliverEvery, s.Deliver) })
	if s.ownerAPI != nil {
		wg.Go(func() { every(ctx, ownerEvery, s.KeepOwner) })
	}
	wg.Wait()
}

// every runs f at once and then every d, until ctx is cancelled.
func every(ctx context.Context, d time.Duration, f func(context.Context)) {
	t := time.NewTicker(d)
	defer t.Stop()
	for {
		f(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Sync reads the subscriber service's changes into the copy and sends it
// what it hasn't been told.
func (s *Service) Sync(ctx context.Context) {
	result := metrics.PushSyncOK
	err := s.pull(ctx)
	if errors.Is(err, ErrResync) {
		slog.Warn("push: " + err.Error())
		result = metrics.PushSyncResync
		err = s.resync(ctx)
	}
	if err == nil {
		err = s.dateWatches(ctx)
	}
	if err == nil {
		err = s.report(ctx)
	}
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		result = metrics.PushSyncError
		slog.Error("push: failed to sync with the subscriber service", "err", err)
	}
	s.metrics.PushSync(result, s.now())
}

func (s *Service) pull(ctx context.Context) error {
	since, _, err := s.store.PushState(ctx)
	if err != nil {
		return err
	}
	for {
		changes, next, more, err := s.feed.Changes(ctx, since)
		if err != nil {
			return err
		}
		if len(changes) > 0 || next != since {
			if err := s.store.ApplyPushChanges(ctx, changes, next); err != nil {
				return err
			}
			slog.Debug("push: applied changes", "changes", len(changes), "next", next)
		}
		since = next
		if !more {
			return nil
		}
	}
}

// resync reads the whole feed and makes the copy exactly that.
func (s *Service) resync(ctx context.Context) error {
	targets := map[string]store.PushTarget{}
	subs := map[string]store.PushSubscription{}
	plans := map[string]store.PushPlan{}
	news := map[string]store.PushNewProducts{}
	var since int64
	for {
		changes, next, more, err := s.feed.Changes(ctx, since)
		if err != nil {
			return err
		}
		for _, c := range changes {
			delete(targets, c.ID)
			delete(subs, c.ID)
			delete(plans, c.ID)
			delete(news, c.ID)
			if c.NewProducts != nil {
				news[c.ID] = *c.NewProducts
			}
			if c.Plan != nil {
				plans[c.ID] = *c.Plan
			}
			if c.Target != nil {
				targets[c.ID] = *c.Target
			}
			if c.Subscription != nil {
				subs[c.ID] = *c.Subscription
			}
		}
		since = next
		if !more {
			break
		}
	}
	ts := make([]store.PushTarget, 0, len(targets))
	for _, t := range targets {
		ts = append(ts, t)
	}
	ss := make([]store.PushSubscription, 0, len(subs))
	for _, p := range subs {
		ss = append(ss, p)
	}
	ps := make([]store.PushPlan, 0, len(plans))
	for _, p := range plans {
		ps = append(ps, p)
	}
	ns := make([]store.PushNewProducts, 0, len(news))
	for _, n := range news {
		ns = append(ns, n)
	}
	slog.Info("push: read the subscriber service's copy again", "targets", len(ts), "subscriptions", len(ss), "plans", len(ps), "new_products", len(ns))
	return s.store.ReplacePushCopy(ctx, ts, ss, ps, ns, since)
}

// dateRetry is how long to wait before asking again when watches were made, for
// a subscriber service that doesn't say yet.
const dateRetry = 15 * time.Minute

// dateWatches fills in when watches were made, for those copied before the
// subscriber service said. Only what it serves as changed is otherwise read, so
// this reads the whole feed, for the times alone.
func (s *Service) dateWatches(ctx context.Context) error {
	now := s.now()
	if now.Before(s.dateRetryAt) {
		return nil
	}
	undated, err := s.store.UndatedWatches(ctx)
	if err != nil || !undated {
		return err
	}
	s.dateRetryAt = now.Add(dateRetry)
	created := map[string]time.Time{}
	var since int64
	for more := true; more; {
		var changes []store.PushChange
		if changes, since, more, err = s.feed.Changes(ctx, since); err != nil {
			return err
		}
		for _, c := range changes {
			var at time.Time
			switch {
			case c.Subscription != nil:
				at = c.Subscription.CreatedAt
			case c.Plan != nil:
				at = c.Plan.CreatedAt
			case c.NewProducts != nil:
				at = c.NewProducts.CreatedAt
			}
			if !at.IsZero() {
				created[c.ID] = at
			}
		}
	}
	slog.Info("push: asked the subscriber service when watches were made", "watches", len(created))
	return s.store.DateWatches(ctx, created)
}

func (s *Service) report(ctx context.Context) error {
	for {
		r, err := s.store.PendingPushReports(ctx, MaxReport)
		if err != nil || r.Empty() {
			return err
		}
		if err := s.feed.Report(ctx, r); err != nil {
			return err
		}
		if err := s.store.ClearPushReports(ctx, r); err != nil {
			return err
		}
		if len(r.DeadTargets) < MaxReport && len(r.Used) < MaxReport {
			return nil
		}
	}
}

// Deliver matches new events to subscriptions, releases price alerts whose
// grouping window has closed, removes subscriptions to products the store has
// dropped, sends what is due, and tells the owner about alerts dropped and
// about failures.
func (s *Service) Deliver(ctx context.Context) {
	if err := s.match(ctx); err != nil && ctx.Err() == nil {
		slog.Error("push: failed to match events to subscriptions", "err", err)
		s.failed("matching events to subscriptions", err)
	}
	if err := s.checkNewPlans(ctx); err != nil && ctx.Err() == nil {
		slog.Error("push: failed to check new plan watches", "err", err)
	}
	if err := s.removeDropped(ctx); err != nil && ctx.Err() == nil {
		slog.Error("push: failed to remove subscriptions to dropped products", "err", err)
	}
	if err := s.release(ctx); err != nil && ctx.Err() == nil {
		slog.Error("push: failed to release held price alerts", "err", err)
		s.failed("releasing held price alerts", err)
	}
	if err := s.send(ctx); err != nil && ctx.Err() == nil {
		slog.Error("push: failed to send alerts", "err", err)
		s.failed("sending the outbox", err)
	}
	s.tellOwner(ctx)
	s.tellHealth(ctx)
}

func (s *Service) link(e store.Event) (string, bool) {
	region, ok := s.regions(e.Region)
	if !ok {
		return "", false
	}
	return fmt.Sprintf("%s/%s/products/%s", region.BaseURL, region.Path, e.ProductSlug), true
}

func (s *Service) linkOrEmpty(e store.Event) string {
	l, _ := s.link(e)
	return l
}

func (s *Service) match(ctx context.Context) error {
	_, after, err := s.store.PushState(ctx)
	if err != nil {
		return err
	}
	for {
		events, err := s.store.Events(ctx, "", after, batch)
		if err != nil || len(events) == 0 {
			return err
		}
		// Plans with a line whose status changed, to check once the batch is recorded.
		touched := map[string]bool{}
		now := s.now()
		var msgs []store.PushMessage
		var held []store.PushHeld
		// Alerts for events already too old, dropped once the batch is
		// recorded as matched so a failure doesn't count them twice.
		var late []func()
		// New products, sent as one alert per subscriber once the batch is matched.
		var found newFound
		for _, e := range events {
			after = e.ID
			if e.Kind == store.KindNew {
				if err := s.matchNew(ctx, e, now, &found); err != nil {
					return err
				}
				continue
			}
			c := classify(e)
			link, ok := s.link(e)
			if c == classNone || !ok {
				continue
			}
			tooOld := !now.Before(e.Timestamp.Add(ttlOf(c)))
			subs, err := s.store.PushSubscriptionsFor(ctx, e.ProductID, e.VariantSKU, e.Region)
			if err != nil {
				return err
			}
			plans, err := s.store.PushPlansFor(ctx, e.ProductID, e.VariantSKU, e.Region)
			if err != nil {
				return err
			}
			// One alert per subscriber, however many of their subscriptions match.
			var order []string
			bySub := map[string][]string{}
			// Whether any of those covers more than one region, so the alert says which this is.
			tagged := map[string]bool{}
			for _, p := range subs {
				if !wants(p, e, c) {
					continue
				}
				if _, ok := bySub[p.Subscriber]; !ok {
					order = append(order, p.Subscriber)
				}
				bySub[p.Subscriber] = append(bySub[p.Subscriber], p.ID)
				tagged[p.Subscriber] = tagged[p.Subscriber] || p.Region == ""
			}
			// A plan's line alerts as a subscription to the variant would, and
			// joins the subscriber's one alert for the event.
			for _, p := range plans {
				if c.status() {
					touched[p.ID] = true
				}
				if !wantsLine(p, c) {
					continue
				}
				if _, ok := bySub[p.Subscriber]; !ok {
					order = append(order, p.Subscriber)
				}
				bySub[p.Subscriber] = append(bySub[p.Subscriber], p.ID)
				tagged[p.Subscriber] = tagged[p.Subscriber] || p.MultiRegion
			}
			for _, sub := range order {
				switch {
				case tooOld:
					late = append(late, func() { s.dropLate(e, c, link, tagged[sub], sub, bySub[sub], now) })
				case c.price():
					held = append(held, store.PushHeld{Subscriber: sub, EventID: e.ID, Subscriptions: bySub[sub]})
				default:
					msgs = append(msgs, eventMessage(e, c, link, tagged[sub], sub, bySub[sub]))
				}
			}
		}
		msgs = append(msgs, found.messages(s.linkOrEmpty, now)...)
		if err := s.store.QueuePush(ctx, after, msgs, held, now); err != nil {
			return err
		}
		for _, f := range late {
			f()
		}
		s.dropLateNew(&found, s.linkOrEmpty, now)
		if len(msgs)+len(held) > 0 {
			slog.Info("push: queued alerts", "alerts", len(msgs), "held_price_events", len(held), "through_event", after)
		}
		if err := s.checkPlans(ctx, touched); err != nil {
			return err
		}
		if len(events) < batch {
			return nil
		}
	}
}

func (s *Service) release(ctx context.Context) error {
	now := s.now()
	subscribers, err := s.store.HeldSince(ctx, now.Add(-s.cfg.GroupWindow))
	if err != nil {
		return err
	}
	for _, sub := range subscribers {
		held, err := s.store.Held(ctx, sub)
		if err != nil {
			return err
		}
		// A subscription deleted or paused since the event was held no longer wants it.
		active, err := s.store.ActivePushSubscriptions(ctx, sub)
		if err != nil {
			return err
		}
		ids := make([]int64, len(held))
		wanted := map[int64]bool{}
		var keys []string
		tagged := false // as in match
		seen := map[string]bool{}
		for i, h := range held {
			ids[i] = h.EventID
			for _, k := range h.Subscriptions {
				multiRegion, ok := active[k]
				if !ok {
					continue
				}
				tagged = tagged || multiRegion
				wanted[h.EventID] = true
				if !seen[k] {
					seen[k] = true
					keys = append(keys, k)
				}
			}
		}
		var kept []store.Event
		if len(wanted) > 0 {
			events, err := s.store.EventsByID(ctx, ids)
			if err != nil {
				return err
			}
			for _, e := range events {
				if _, ok := s.link(e); ok && wanted[e.ID] {
					kept = append(kept, e)
				}
			}
		}
		var m *store.PushMessage
		if len(kept) > 0 {
			msg := groupMessage(kept, s.linkOrEmpty, tagged, sub, keys, now)
			m = &msg
		}
		if err := s.store.ReleaseHeld(ctx, sub, ids, m, now); err != nil {
			return err
		}
	}
	return nil
}

// expired marks an alert found past its expiry before it was sent.
const expired Outcome = -1

type sendResult struct {
	d          store.PushDelivery
	outcome    Outcome
	retryAfter time.Duration
	err        error
}

func (s *Service) send(ctx context.Context) error {
	for {
		due, err := s.store.DuePushes(ctx, s.now(), batch)
		if err != nil || len(due) == 0 {
			return err
		}
		results := make([]sendResult, len(due))
		sem := make(chan struct{}, sendConcurrency)
		var wg sync.WaitGroup
		for i, d := range due {
			results[i].d = d
			ttl := d.ExpiresAt.Sub(s.now())
			if ttl <= 0 {
				results[i].outcome = expired
				continue
			}
			wg.Go(func() {
				sem <- struct{}{}
				defer func() { <-sem }()
				r := &results[i]
				r.outcome, r.retryAfter, r.err = s.pusher.Send(ctx, Push{
					Target: d.Target, Payload: []byte(d.Payload), TTL: ttl, Urgency: d.Urgency, Topic: d.Topic,
				})
			})
		}
		wg.Wait()
		if ctx.Err() != nil {
			return nil
		}
		now := s.now()
		for _, r := range results {
			if err := s.settle(ctx, r, now); err != nil {
				return err
			}
		}
		if len(due) < batch {
			return nil
		}
	}
}

// settle records what became of one push.
func (s *Service) settle(ctx context.Context, r sendResult, now time.Time) error {
	d := r.d
	switch r.outcome {
	case Delivered:
		s.metrics.PushDelivery(metrics.PushSent)
		if err := s.store.PushDelivered(ctx, d.ID, d.Target.Subscriber, now); err != nil {
			return err
		}
		s.delivered(now)
		return nil
	case Gone:
		s.metrics.PushDelivery(metrics.PushGone)
		slog.Info("push: device is gone; removing it", "target", d.Target.ID, "err", r.err)
		return s.store.PushTargetGone(ctx, d.Target.ID, now)
	case Retry:
		s.failed("a push to "+host(d.Target.Endpoint), r.err)
		wait := min(retryFirst<<min(d.Attempts, 10), retryMax)
		wait = max(wait, r.retryAfter)
		if !now.Add(wait).Before(d.ExpiresAt) {
			s.metrics.PushDelivery(metrics.PushExpired)
			if err := s.store.PushDrop(ctx, d.ID); err != nil {
				return err
			}
			s.dropQueued(metrics.PushDropGaveUp, d, d.Attempts+1, r.err)
			return nil
		}
		s.metrics.PushDelivery(metrics.PushRetried)
		slog.Warn("push: failed to send an alert; will retry", "target", d.Target.ID, "in", wait, "err", r.err)
		return s.store.PushRetry(ctx, d.ID, now.Add(wait))
	case Rejected:
		s.failed("a push refused by "+host(d.Target.Endpoint), r.err)
		s.metrics.PushDelivery(metrics.PushRejected)
		if err := s.store.PushDrop(ctx, d.ID); err != nil {
			return err
		}
		s.dropQueued(metrics.PushDropRefused, d, d.Attempts+1, r.err)
		return nil
	}
	// Found out of date before it was sent: the sender was behind or off.
	s.metrics.PushDelivery(metrics.PushExpired)
	if err := s.store.PushDrop(ctx, d.ID); err != nil {
		return err
	}
	s.dropQueued(metrics.PushDropExpired, d, d.Attempts, nil)
	return nil
}

// host is the push service an endpoint belongs to, e.g. fcm.googleapis.com, for
// the owner's warnings: the rest of it identifies the device.
func host(endpoint string) string {
	if u, err := url.Parse(endpoint); err == nil && u.Host != "" {
		return u.Host
	}
	return "a push service"
}
