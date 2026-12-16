package push

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"time"
	"unicode/utf8"

	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/store"
)

// class is what an event is to a subscription's events.
type class int

const (
	classNone class = iota
	classRestock
	classSoldOut
	classOtherStatus
	classPriceDrop
	classPriceIncrease
)

const available = "Available"

// classify sorts an event into the events a subscription chooses from. A new
// product is none of them: it can't be subscribed to before it is tracked.
func classify(e store.Event) class {
	// An inferred event was over before we knew of it, so there is nothing to tell anyone.
	if e.Inferred {
		return classNone
	}
	switch e.Kind {
	case store.KindStatus:
		switch {
		case e.NewStatus == available && e.OldStatus != available:
			return classRestock
		case e.OldStatus == available && e.NewStatus != available:
			return classSoldOut
		case e.OldStatus != e.NewStatus:
			return classOtherStatus
		}
	case store.KindPrice:
		oldP, newP := e.TotalOld(), e.TotalNew()
		switch {
		case oldP == nil || newP == nil:
		case *newP < *oldP:
			return classPriceDrop
		case *newP > *oldP:
			return classPriceIncrease
		}
	}
	return classNone
}

func (c class) price() bool { return c == classPriceDrop || c == classPriceIncrease }

// wants says whether a subscription asks for an event of class c. Which
// product, variant and region it names is already matched (store.PushSubscriptionsFor).
func wants(p store.PushSubscription, e store.Event, c class) bool {
	if p.Paused {
		return false
	}
	switch c {
	case classRestock:
		return p.Restock
	case classSoldOut:
		return p.SoldOut
	case classOtherStatus:
		return p.OtherStatus
	case classPriceIncrease:
		return p.PriceIncrease
	case classPriceDrop:
		if !p.PriceDrop {
			return false
		}
		oldP, newP := *e.TotalOld(), *e.TotalNew()
		switch {
		case p.PriceDropPercent != nil:
			return float64(oldP-newP)*100 >= *p.PriceDropPercent*float64(oldP)
		case p.PriceDropBelow != nil:
			return newP <= *p.PriceDropBelow
		}
		return true
	}
	return false
}

// How long an alert is worth sending, from the event. A restock that arrives
// after the item sold out again is worse than none, so a device that is
// offline longer than that doesn't get it; the rest keep for an hour.
const (
	restockTTL = 5 * time.Minute
	otherTTL   = time.Hour
)

func ttlOf(c class) time.Duration {
	if c == classRestock {
		return restockTTL
	}
	return otherTTL
}

// Payload is what the web app's service worker receives in a push.
type Payload struct {
	// V is the payload's version.
	V int `json:"v"`
	// Kind is restock, sold_out, status, price (one price event) or prices
	// (several, grouped).
	Kind  string `json:"kind"`
	Title string `json:"title"`
	Body  string `json:"body"`
	// URL is the product's page on the store, opened when the alert is tapped
	// if it isn't about one product (Region and Slug).
	URL string `json:"url"`
	// Tag is the notification's tag: one replaces another with the same tag.
	Tag string `json:"tag"`
	// Region, Product, Slug and SKU say what the alert is about; empty for a
	// grouped alert. Region and Slug name the web app's page for the product
	// (/p/{region}/{slug}), which is opened when the alert is tapped.
	Region  string `json:"region,omitempty"`
	Product string `json:"product,omitempty"`
	Slug    string `json:"slug,omitempty"`
	SKU     string `json:"sku,omitempty"`
	// Subscriptions are the subscriber's subscriptions it is for, to change or
	// remove them from the alert.
	Subscriptions []string  `json:"subscriptions"`
	At            time.Time `json:"at"`
}

func kindOf(c class) string {
	switch c {
	case classRestock:
		return "restock"
	case classSoldOut:
		return "sold_out"
	case classOtherStatus:
		return "status"
	}
	return "price"
}

// topic collapses alerts about one variant in one region of one sort, at the
// push service and in the outbox: a restock replaces an undelivered restock of
// the same variant, not a price change, and not another color's restock. At
// most 32 characters of the base64url alphabet.
func topic(prefix string, e store.Event) string {
	sum := sha256.Sum256([]byte(e.Region + "/" + e.VariantID))
	return prefix + base64.RawURLEncoding.EncodeToString(sum[:16])
}

// groupedTopic is the topic of a subscriber's grouped price alert: the next
// one replaces it if it is still undelivered.
const groupedTopic = "prices"

// maxBody keeps a payload well inside what one push carries (MaxPayload).
const maxBody = 1500

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	s = s[:n]
	for !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s + "…"
}

// maxSubscriptions is how many of the subscriptions an alert is for its
// payload lists; a grouped alert can be for dozens.
const maxSubscriptions = 20

// encodePayload renders p as JSON that fits in one push, shortening the body
// further if escaping made it too long.
func encodePayload(p Payload) string {
	p.V = 1
	p.Title = truncate(p.Title, 200)
	p.Body = truncate(p.Body, maxBody)
	if len(p.Subscriptions) > maxSubscriptions {
		p.Subscriptions = p.Subscriptions[:maxSubscriptions]
	}
	if p.Subscriptions == nil {
		p.Subscriptions = []string{}
	}
	b, _ := json.Marshal(p)
	for n := 500; len(b) > MaxPayload && n >= 0; n -= 250 {
		p.Body = truncate(p.Body, n)
		b, _ = json.Marshal(p)
	}
	return string(b)
}

// eventMessage is the alert for one event of class c to one subscriber.
func eventMessage(e store.Event, c class, link, subscriber string, subscriptions []string) store.PushMessage {
	m := notify.FromEvent(e, link)
	urgency, prefix := "normal", "s"
	switch {
	case c == classRestock:
		urgency, prefix = "high", "r"
	case c.price():
		prefix = "p"
	}
	t := topic(prefix, e)
	return store.PushMessage{
		Subscriber: subscriber,
		Payload: encodePayload(Payload{
			Kind: kindOf(c), Title: m.Title, Body: m.Body, URL: m.Click, Tag: t,
			Region: e.Region, Product: e.ProductID, Slug: e.ProductSlug, SKU: e.VariantSKU,
			Subscriptions: subscriptions, At: e.Timestamp.UTC(),
		}),
		Topic: t, Urgency: urgency,
		// Its life starts when it happened, so one matched late (after the
		// sender was off, say) isn't sent stale.
		ExpiresAt: e.Timestamp.Add(ttlOf(c)),
		Events:    []int64{e.ID},
	}
}

func ids(events []store.Event) []int64 {
	out := make([]int64, len(events))
	for i, e := range events {
		out[i] = e.ID
	}
	return out
}

// groupMessage is one subscriber's alert for price events held together. If
// they are all one variant's, it is the alert for the latest of them.
func groupMessage(events []store.Event, link func(store.Event) string, subscriber string, subscriptions []string, now time.Time) store.PushMessage {
	variants := map[string]bool{}
	for _, e := range events {
		variants[e.Region+"/"+e.VariantID] = true
	}
	if len(variants) == 1 {
		e := events[len(events)-1]
		m := eventMessage(e, classify(e), link(e), subscriber, subscriptions)
		m.Events = ids(events)
		return m
	}
	m := notify.FromEvents(events, link)
	return store.PushMessage{
		Subscriber: subscriber,
		Payload: encodePayload(Payload{
			Kind: "prices", Title: m.Title, Body: m.Body, URL: m.Click, Tag: groupedTopic,
			Subscriptions: subscriptions, At: now.UTC(),
		}),
		Topic: groupedTopic, Urgency: "normal", ExpiresAt: now.Add(otherTTL),
		Events: ids(events),
	}
}
