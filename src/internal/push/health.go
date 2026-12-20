package push

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jakerobb/restock-radar/internal/notify"
)

// The owner's ntfy topic hears when push alerts go wrong: when sending them fails, and when none has
// been delivered for a day.
//
// A failure is a push the push service didn't take (one to retry, or one it refused) or a step of
// delivery that failed (matching events, sending the outbox). The first is told at once; after that
// the owner hears again no sooner than failQuiet, with a count of what failed meanwhile, so an outage
// costs a few messages, not one per attempt. Once alerts are delivered with no failure since a
// warning, the owner hears that too.
const (
	failQuiet = 6 * time.Hour
	// quietAfter without a delivered alert warns the owner, and so does every quietAfter after that
	// while it lasts.
	quietAfter  = 24 * time.Hour
	healthRetry = 5 * time.Minute // after failing to send a warning
)

// health is what the owner hasn't been told about failures. Only the delivery loop touches it.
type health struct {
	failed    int       // since the last warning
	since     time.Time // the first of them
	delivered int       // alerts delivered meanwhile
	last      string    // the last failure, for the warning
	warnedAt  time.Time // the last warning
	warned    bool      // a warning went out and no recovery since
	retryAt   time.Time // no warning before this

	// lastDelivered is when an alert was last delivered and quietWarned when the owner was last told
	// none had been, both kept in the store too. quietLoaded says they've been read from it.
	lastDelivered time.Time
	quietWarned   time.Time
	quietLoaded   bool
}

// failed counts one failure: what failed and why.
func (s *Service) failed(what string, err error) {
	h := &s.health
	if h.failed == 0 {
		h.since, h.delivered = s.now(), 0
	}
	h.failed++
	h.last = what
	if err != nil {
		h.last += ": " + err.Error()
	}
}

// delivered notes an alert delivered at now.
func (s *Service) delivered(now time.Time) {
	s.health.delivered++
	s.health.lastDelivered = now
}

// tellHealth warns the owner of failures, or tells them alerts are going out again, as failQuiet allows,
// and warns of a quiet stretch.
func (s *Service) tellHealth(ctx context.Context) {
	if s.owner == nil {
		return
	}
	h := &s.health
	now := s.now()
	if now.Before(h.retryAt) {
		return
	}
	switch {
	case h.failed > 0 && (h.warnedAt.IsZero() || !now.Before(h.warnedAt.Add(failQuiet))):
		if s.warn(ctx, h.failing(), "failing push alerts") {
			*h = health{warnedAt: now, warned: true,
				lastDelivered: h.lastDelivered, quietWarned: h.quietWarned, quietLoaded: h.quietLoaded}
		}
	case h.warned && h.failed == 0 && h.delivered > 0:
		if s.warn(ctx, notify.Message{
			Title: "Restock Radar: push alerts are going out again",
			Body:  fmt.Sprintf("%s delivered with no failure since the last warning.", count(h.delivered, "alert", "alerts")),
			Tags:  []string{"white_check_mark"},
		}, "push recovery") {
			h.warned, h.delivered = false, 0
		}
	}
	s.checkQuiet(ctx, now)
}

// failing is the owner's warning about the failures counted.
func (h *health) failing() notify.Message {
	body := fmt.Sprintf("%s since %s", count(h.failed, "failure", "failures"), h.since.UTC().Format("Jan 2 15:04 MST"))
	if h.delivered > 0 {
		body += fmt.Sprintf(", with %s delivered meanwhile", count(h.delivered, "alert", "alerts"))
	}
	body += ". The last: " + h.last + "\nAlerts are retried until they expire; any dropped are counted separately. " +
		"If this goes on, the next warning comes no sooner than " + failQuiet.String() + " from now."
	return notify.Message{
		Title:    "Restock Radar: push alerts failing",
		Body:     body,
		Priority: 4,
		Tags:     []string{"warning"},
	}
}

// checkQuiet warns the owner when no alert has been delivered for quietAfter, and again every
// quietAfter while that lasts.
func (s *Service) checkQuiet(ctx context.Context, now time.Time) {
	h := &s.health
	if !h.quietLoaded {
		delivered, warned, err := s.store.PushQuiet(ctx)
		if err != nil {
			slog.Error("push: failed to read when an alert was last delivered", "err", err)
			return
		}
		h.lastDelivered, h.quietWarned, h.quietLoaded = delivered, warned, true
		switch {
		case !h.lastDelivered.IsZero():
		case !h.quietWarned.IsZero():
			// None delivered since this was kept, and the owner already warned of it: the stretch began
			// at least quietAfter before.
			h.lastDelivered = h.quietWarned.Add(-quietAfter)
		default:
			// None delivered since this was kept: count from now.
			h.lastDelivered = now
		}
	}
	since := h.lastDelivered
	if h.quietWarned.After(since) {
		since = h.quietWarned
	}
	if now.Sub(since) < quietAfter {
		return
	}
	events, err := s.store.EventsSince(ctx, h.lastDelivered)
	if err != nil {
		slog.Error("push: failed to count events for the quiet warning", "err", err)
		return
	}
	stats, err := s.store.PushStats(ctx)
	if err != nil {
		slog.Error("push: failed to count devices for the quiet warning", "err", err)
		return
	}
	m := notify.Message{
		Title: "Restock Radar: no push alerts for " + humanHours(now.Sub(h.lastDelivered)),
		Body: fmt.Sprintf("None delivered since %s. Meanwhile the radar recorded %s; %s registered for alerts.",
			h.lastDelivered.UTC().Format("Jan 2 15:04 MST"), count(events, "event", "events"), count(stats.Targets, "device is", "devices are")),
		Priority: 3,
		Tags:     []string{"warning"},
	}
	if events == 0 {
		m.Body += " With no events either, check that the poller is running and reaching the store."
	}
	if !s.warn(ctx, m, "quiet push alerts") {
		return
	}
	h.quietWarned = now
	if err := s.store.SetPushQuietWarned(ctx, now); err != nil {
		slog.Error("push: failed to record the quiet warning", "err", err)
	}
}

// warn sends the owner m and reports whether it went. One ntfy refuses outright isn't tried again;
// another failure is, after healthRetry.
func (s *Service) warn(ctx context.Context, m notify.Message, what string) bool {
	err := s.owner.Send(ctx, m)
	var permanent *notify.PermanentError
	switch {
	case err == nil:
		slog.Info("push: told the owner", "about", what)
		return true
	case errors.As(err, &permanent):
		slog.Error("push: ntfy refused the owner's warning; not sending it again", "about", what, "err", err)
		return true
	}
	if ctx.Err() == nil {
		slog.Error("push: failed to warn the owner; will try again", "about", what, "in", healthRetry, "err", err)
		s.health.retryAt = s.now().Add(healthRetry)
	}
	return false
}

// humanHours renders d in whole hours, or days past two of them.
func humanHours(d time.Duration) string {
	if d >= 48*time.Hour {
		return count(int(d/(24*time.Hour)), "day", "days")
	}
	return count(int(d/time.Hour), "hour", "hours")
}
