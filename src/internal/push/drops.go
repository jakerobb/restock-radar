package push

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/store"
)

// A dropped alert is one a subscriber wanted and won't get. Each is logged
// with what it was and why, and the owner is told how many by ntfy. A device
// that is gone isn't a drop: its subscriber removed it, or the browser did.
//
// The reasons, in the order the owner's notice lists them, are the metric's
// (metrics.PushDrop*).
var dropReasons = []string{metrics.PushDropLate, metrics.PushDropExpired, metrics.PushDropGaveUp, metrics.PushDropRefused}

// The owner's notices are batched. The first waits dropCollect for the rest of
// a burst (a restart's backlog, say), and another follows no sooner than
// dropGap, so a long outage costs the ntfy topic, which restock alerts rely
// on, one message every dropGap rather than one per alert.
const (
	dropCollect = time.Minute
	dropGap     = 30 * time.Minute
	dropRetry   = 5 * time.Minute // after failing to send a notice
)

// drops counts the dropped alerts the owner hasn't been told about.
type drops struct {
	counts   map[string]int
	restocks int
	first    time.Time // of the first not yet told
	next     time.Time // no notice before this
}

func (d *drops) total() int {
	n := 0
	for _, c := range d.counts {
		n += c
	}
	return n
}

func (d *drops) add(reason string, restock bool, now time.Time) {
	if d.counts == nil {
		d.counts = map[string]int{}
	}
	if d.total() == 0 {
		d.first = now
	}
	d.counts[reason]++
	if restock {
		d.restocks++
	}
}

// dropFields are what a dropped alert was: who it was for, what it said and
// which events it was about.
type dropFields struct {
	subscriber string
	target     string // empty for one dropped before it was queued for a device
	payload    Payload
	events     []int64
	eventAt    time.Time
	queuedAt   time.Time
	expiresAt  time.Time
	attempts   int
	extra      []any
	err        error
}

// drop logs one dropped alert and counts it for the owner's notice.
func (s *Service) drop(reason string, f dropFields) {
	attrs := []any{"reason", reason, "kind", f.payload.Kind, "subscriber", f.subscriber}
	if f.target != "" {
		attrs = append(attrs, "target", f.target)
	}
	attrs = append(attrs,
		"title", f.payload.Title, "url", f.payload.URL,
		"region", f.payload.Region, "product", f.payload.Product, "sku", f.payload.SKU,
		"events", f.events, "event_at", f.eventAt, "expires_at", f.expiresAt)
	if !f.queuedAt.IsZero() {
		attrs = append(attrs, "queued_at", f.queuedAt, "attempts", f.attempts)
	}
	attrs = append(attrs, f.extra...)
	if f.err != nil {
		attrs = append(attrs, "err", f.err)
	}
	level := slog.LevelWarn
	if reason == metrics.PushDropRefused {
		level = slog.LevelError // a bug of ours, most likely
	}
	slog.Log(context.Background(), level, "push: dropped an alert", attrs...)
	s.metrics.PushDropped(reason)
	s.drops.add(reason, f.payload.Kind == "restock", s.now())
}

// dropLate drops the alert a subscriber would have had for an event already
// too old to send when it was matched.
func (s *Service) dropLate(e store.Event, c class, link string, tagged bool, subscriber string, subscriptions []string, now time.Time) {
	m := notify.FromEvent(e, link, tagged)
	s.drop(metrics.PushDropLate, dropFields{
		subscriber: subscriber,
		payload: Payload{Kind: kindOf(c), Title: m.Title, URL: m.Click,
			Region: e.Region, Product: e.ProductID, SKU: e.VariantSKU},
		events: []int64{e.ID}, eventAt: e.Timestamp, expiresAt: e.Timestamp.Add(ttlOf(c)),
		extra: []any{"age", now.Sub(e.Timestamp).Round(time.Second).String(), "subscriptions", subscriptions},
	})
}

// dropQueued drops an alert from the outbox.
func (s *Service) dropQueued(reason string, d store.PushDelivery, attempts int, err error) {
	var p Payload
	_ = json.Unmarshal([]byte(d.Payload), &p)
	s.drop(reason, dropFields{
		subscriber: d.Target.Subscriber, target: d.Target.ID, payload: p,
		events: d.Events, eventAt: p.At, queuedAt: d.QueuedAt, expiresAt: d.ExpiresAt,
		attempts: attempts, err: err,
	})
}

// tellOwner sends the owner one ntfy notice of the alerts dropped since the
// last, once the batching allows.
func (s *Service) tellOwner(ctx context.Context) {
	d := &s.drops
	n := d.total()
	now := s.now()
	if n == 0 || s.owner == nil || now.Before(d.first.Add(dropCollect)) || now.Before(d.next) {
		return
	}
	err := s.owner.Send(ctx, d.notice())
	var permanent *notify.PermanentError
	switch {
	case err == nil:
		slog.Info("push: told the owner about dropped alerts", "dropped", n)
	case errors.As(err, &permanent):
		slog.Error("push: ntfy refused the notice of dropped alerts; not sending it again", "dropped", n, "err", err)
	default:
		if ctx.Err() == nil {
			slog.Error("push: failed to tell the owner about dropped alerts; will try again", "dropped", n, "in", dropRetry, "err", err)
			d.next = now.Add(dropRetry)
		}
		return
	}
	*d = drops{next: now.Add(dropGap)}
}

// notice is the owner's ntfy message about the drops counted.
func (d *drops) notice() notify.Message {
	n := d.total()
	var b strings.Builder
	fmt.Fprintf(&b, "Subscribers didn't get %s", count(n, "alert", "alerts"))
	if d.restocks > 0 {
		fmt.Fprintf(&b, ", %d of them restocks", d.restocks)
	}
	b.WriteString(".\n")
	for _, r := range dropReasons {
		c := d.counts[r]
		if c == 0 {
			continue
		}
		was := "were"
		if c == 1 {
			was = "was"
		}
		fmt.Fprintf(&b, "• %d %s %s\n", c, was, dropWhy[r])
	}
	b.WriteString(`Each is in the log as "push: dropped an alert".`)
	m := notify.Message{
		Title: fmt.Sprintf("Restock Radar: %s dropped", count(n, "push alert", "push alerts")),
		Body:  b.String(),
		Tags:  []string{"warning"},
	}
	if d.restocks > 0 {
		m.Priority = 4
	}
	return m
}

var dropWhy = map[string]string{
	metrics.PushDropLate:    "too old to send when matched (the sender was behind or not running)",
	metrics.PushDropExpired: "out of date before sending",
	metrics.PushDropGaveUp:  "still failing to send at expiry",
	metrics.PushDropRefused: "refused by the push service",
}

func count(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}
