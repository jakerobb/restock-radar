package push

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/store"
)

// Plan watches: a subscriber's alerts for a whole plan, the lines of it still
// to buy. A line coming back, or its price dropping, alerts as a subscription
// to that variant would, in the subscriber's one alert for the event (match).
// The whole plan becoming buyable, every line open at once (see open), is
// checked for the plans a change of status touched, once their events are
// matched; it alerts only on the change from not buyable to buyable. A watch
// that is new or changed is checked once with no alert, so it starts from how
// the plan stands, and an edit never alerts.

// status says whether a class is a change of status, which can change whether
// a plan can be bought.
func (c class) status() bool {
	return c == classRestock || c == classSoldOut || c == classOtherStatus
}

// wantsLine says whether a plan watch asks for an event of class c about one
// of its lines: a line coming back, or any drop in its price.
func wantsLine(p store.PushPlanMatch, c class) bool {
	if p.Paused {
		return false
	}
	switch c {
	case classRestock:
		return p.LineBack
	case classPriceDrop:
		return p.LinePriceDrop
	}
	return false
}

// checkNewPlans records how the plans not yet checked stand, without alerting.
func (s *Service) checkNewPlans(ctx context.Context) error {
	ids, err := s.store.UncheckedPushPlans(ctx)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := s.checkPlan(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

// checkPlans checks whether each of these plans can be bought now, alerting
// for those that just became so.
func (s *Service) checkPlans(ctx context.Context, ids map[string]bool) error {
	sorted := make([]string, 0, len(ids))
	for id := range ids {
		sorted = append(sorted, id)
	}
	slices.Sort(sorted)
	for _, id := range sorted {
		if err := s.checkPlan(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) checkPlan(ctx context.Context, id string) error {
	c, ok, err := s.store.CheckPushPlan(ctx, id)
	if err != nil || !ok {
		return err
	}
	if c.Was != nil && *c.Was == c.Buyable {
		return nil
	}
	var m *store.PushMessage
	if c.Was != nil && c.Buyable && c.Wants {
		msg := buyableMessage(c, s.now())
		m = &msg
	}
	return s.store.RecordPushPlan(ctx, id, c.Buyable, m, s.now())
}

// planTopic is the topic of a plan's "can be bought" alert: the next one
// replaces it if it is still undelivered.
func planTopic(id string) string {
	sum := sha256.Sum256([]byte("plan/" + id))
	return "b" + base64.RawURLEncoding.EncodeToString(sum[:16])
}

// buyableMessage is the alert that every line of a plan can be had now.
func buyableMessage(c store.PlanCheck, now time.Time) store.PushMessage {
	things := "item"
	if c.Units != 1 {
		things = "items"
	}
	body := fmt.Sprintf("All %d %s still to buy are in stock or open for pre-order", c.Units, things)
	if c.Units == 1 {
		body = "The 1 item still to buy is in stock or open for pre-order"
	}
	currencies := make([]string, 0, len(c.Totals))
	for cur := range c.Totals {
		currencies = append(currencies, cur)
	}
	slices.Sort(currencies)
	totals := make([]string, len(currencies))
	for i, cur := range currencies {
		totals[i] = notify.Money(c.Totals[cur], cur)
	}
	if len(totals) > 0 {
		body += ", for " + strings.Join(totals, " + ")
	}
	body += "."
	t := planTopic(c.ID)
	return store.PushMessage{
		Subscriber: c.Subscriber,
		Payload: encodePayload(Payload{
			Kind: "plan", Title: c.Name + ": everything is available", Body: body, Tag: t,
			Plan: c.Key, Subscriptions: []string{c.ID}, At: now.UTC(),
		}),
		// Like a restock, it is worth sending only while it is still true.
		Topic: t, Urgency: "high", ExpiresAt: now.Add(restockTTL),
	}
}
