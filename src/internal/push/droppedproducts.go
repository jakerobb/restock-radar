package push

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"log/slog"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

// Subscriptions to products the store has dropped (store.ProductNotFound) are
// removed: each subscriber is told once, one alert per product however many of
// their subscriptions name it, and the subscriptions are reported to the
// subscriber service, which deletes them. A subscription for one region goes
// when the product is dropped there; one for any region only when every region
// it was tracked in has dropped it.

// droppedTTL is how long the alert saying so is worth sending: it is news for
// longer than a change of stock, and nothing else will say it.
const droppedTTL = 24 * time.Hour

// removeDropped tells subscribers to dropped products and queues their
// subscriptions for deletion.
func (s *Service) removeDropped(ctx context.Context) error {
	dropped, err := s.store.DroppedSubscriptions(ctx)
	if err != nil || len(dropped) == 0 {
		return err
	}
	now := s.now()
	ids := make([]string, len(dropped))
	var msgs []store.PushMessage
	// DroppedSubscriptions orders by subscriber and product, so each alert's
	// subscriptions are a run of the list.
	start := 0
	for i, d := range dropped {
		ids[i] = d.ID
		if next := i + 1; next == len(dropped) || dropped[next].Subscriber != d.Subscriber || dropped[next].Product != d.Product {
			msgs = append(msgs, droppedMessage(dropped[start:next], now))
			start = next
		}
	}
	if err := s.store.RemoveDroppedSubscriptions(ctx, msgs, ids, now); err != nil {
		return err
	}
	slog.Info("push: removing subscriptions to products the store has dropped", "subscriptions", len(ids), "alerts", len(msgs))
	return nil
}

// droppedMessage is the alert telling one subscriber that a product they
// follow is no longer sold, for their subscriptions to it (subs, at least one,
// all one subscriber's and one product's).
func droppedMessage(subs []store.DroppedSubscription, now time.Time) store.PushMessage {
	d := subs[0]
	// Where it is gone from: one store, or every one, if any subscription was for any region.
	where := "The " + strings.ToUpper(d.Region) + " store no longer sells it"
	region := d.Region
	for _, p := range subs {
		if p.Region == "" {
			where, region = "No store sells it any more", ""
			break
		}
	}
	alerts := "your alert for it has been removed"
	if len(subs) > 1 {
		alerts = "your alerts for it have been removed"
	}
	title := d.Title
	if region != "" && region != "us" {
		title = "[" + strings.ToUpper(region) + "] " + title
	}
	keys := make([]string, len(subs))
	for i, p := range subs {
		keys[i] = p.ID
	}
	sum := sha256.Sum256([]byte(d.Product))
	t := "d" + base64.RawURLEncoding.EncodeToString(sum[:16])
	return store.PushMessage{
		Subscriber: d.Subscriber,
		Payload: encodePayload(Payload{
			Kind: "dropped", Title: title + " is no longer sold", Body: where + ", so " + alerts + ".", Tag: t,
			Region: d.ProductRegion, Product: d.Product, Slug: d.Slug,
			// The subscriptions are being deleted, so there's nothing to change from the alert.
			Subscriptions: nil, At: now.UTC(),
		}),
		Topic: t, Urgency: "normal", ExpiresAt: now.Add(droppedTTL),
	}
}
