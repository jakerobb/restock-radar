package push

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/util"
)

// ErrResync means the subscriber service has forgotten deletions since the
// sequence number asked from: the copy must be read again from 0.
var ErrResync = errors.New("the change feed has moved past our copy; reading it again from the start")

// feedPage is the subscriber service's GET /api/v1/sync/changes.
type feedPage struct {
	Changes []feedChange `json:"changes"`
	Next    int64        `json:"next"`
	More    bool         `json:"more"`
}

type feedChange struct {
	Seq          int64             `json:"seq"`
	Kind         string            `json:"kind"`
	ID           string            `json:"id"`
	Target       *feedTarget       `json:"target"`
	Subscription *feedSubscription `json:"subscription"`
	Plan         *feedPlan         `json:"plan"`
	NewProducts  *feedNewProducts  `json:"new_products"`
}

type feedNewProducts struct {
	Subscriber string    `json:"subscriber"`
	Region     *string   `json:"region"`
	CreatedAt  time.Time `json:"created_at"`
}

type feedPlan struct {
	Subscriber string `json:"subscriber"`
	Key        string `json:"key"`
	Name       string `json:"name"`
	Lines      []struct {
		Product string `json:"product"`
		SKU     string `json:"sku"`
		Region  string `json:"region"`
		Qty     int    `json:"qty"`
	} `json:"lines"`
	Events struct {
		Buyable       bool `json:"buyable"`
		LineBack      bool `json:"line_back"`
		LinePriceDrop bool `json:"line_price_drop"`
	} `json:"events"`
	Paused    bool      `json:"paused"`
	CreatedAt time.Time `json:"created_at"`
}

type feedTarget struct {
	Subscriber string `json:"subscriber"`
	Kind       string `json:"kind"`
	Endpoint   string `json:"endpoint"`
	Keys       struct {
		P256dh string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
}

type feedSubscription struct {
	Subscriber string  `json:"subscriber"`
	Product    string  `json:"product"`
	SKU        *string `json:"sku"`
	Region     *string `json:"region"`
	Events     struct {
		Restock       bool `json:"restock"`
		PriceDrop     bool `json:"price_drop"`
		SoldOut       bool `json:"sold_out"`
		OtherStatus   bool `json:"other_status"`
		PriceIncrease bool `json:"price_increase"`
		DateChange    bool `json:"date_change"`
	} `json:"events"`
	PriceDropMin *struct {
		Percent *float64 `json:"percent"`
		Below   *int64   `json:"below"`
	} `json:"price_drop_min"`
	Paused    bool      `json:"paused"`
	CreatedAt time.Time `json:"created_at"`
}

func (c feedChange) toStore() store.PushChange {
	out := store.PushChange{Seq: c.Seq, ID: c.ID, Kind: c.Kind}
	// A target of a kind this server can't send to is as good as deleted here.
	if t := c.Target; t != nil && t.Kind == "webpush" {
		out.Target = &store.PushTarget{ID: c.ID, Subscriber: t.Subscriber, Endpoint: t.Endpoint, P256dh: t.Keys.P256dh, Auth: t.Keys.Auth}
	}
	if s := c.Subscription; s != nil {
		p := &store.PushSubscription{
			ID: c.ID, Subscriber: s.Subscriber, Product: s.Product,
			Restock: s.Events.Restock, PriceDrop: s.Events.PriceDrop, SoldOut: s.Events.SoldOut,
			OtherStatus: s.Events.OtherStatus, PriceIncrease: s.Events.PriceIncrease, DateChange: s.Events.DateChange,
			Paused: s.Paused, CreatedAt: s.CreatedAt,
		}
		if s.SKU != nil {
			p.SKU = *s.SKU
		}
		if s.Region != nil {
			p.Region = *s.Region
		}
		if m := s.PriceDropMin; m != nil {
			p.PriceDropPercent, p.PriceDropBelow = m.Percent, m.Below
		}
		out.Subscription = p
	}
	if p := c.Plan; p != nil {
		plan := &store.PushPlan{
			ID: c.ID, Subscriber: p.Subscriber, Key: p.Key, Name: p.Name,
			Buyable: p.Events.Buyable, LineBack: p.Events.LineBack, LinePriceDrop: p.Events.LinePriceDrop, Paused: p.Paused,
			CreatedAt: p.CreatedAt,
		}
		for _, l := range p.Lines {
			plan.Lines = append(plan.Lines, store.PushPlanLine{Product: l.Product, SKU: l.SKU, Region: l.Region, Qty: l.Qty})
		}
		out.Plan = plan
	}
	if n := c.NewProducts; n != nil {
		out.NewProducts = &store.PushNewProducts{ID: c.ID, Subscriber: n.Subscriber, CreatedAt: n.CreatedAt}
		if n.Region != nil {
			out.NewProducts.Region = *n.Region
		}
	}
	return out
}

// Client talks to the subscriber service's routes for the home server, or,
// made by AsSubscriber, to its routes for one subscriber.
type Client struct {
	base      string
	token     string
	userAgent string
	http      *http.Client
	// authHint says what to check when the service refuses the token.
	authHint string
}

// NewClient returns a Client for the service at base (https://restock-radar.dev/api).
func NewClient(base, token, userAgent string) *Client {
	return &Client{
		base: strings.TrimRight(base, "/"), token: token, userAgent: userAgent,
		http:     &http.Client{Timeout: 30 * time.Second},
		authHint: "check push.token against the Worker's HOME_TOKEN",
	}
}

// AsSubscriber returns a Client for the service's routes for devices, acting
// as the subscriber whose ID is id.
func (c *Client) AsSubscriber(id string) *Client {
	return &Client{
		base: c.base, token: id, userAgent: c.userAgent, http: c.http,
		authHint: "check push.owner_id: an ID that was deleted, or replaced by making a new recovery link, stops working",
	}
}

// APIError is the subscriber service's refusal of a request.
type APIError struct {
	Status int
	// Code is the service's error code ("subscription_limit"), when it gave one.
	Code    string
	Request string
	Detail  string
	hint    string
}

func (e *APIError) Error() string {
	msg := fmt.Sprintf("subscriber service returned HTTP %d for %s: %s", e.Status, e.Request, e.Detail)
	if e.hint != "" {
		msg += " (" + e.hint + ")"
	}
	return msg
}

// IsAPIError reports whether err is the service's refusal with the given
// status, and code if code isn't empty.
func IsAPIError(err error, status int, code string) bool {
	var e *APIError
	return errors.As(err, &e) && e.Status == status && (code == "" || e.Code == code)
}

// OwnedSubscription is one of a subscriber's subscriptions, as far as keeping
// the owner's in step needs it.
type OwnedSubscription struct {
	ID      string  `json:"id"`
	Product string  `json:"product"`
	SKU     *string `json:"sku"`
	Region  *string `json:"region"`
}

// Subscriptions lists the subscriber's subscriptions.
func (c *Client) Subscriptions(ctx context.Context) ([]OwnedSubscription, error) {
	var out struct {
		Subscriptions []OwnedSubscription `json:"subscriptions"`
	}
	if err := c.do(ctx, http.MethodGet, "/v1/subscriber", nil, &out); err != nil {
		return nil, err
	}
	return out.Subscriptions, nil
}

// Subscribe subscribes to every variant of a product in one region, for every
// event (where a new subscription in the web app has restocks and price drops),
// and returns the subscription's id. Subscribing again replaces the settings of
// the one there and returns its id.
func (c *Client) Subscribe(ctx context.Context, product, region string) (string, error) {
	type events struct {
		Restock       bool `json:"restock"`
		PriceDrop     bool `json:"price_drop"`
		SoldOut       bool `json:"sold_out"`
		OtherStatus   bool `json:"other_status"`
		PriceIncrease bool `json:"price_increase"`
		DateChange    bool `json:"date_change"`
	}
	body := struct {
		Product      string    `json:"product"`
		SKU          *string   `json:"sku"`
		Region       string    `json:"region"`
		Events       events    `json:"events"`
		PriceDropMin *struct{} `json:"price_drop_min"`
		Paused       bool      `json:"paused"`
	}{Product: product, Region: region, Events: events{
		Restock: true, PriceDrop: true, SoldOut: true, OtherStatus: true, PriceIncrease: true, DateChange: true,
	}}
	var out OwnedSubscription
	if err := c.do(ctx, http.MethodPost, "/v1/subscriptions", body, &out); err != nil {
		return "", err
	}
	if out.ID == "" {
		return "", errors.New("the subscriber service answered a new subscription with no id")
	}
	return out.ID, nil
}

// Unsubscribe removes a subscription; one that is gone already is no error.
func (c *Client) Unsubscribe(ctx context.Context, id string) error {
	err := c.do(ctx, http.MethodDelete, "/v1/subscriptions/"+url.PathEscape(id), nil, nil)
	if IsAPIError(err, http.StatusNotFound, "") {
		return nil
	}
	return err
}

// pageSize is how many changes are asked for at once; the service allows 1000.
const pageSize = 500

// Changes returns the changes after since, and the sequence number to ask from next.
func (c *Client) Changes(ctx context.Context, since int64) (changes []store.PushChange, next int64, more bool, err error) {
	var page feedPage
	path := "/v1/sync/changes?since=" + strconv.FormatInt(since, 10) + "&limit=" + strconv.Itoa(pageSize)
	if err := c.do(ctx, http.MethodGet, path, nil, &page); err != nil {
		return nil, 0, false, err
	}
	changes = make([]store.PushChange, len(page.Changes))
	for i, ch := range page.Changes {
		changes[i] = ch.toStore()
	}
	return changes, page.Next, page.More, nil
}

// MaxReport is how many of each kind one report may carry.
const MaxReport = 1000

// Report tells the service which targets are gone, when subscribers were last
// reached, and which subscriptions to delete, as their products were dropped.
func (c *Client) Report(ctx context.Context, r store.PushReports) error {
	type use struct {
		Subscriber string `json:"subscriber"`
		At         string `json:"at"`
	}
	body := struct {
		DeadTargets       []string `json:"dead_targets"`
		Used              []use    `json:"used"`
		DeadSubscriptions []string `json:"dead_subscriptions,omitempty"`
	}{DeadTargets: r.DeadTargets, Used: make([]use, len(r.Used)), DeadSubscriptions: r.DeadSubscriptions}
	if body.DeadTargets == nil {
		body.DeadTargets = []string{}
	}
	for i, u := range r.Used {
		body.Used[i] = use{u.Subscriber, u.At.UTC().Format(time.RFC3339)}
	}
	var out struct {
		DeletedSubscriptions *int `json:"deleted_subscriptions"`
	}
	if err := c.do(ctx, http.MethodPost, "/v1/sync/reports", body, &out); err != nil {
		return err
	}
	// A service from before dead_subscriptions ignores them; they stay to be
	// reported again rather than be taken as deleted.
	if len(r.DeadSubscriptions) > 0 && out.DeletedSubscriptions == nil {
		return errors.New("the subscriber service didn't delete the subscriptions to dropped products it was sent; it may need deploying")
	}
	return nil
}

func (c *Client) do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Accept", "application/json")
	if c.userAgent != "" {
		req.Header.Set("User-Agent", c.userAgent)
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer util.CloseCleanly(resp.Body)
	if resp.StatusCode == http.StatusGone {
		return ErrResync
	}
	if resp.StatusCode/100 != 2 {
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		e := &APIError{Status: resp.StatusCode, Request: method + " " + strings.Split(path, "?")[0], Detail: strings.TrimSpace(string(detail))}
		var body struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(detail, &body) == nil {
			e.Code = body.Error
		}
		if resp.StatusCode == http.StatusUnauthorized {
			e.hint = c.authHint
		}
		return e
	}
	if out == nil {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
		return nil
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(out); err != nil {
		return fmt.Errorf("reading the subscriber service's answer to %s: %w", strings.Split(path, "?")[0], err)
	}
	return nil
}
