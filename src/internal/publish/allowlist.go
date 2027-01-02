package publish

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"
)

// A snapshot is public by definition, so every document in it is built from an
// allowlist: export copies only the keys a document's shape lists, and checks
// that each value is of the kind listed. A field added to a handler stays out of
// the snapshot until it is added here, and the leak test fails until it is
// either listed here or named in that test as private.
//
// Left out on purpose (see docs/static-publish.md): an override's note,
// source_url and reason, created_by/updated_by wherever they appear, and the
// status page's counts of subscribers' watches.
// Effective values stay public: an effective spec entry keeps the published
// value beside an overridden one, and its note, which is the footnote shown
// with the entry (an override's note replaces the store's footnote there).
//
// Changing a shape changes the snapshot fingerprint, so every per-product file
// is made again on the next publish.

// Shape says which parts of a JSON document may be published. Any value may
// be null.
type Shape interface {
	describe(b *strings.Builder)
}

// scalar is a leaf: a JSON string, number or boolean.
type scalar string

const (
	String scalar = "string"
	Number scalar = "number"
	Bool   scalar = "bool"
	// Time is a string holding an RFC 3339 time.
	Time scalar = "time"
)

func (s scalar) describe(b *strings.Builder) { b.WriteString(string(s)) }

// Object lists an object's public keys and the shape of each. Other keys are
// left out.
type Object map[string]Shape

func (o Object) describe(b *strings.Builder) {
	keys := make([]string, 0, len(o))
	for k := range o {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	b.WriteByte('{')
	for _, k := range keys {
		fmt.Fprintf(b, "%q:", k)
		o[k].describe(b)
		b.WriteByte(',')
	}
	b.WriteByte('}')
}

// List is an array whose elements all have one shape.
type List struct{ Of Shape }

func (l List) describe(b *strings.Builder) {
	b.WriteByte('[')
	l.Of.describe(b)
	b.WriteByte(']')
}

// Dict is an object whose keys are data (region ids, stock statuses), each
// value of one shape.
type Dict struct{ Of Shape }

func (d Dict) describe(b *strings.Builder) {
	b.WriteString("{*:")
	d.Of.describe(b)
	b.WriteByte('}')
}

func listOf(s Shape) List { return List{Of: s} }
func dictOf(s Shape) Dict { return Dict{Of: s} }

// describeShape is a canonical text form of a shape, for fingerprinting.
func describeShape(s Shape) string {
	var b strings.Builder
	s.describe(&b)
	return b.String()
}

// GET /v1/products
var (
	restockShape     = Object{"at": Time, "ended_at": Time, "ended_status": String, "inferred": Bool, "launch": Bool}
	priceChangeShape = Object{"at": Time, "from_cents": Number, "to_cents": Number, "sale": Bool, "context": String}
	variantShape     = Object{
		"id": String, "num": Number, "sku": String, "title": String, "status": String,
		"price_cents": Number, "regular_price_cents": Number, "price_with_surcharges_cents": Number,
		"surcharge_types": listOf(String), "currency": String, "restock_eta": String,
		"preorder":       Object{"launch_date": String, "customer_cap": Number, "window_hours": Number, "queue_full": Bool},
		"available_from": Object{"date": String, "precision": String},
		"last_checked":   Time, "last_changed": Time, "last_change": String, "last_change_context": String, "first_seen": Time,
		"restocks":         listOf(restockShape),
		"price_drops":      listOf(priceChangeShape),
		"price_increases":  listOf(priceChangeShape),
		"preorders_opened": listOf(Time),
	}
	productShape = Object{
		"region": String, "id": String, "slug": String, "title": String, "type": String, "category": String,
		"tags": listOf(String), "collection": String, "short_title": String, "group": String,
		"url": String, "techspecs_url": String,
		"variants":    listOf(variantShape),
		"retired":     listOf(Object{"num": Number, "sku": String}),
		"linked":      listOf(Object{"slug": String, "label": String}),
		"linked_none": String,
		"new_at":      Time,
	}
	productsDoc = Object{
		"last_sync": Time, "regions": listOf(String), "products": listOf(productShape),
		"pending":         listOf(Object{"region": String, "slug": String}),
		"region_restocks": dictOf(listOf(restockShape)),
	}
)

// GET /v1/derived, and the derived part of a product's specs.
var (
	metricShape  = Object{"name": String, "value": Number, "unit": String, "at_least": Bool, "raw": String}
	derivedShape = Object{
		"region": String, "product_id": String, "slug": String, "title": String, "category": String,
		"version": Number, "derived_at": Time,
		"ports": listOf(Object{
			"label": String, "media": String, "role": String, "count": Number,
			"max_speed_mbps": Number, "speeds_mbps": listOf(Number),
			"poe_class": String, "poe_direction": String, "poe_inferred": Bool, "poe_watts": Number,
			"combo": Bool, "note": String, "source": String,
		}),
		"poe_budget":    listOf(Object{"name": String, "watts": Number, "selected": Bool}),
		"poe_max_class": String,
		"radios": listOf(Object{
			"band": String, "tech": String,
			"antenna_gain_dbi": Number, "tx_power_dbm": Number, "tx_power_extended_dbm": Number,
			"streams": Number, "max_rate_mbps": Number, "multi": Bool,
			"antenna_gain_raw": String, "tx_power_raw": String, "tx_power_note": String, "mimo_raw": String, "max_rate_raw": String,
		}),
		"metrics": listOf(metricShape),
		"power":   listOf(Object{"kind": String, "poe_class": String, "detail": String}),
		"rack":    Object{"mountable": Bool, "units": Number, "full_depth": Bool},
		"dims": Object{
			"min_mm": Number, "mid_mm": Number, "max_mm": Number, "round": Bool, "label": String,
			"width_mm": Number, "depth_mm": Number, "height_mm": Number,
		},
		"known":  Object{"ports": Bool, "poe": Bool, "radios": Bool, "rack": Bool, "dims": Bool},
		"issues": listOf(Object{"area": String, "label": String, "value": String, "problem": String}),
		"overridden": Object{
			"ports": Bool, "poe_budget": Bool, "radios": Bool, "rack": Bool, "dims": Bool,
			"metrics": listOf(Object{"name": String, "published": metricShape}),
		},
	}
	derivedDoc = listOf(derivedShape)
)

// GET /v1/products/{region}/{slug}/specs
var specsDoc = Object{
	"region": String, "id": String, "slug": String, "title": String, "category": String,
	"specs": listOf(Object{
		"section_id": String, "section": String, "section_type": String, "feature_id": String, "parent_id": String,
		"label": String, "kind": String, "value": String, "note": String,
		"origin": String, "published_value": String, "override_id": Number, "stale": Bool,
	}),
	// An override's note, source_url, reason, created_by and updated_by are private.
	"overrides": listOf(Object{
		"id": Number, "region": String, "slug": String, "action": String,
		"section": String, "group": String, "label": String, "kind": String, "value": String,
		"published_value": String, "created_at": Time, "updated_at": Time,
		"status": String, "stale": Bool, "published_now": String,
	}),
	"derived": derivedShape,
}

// GET /v1/specs/gaps. An entry's created_by is private.
var gapsDoc = Object{
	"products": listOf(Object{
		"region": String, "id": String, "slug": String, "title": String, "category": String,
		"fetched_at": Time, "published": Bool, "not_expected": Bool,
	}),
	"not_expected": listOf(Object{"slug": String, "reason": String, "created_at": Time}),
}

// GET /v1/status. watches, how many watches subscribers have, is private.
var (
	presenceShape = Object{"with": Number, "without": Number, "not_checked": Number}
	statusDoc     = Object{
		"now": Time, "products": Number, "variants": Number,
		"last_sync": Time, "oldest_check": Time, "last_poll": Time,
		"regions": dictOf(Number),
		"by_region": listOf(Object{
			"region": String, "products": Number, "variants": Number, "in_stock": Number, "categories": Number,
			"last_check": Time, "oldest_check": Time,
			"read_every_seconds": Number, "overdue_after_seconds": Number, "overdue_variants": Number,
		}),
		"categories":    listOf(Object{"region": String, "id": String, "products": Number, "pinned": Bool}),
		"uncategorized": Number,
		"specs":         presenceShape, "techspecs_url": presenceShape, "never_detailed": Number,
		"variants_by_status":  dictOf(Number),
		"watched_from_config": Number, "watched_from_ui": Number, "pending_items": Number,
		"events_24h": Number, "events_7d": Number, "pending_events": Number,
		"latest_event": Time, "db_bytes": Number,
	}
)

// GET /v1/history?days=
var historyDoc = Object{
	"since": Time, "until": Time,
	"variants": listOf(Object{
		"region": String, "variant_id": String, "from": Time, "until": Time,
		"points": listOf(Object{
			"time": Time, "status": String, "price_cents": Number, "price_with_surcharges_cents": Number, "price_reason": String,
		}),
	}),
}

// GET /v1/unifi-devices
var devicesDoc = Object{
	"devices": listOf(Object{"sku": String, "name": String, "type": String, "shortnames": listOf(String), "sysids": listOf(String)}),
}

// What the publisher writes itself.
var (
	metaDoc     = Object{"schema": Number, "snapshot": String, "generated_at": Time, "last_poll": Time}
	pointerDoc  = Object{"schema": Number, "snapshot": String, "generated_at": Time, "index": String}
	indexDoc    = Object{"schema": Number, "snapshot": String, "files": dictOf(listOf(String))}
	manifestDoc = Object{
		"schema": Number, "snapshot": String, "generated_at": Time, "fingerprint": String,
		"files": dictOf(Object{"key": String, "sha256": String, "source": String}),
		"site":  dictOf(Object{"key": String, "sha256": String}),
	}
)

// export copies from a JSON document only what shape lists, keeping the
// document's own key order, so a document with nothing to leave out comes
// back byte for byte (compact, with the trailing newline json.Encoder adds).
// It returns the paths of the keys it left out ("overrides[].note"). A value
// of a kind the shape doesn't list is an error, so an unexpected object is
// never copied whole.
func export(doc []byte, shape Shape) ([]byte, []string, error) {
	dec := json.NewDecoder(bytes.NewReader(doc))
	dec.UseNumber()
	e := &exporter{dec: dec, dropped: map[string]bool{}}
	e.out.Grow(len(doc))
	if err := e.value(shape, ""); err != nil {
		return nil, nil, err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, nil, errors.New("unexpected data after the document")
	}
	e.out.WriteByte('\n')
	dropped := make([]string, 0, len(e.dropped))
	for p := range e.dropped {
		dropped = append(dropped, p)
	}
	sort.Strings(dropped)
	return e.out.Bytes(), dropped, nil
}

type exporter struct {
	dec     *json.Decoder
	out     bytes.Buffer
	dropped map[string]bool
}

func (e *exporter) value(s Shape, at string) error {
	tok, err := e.dec.Token()
	if err != nil {
		return fmt.Errorf("%s: %w", where(at), err)
	}
	switch t := tok.(type) {
	case nil:
		e.out.WriteString("null")
		return nil
	case json.Delim:
		switch sh := s.(type) {
		case Object:
			if t == '{' {
				return e.object(at, func(k string) (Shape, string, bool) { v, ok := sh[k]; return v, join(at, k), ok })
			}
		case Dict:
			if t == '{' {
				return e.object(at, func(string) (Shape, string, bool) { return sh.Of, at + "{}", true })
			}
		case List:
			if t == '[' {
				return e.list(sh.Of, at+"[]")
			}
		}
	case string:
		switch s {
		case String:
			return e.writeString(t)
		case Time:
			if _, err := time.Parse(time.RFC3339Nano, t); err != nil {
				return fmt.Errorf("%s: expected a time, found %q", where(at), t)
			}
			return e.writeString(t)
		}
	case json.Number:
		if s == Number {
			e.out.WriteString(t.String())
			return nil
		}
	case bool:
		if s == Bool {
			e.out.WriteString(fmt.Sprint(t))
			return nil
		}
	}
	return fmt.Errorf("%s: expected %s, found %s", where(at), describeShape(s), kindOf(tok))
}

func (e *exporter) object(at string, field func(key string) (Shape, string, bool)) error {
	e.out.WriteByte('{')
	first := true
	for e.dec.More() {
		tok, err := e.dec.Token()
		if err != nil {
			return fmt.Errorf("%s: %w", where(at), err)
		}
		key, _ := tok.(string)
		sub, path, ok := field(key)
		if !ok {
			var skip json.RawMessage
			if err := e.dec.Decode(&skip); err != nil {
				return fmt.Errorf("%s: %w", where(path), err)
			}
			e.dropped[path] = true
			continue
		}
		if !first {
			e.out.WriteByte(',')
		}
		first = false
		if err := e.writeString(key); err != nil {
			return err
		}
		e.out.WriteByte(':')
		if err := e.value(sub, path); err != nil {
			return err
		}
	}
	if _, err := e.dec.Token(); err != nil { // the closing brace
		return fmt.Errorf("%s: %w", where(at), err)
	}
	e.out.WriteByte('}')
	return nil
}

func (e *exporter) list(of Shape, at string) error {
	e.out.WriteByte('[')
	for first := true; e.dec.More(); first = false {
		if !first {
			e.out.WriteByte(',')
		}
		if err := e.value(of, at); err != nil {
			return err
		}
	}
	if _, err := e.dec.Token(); err != nil { // the closing bracket
		return fmt.Errorf("%s: %w", where(at), err)
	}
	e.out.WriteByte(']')
	return nil
}

// writeString writes s escaped the way encoding/json escapes it, as the
// handlers' own output is.
func (e *exporter) writeString(s string) error {
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	e.out.Write(b)
	return nil
}

func join(at, key string) string {
	if at == "" {
		return key
	}
	return at + "." + key
}

func where(at string) string {
	if at == "" {
		return "document"
	}
	return at
}

func kindOf(tok json.Token) string {
	switch t := tok.(type) {
	case json.Delim:
		if t == '{' {
			return "an object"
		}
		return "an array"
	case string:
		return "a string"
	case json.Number:
		return "a number"
	case bool:
		return "a boolean"
	}
	return fmt.Sprintf("%T", tok)
}
