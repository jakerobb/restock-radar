// Package notify renders events as notifications (push alerts reuse the
// wording) and sends the owner's messages to ntfy through Notifier.
package notify

import (
	"context"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// Message is a delivery-agnostic notification.
type Message struct {
	Title string
	Body  string
	// Click is a URL opened when the notification is tapped. Always a product
	// page, never a cart action.
	Click string
	// Priority is 1 (min) to 5 (max); 0 means the default.
	Priority int
	// Tags are ntfy emoji shortcodes (e.g. "white_check_mark").
	Tags []string
}

// PermanentError means retrying the same message can't succeed because the
// server rejected it (a 4xx other than 401, 403, 408 and 429). Callers should give up on
// that message instead of retrying it forever.
type PermanentError struct{ Err error }

func (e *PermanentError) Error() string { return e.Err.Error() }
func (e *PermanentError) Unwrap() error { return e.Err }

type Notifier interface {
	Send(ctx context.Context, m Message) error
}

// minorUnits is how many decimal places a currency's amounts have, for the
// currencies the store sells in. The store sends yen in whole yen, not in hundredths.
func minorUnits(currency string) int {
	if currency == "JPY" {
		return 0
	}
	return 2
}

// Money formats an amount in a currency's minor units, as alerts show prices.
func Money(cents int64, currency string) string { return money(&cents, currency) }

func money(cents *int64, currency string) string {
	if cents == nil {
		return "n/a"
	}
	digits := minorUnits(currency)
	amount := float64(*cents) / math.Pow10(digits)
	sym := map[string]string{"USD": "$", "CAD": "CA$", "GBP": "£", "EUR": "€", "AUD": "A$", "JPY": "¥", "BRL": "R$", "SGD": "S$", "TWD": "NT$", "INR": "₹", "CNY": "CN¥", "MXN": "MX$", "ZAR": "R"}[currency]
	if sym == "" {
		return fmt.Sprintf("%.*f %s", digits, amount, currency)
	}
	return fmt.Sprintf("%s%.*f", sym, digits, amount)
}

// regionTag labels what a notification is about with its store, "[EU] ", when
// tagged: when whoever it is for hears of more than one region. Every region is
// labelled alike, the US included.
func regionTag(region string, tagged bool) string {
	if region == "" || !tagged {
		return ""
	}
	return "[" + strings.ToUpper(region) + "] "
}

func name(e store.Event, tagged bool) string {
	n := regionTag(e.Region, tagged) + e.ProductTitle
	if e.VariantTitle != "" && !strings.EqualFold(e.VariantTitle, "default") {
		n += " (" + e.VariantTitle + ")"
	}
	return n
}

// humanStatus turns a store status like "SoldOut" into "sold out".
func humanStatus(s string) string {
	switch s {
	case unistore.StatusPreOrderRegister:
		return "available for pre-order"
	case unistore.StatusRegionNotAvailable:
		return "sold only through distributors"
	}
	var b strings.Builder
	for i, r := range s {
		if i > 0 && unicode.IsUpper(r) {
			b.WriteByte(' ')
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}

func plural(n int, unit string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", unit)
	}
	return fmt.Sprintf("%d %ss", n, unit)
}

// humanDuration renders d coarsely: minutes under an hour, hours under two
// days, days beyond that.
func humanDuration(d time.Duration) string {
	switch {
	case d < time.Minute:
		return "less than a minute"
	case d < time.Hour:
		return plural(int(d/time.Minute), "minute")
	case d < 48*time.Hour:
		return plural(int(d/time.Hour), "hour")
	default:
		return plural(int(d/(24*time.Hour)), "day")
	}
}

// previousState says what the variant was before the event, e.g. "Was sold out
// for 22 hours." It is "at least" when we only know since we started watching.
func previousState(e store.Event) string {
	state := humanStatus(e.OldStatus)
	if e.PreviousStateSince.IsZero() || e.Timestamp.Before(e.PreviousStateSince) {
		return fmt.Sprintf("Was %s.", state)
	}
	atLeast := ""
	if e.PreviousStateSinceFirstSeen {
		atLeast = "at least "
	}
	return fmt.Sprintf("Was %s for %s%s.", state, atLeast, humanDuration(e.Timestamp.Sub(e.PreviousStateSince)))
}

// priceChange describes the new price, including surcharges, relative to the
// old one. It returns "" when there is no new price, or when the price is
// unchanged and always is false.
func priceChange(e store.Event, always bool) string {
	oldP, newP := e.TotalOld(), e.TotalNew()
	if newP == nil {
		return ""
	}
	now := money(newP, e.Currency)
	switch {
	case oldP == nil:
		return fmt.Sprintf("Now %s.", now)
	case *newP > *oldP:
		return fmt.Sprintf("Price increased to %s.", now)
	case *newP < *oldP:
		return fmt.Sprintf("Price decreased to %s.", now)
	case always:
		return fmt.Sprintf("Still %s.", now)
	}
	return ""
}

// statusBody says all there is to say of the stock, then the price.
func statusBody(e store.Event, alwaysPrice bool) string {
	return joinSentences(previousState(e), e.Context, priceChange(e, alwaysPrice))
}

// joinSentences puts a space between those that aren't empty.
func joinSentences(parts ...string) string {
	return strings.Join(slices.DeleteFunc(parts, func(s string) bool { return s == "" }), " ")
}

// newProductBody says whether the new product can be bought and what it costs,
// e.g. "In stock, $199.00." Events carry only one variant, so a product with
// several gets a count instead of a price that might not represent it.
func newProductBody(e store.Event) string {
	if e.VariantCount > 1 {
		return plural(e.VariantCount, "variant") + "."
	}
	status := humanStatus(e.NewStatus)
	if e.NewStatus == "Available" {
		status = "in stock"
	}
	body := strings.ToUpper(status[:1]) + status[1:]
	if p := e.TotalNew(); p != nil {
		body += ", " + money(p, e.Currency)
	}
	return body + "."
}

// storeDate is how the store writes a restock or launch date: a day, or
// sometimes something looser ("Q1"), which is shown as it is.
const storeDate = "2006-01-02"

// humanDate renders a store date as "Dec 2, 2026", or as given if it isn't a day.
func humanDate(s string) string {
	if t, err := time.Parse(storeDate, s); err == nil {
		return t.Format("Jan 2, 2006")
	}
	return s
}

// dateEvent is the title and body for a restock or launch date set or moved
// (one cleared isn't alerted on): "U7 Pro: restock pushed back to Jan 9, 2027",
// "Was Dec 2, 2026."
func dateEvent(e store.Event, tagged bool) (string, string) {
	what, oldD, newD := "restock", e.OldRestockETA, e.NewRestockETA
	if e.Kind == store.KindPreOrderLaunch {
		what, oldD, newD = "launch", e.OldLaunchDate, e.NewLaunchDate
	}
	title := name(e, tagged) + ": " + what
	if oldD == "" {
		return title + " expected " + humanDate(newD), ""
	}
	oldT, errOld := time.Parse(storeDate, oldD)
	newT, errNew := time.Parse(storeDate, newD)
	switch {
	case errOld != nil || errNew != nil:
		title += " date changed to "
	case newT.After(oldT):
		title += " pushed back to "
	default:
		title += " moved up to "
	}
	return title + humanDate(newD), "Was " + humanDate(oldD) + "."
}

// preOrderTitle is the title, priority and tags for a variant now taking pre-orders, or whose pre-order
// line filled up or made room again: like a restock when one can be had, like a sell-out when not.
func preOrderTitle(name string, e store.Event) (string, int, []string) {
	switch {
	case e.NewQueueFull:
		return name + ": pre-orders are full", 0, []string{"x"}
	case e.Kind == store.KindPreOrderQueue:
		return name + ": pre-orders reopened", 4, []string{"ticket"}
	}
	return name + " is available for pre-order", 4, []string{"ticket"}
}

// FromEvent renders an event. storeURL is the product page for the event's
// region; tagged labels the product with that region (see regionTag).
func FromEvent(e store.Event, storeURL string, tagged bool) Message {
	m := Message{Click: storeURL}
	switch e.Kind {
	case store.KindStatus:
		m.Title = name(e, tagged)
		switch e.NewStatus {
		case "Available":
			m.Title += " is in stock"
			m.Body = statusBody(e, true)
			m.Priority = 4
			m.Tags = []string{"white_check_mark"}
		case "SoldOut":
			m.Title += " is sold out"
			m.Body = statusBody(e, false)
			m.Tags = []string{"x"}
		case unistore.StatusPreOrderRegister:
			m.Title, m.Priority, m.Tags = preOrderTitle(m.Title, e)
			m.Body = statusBody(e, true)
		case unistore.StatusRegionNotAvailable:
			m.Title += " is sold only through distributors"
			m.Body = statusBody(e, false)
			m.Tags = []string{"x"}
		default:
			m.Title += " status: " + e.NewStatus
			m.Body = statusBody(e, false)
			m.Tags = []string{"eyes"}
		}
	case store.KindPreOrderQueue:
		m.Title, m.Priority, m.Tags = preOrderTitle(name(e, tagged), e)
		if p := e.TotalNew(); p != nil {
			m.Body = money(p, e.Currency) + "."
		}
	case store.KindNew:
		m.Title = "New product! " + regionTag(e.Region, tagged) + e.ProductTitle
		m.Body = newProductBody(e)
		m.Tags = []string{"new"}
	case store.KindRestockETA, store.KindPreOrderLaunch:
		m.Title, m.Body = dateEvent(e, tagged)
		m.Tags = []string{"calendar"}
	case store.KindPrice:
		m.Title, m.Body = priceEvent(e, tagged)
		m.Tags = []string{"moneybag"}
		if oldP, newP := e.TotalOld(), e.TotalNew(); oldP != nil && newP != nil && *newP < *oldP {
			m.Tags = []string{"chart_with_downwards_trend"}
		}
	}
	if e.Kind != store.KindStatus { // whose body has it already, before the price
		m.Body = joinSentences(m.Body, e.Context)
	}
	return m
}

// surchargeName renders a surcharge type the way the store names it, e.g.
// "Memory" -> "memory surcharge".
func surchargeName(t string) string { return strings.ToLower(t) + " surcharge" }

// diffTypes returns the surcharge types in b but not in a.
func diffTypes(a, b []string) []string {
	var out []string
	for _, t := range b {
		if !slices.Contains(a, t) {
			out = append(out, t)
		}
	}
	return out
}

// surchargeAmount is the total less the base price: what the surcharges come to.
func surchargeAmount(base, total *int64) *int64 {
	if base == nil || total == nil {
		return nil
	}
	d := *total - *base
	return &d
}

// onSale reports whether a price is a sale price: we know a regular price and
// it is higher. No regular price, or one at or below the price, is not a sale.
func onSale(price, regular *int64) bool {
	return price != nil && regular != nil && *regular > *price
}

// direction says whether a value went up or down, as "increased" or
// "decreased". It is "changed" when either side is unknown or they are equal
// (for example, a base price and surcharges that moved in opposite directions).
func direction(oldV, newV *int64) string {
	switch {
	case oldV == nil || newV == nil:
		return "changed"
	case *newV > *oldV:
		return "increased"
	case *newV < *oldV:
		return "decreased"
	}
	return "changed"
}

// priceEvent renders a price event: a title saying whether the price, the
// surcharges, or both increased or decreased, and a body with the total
// before and after and what moved.
func priceEvent(e store.Event, tagged bool) (title, body string) {
	baseChanged := !equalPtr(e.OldPriceCents, e.NewPriceCents) || !equalPtr(e.OldRegularPriceCents, e.NewRegularPriceCents)
	added, removed := diffTypes(e.OldSurchargeTypes, e.NewSurchargeTypes), diffTypes(e.NewSurchargeTypes, e.OldSurchargeTypes)
	oldSur, newSur := surchargeAmount(e.OldPriceCents, e.OldTotalCents), surchargeAmount(e.NewPriceCents, e.NewTotalCents)
	amountChanged := oldSur != nil && newSur != nil && *oldSur != *newSur
	surchargeChanged := len(added)+len(removed) > 0 || amountChanged

	wasOnSale := onSale(e.OldPriceCents, e.OldRegularPriceCents)
	isOnSale := onSale(e.NewPriceCents, e.NewRegularPriceCents)

	title = name(e, tagged)
	switch {
	case baseChanged && surchargeChanged:
		title += " price and surcharges " + direction(e.TotalOld(), e.TotalNew())
	case surchargeChanged && len(added) > 0 && len(removed) == 0:
		title += " surcharge added"
	case surchargeChanged && len(removed) > 0 && len(added) == 0:
		title += " surcharge removed"
	case surchargeChanged:
		if amountChanged {
			title += " surcharge " + direction(oldSur, newSur)
		} else {
			title += " surcharge " + direction(e.TotalOld(), e.TotalNew())
		}
	case !wasOnSale && isOnSale:
		title += " is now on sale"
	case wasOnSale && !isOnSale:
		title = "Sale has ended for " + title
	default:
		title += " price " + direction(e.TotalOld(), e.TotalNew())
	}

	lines := []string{fmt.Sprintf("%s → %s", money(e.TotalOld(), e.Currency), money(e.TotalNew(), e.Currency))}
	if baseChanged {
		lines = append(lines, fmt.Sprintf("Base price: %s → %s", money(e.OldPriceCents, e.Currency), money(e.NewPriceCents, e.Currency)))
	}
	for _, t := range added {
		lines = append(lines, "Added: "+surchargeName(t))
	}
	for _, t := range removed {
		lines = append(lines, "Removed: "+surchargeName(t))
	}
	if amountChanged {
		lines = append(lines, fmt.Sprintf("Surcharges: %s → %s", money(oldSur, e.Currency), money(newSur, e.Currency)))
	}
	return title, strings.Join(lines, "\n")
}

func equalPtr(a, b *int64) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}
