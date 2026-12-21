package push

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/store"
)

// New-product alerts: a subscriber who turned them on hears of each product
// the radar finds new (a store.KindNew event) in their region, or in any.
// The store lists a product in each region as a new product of its own, so
// for any region a product counts once, where it appeared first
// (store.NewAnywhere).
//
// New products come in bursts (a launch, or a new category and everything in
// it), so those one match pass finds for a subscriber go as one alert, "5 new
// products", at once: unlike price alerts, they aren't held for more.

// newProductTTL is how long a new-product alert is worth sending: a new
// product is news for longer than a change of stock.
const newProductTTL = 6 * time.Hour

// newFound collects the new products one match pass finds for each
// subscriber, in the order they were found.
type newFound struct {
	order  []string
	events map[string][]store.Event
	late   map[string][]store.Event
	// watch is each subscriber's new-product alerts' id.
	watch map[string]string
	// tagged is whether they are for any region, so the alert says which.
	tagged map[string]bool
}

func (f *newFound) add(n store.PushNewProducts, e store.Event, tooOld bool) {
	if f.watch == nil {
		f.events, f.late = map[string][]store.Event{}, map[string][]store.Event{}
		f.watch, f.tagged = map[string]string{}, map[string]bool{}
	}
	if _, ok := f.watch[n.Subscriber]; !ok {
		f.order = append(f.order, n.Subscriber)
		f.watch[n.Subscriber], f.tagged[n.Subscriber] = n.ID, n.Region == ""
	}
	if tooOld {
		f.late[n.Subscriber] = append(f.late[n.Subscriber], e)
		return
	}
	f.events[n.Subscriber] = append(f.events[n.Subscriber], e)
}

// matchNew adds a new-product event to what the pass found for each
// subscriber who wants it.
func (s *Service) matchNew(ctx context.Context, e store.Event, now time.Time, found *newFound) error {
	if _, ok := s.link(e); !ok {
		return nil
	}
	watches, err := s.store.PushNewProductsFor(ctx, e.Region)
	if err != nil {
		return err
	}
	tooOld := !now.Before(e.Timestamp.Add(newProductTTL))
	var anywhere *bool
	for _, n := range watches {
		if n.Region == "" {
			if anywhere == nil {
				first, err := s.store.NewAnywhere(ctx, e)
				if err != nil {
					return err
				}
				anywhere = &first
			}
			if !*anywhere {
				continue
			}
		}
		found.add(n, e, tooOld)
	}
	return nil
}

// messages are the alerts for what the pass found: one per subscriber.
func (f *newFound) messages(link func(store.Event) string, now time.Time) []store.PushMessage {
	var out []store.PushMessage
	for _, sub := range f.order {
		if events := f.events[sub]; len(events) > 0 {
			out = append(out, newProductMessage(events, link, f.tagged[sub], sub, f.watch[sub], now))
		}
	}
	return out
}

// newProductTopic collapses alerts about the same new products: one product
// in one region, or one set of them.
func newProductTopic(events []store.Event) string {
	keys := make([]string, len(events))
	for i, e := range events {
		keys[i] = e.Region + "/" + e.ProductID
	}
	sum := sha256.Sum256([]byte(strings.Join(keys, ",")))
	return "n" + base64.RawURLEncoding.EncodeToString(sum[:16])
}

// newProductMessage is one subscriber's alert for the new products a match
// pass found for them (at least one). One opens its page in the web app; more
// open the web app's list of products, where new ones are first.
func newProductMessage(events []store.Event, link func(store.Event) string, tagged bool, subscriber, watch string, now time.Time) store.PushMessage {
	m := notify.FromNewProducts(events, link, tagged)
	t := newProductTopic(events)
	p := Payload{Kind: "new_products", Title: m.Title, Body: m.Body, URL: "/", Tag: t, Subscriptions: []string{watch}, At: now.UTC()}
	expires := events[0].Timestamp
	if len(events) == 1 {
		e := events[0]
		p.Kind, p.URL, p.At = "new_product", m.Click, e.Timestamp.UTC()
		p.Region, p.Product, p.Slug = e.Region, e.ProductID, e.ProductSlug
	}
	for _, e := range events {
		if e.Timestamp.Before(expires) {
			expires = e.Timestamp
		}
	}
	return store.PushMessage{
		Subscriber: subscriber, Payload: encodePayload(p),
		Topic: t, Urgency: "normal",
		// Its life starts when the first of them was found.
		ExpiresAt: expires.Add(newProductTTL),
		Events:    ids(events),
	}
}

// dropLateNew drops the alerts subscribers would have had for new products
// already too old to send when they were matched.
func (s *Service) dropLateNew(f *newFound, link func(store.Event) string, now time.Time) {
	for _, sub := range f.order {
		for _, e := range f.late[sub] {
			m := notify.FromEvent(e, link(e), f.tagged[sub])
			s.drop(metrics.PushDropLate, dropFields{
				subscriber: sub,
				payload: Payload{Kind: "new_product", Title: m.Title, URL: m.Click,
					Region: e.Region, Product: e.ProductID},
				events: []int64{e.ID}, eventAt: e.Timestamp, expiresAt: e.Timestamp.Add(newProductTTL),
				extra: []any{"age", now.Sub(e.Timestamp).Round(time.Second).String(), "subscriptions", []string{f.watch[sub]}},
			})
		}
	}
}
