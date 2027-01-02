package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/poller"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// variantJSON is one variant's latest state, as the UI sees it.
type variantJSON struct {
	ID string `json:"id"`
	// Num is a permanent small number for the variant, used in shared build-plan links.
	Num               int    `json:"num"`
	SKU               string `json:"sku"`
	Title             string `json:"title"`
	Status            string `json:"status"`
	PriceCents        *int64 `json:"price_cents"`
	RegularPriceCents *int64 `json:"regular_price_cents"`
	// PriceWithSurchargesCents is the out-the-door price: PriceCents plus the store's surcharges. Null until seen.
	PriceWithSurchargesCents *int64 `json:"price_with_surcharges_cents"`
	// SurchargeTypes names each kind of surcharge included in it ("Memory", ...). The store gives
	// only the total, so per-type amounts aren't known.
	SurchargeTypes []string `json:"surcharge_types"`
	Currency       string   `json:"currency"`
	RestockETA     string   `json:"restock_eta,omitempty"`
	// PreOrder is how the store takes pre-orders for it; absent when the store says nothing of pre-orders.
	PreOrder *unistore.PreOrder `json:"preorder,omitempty"`
	// AvailableFrom is when the store expects it to be available, from its product's tags; absent when they
	// don't say.
	AvailableFrom *unistore.Availability `json:"available_from,omitempty"`
	LastChecked   time.Time              `json:"last_checked"`
	LastChanged   time.Time              `json:"last_changed"`
	// LastChange says what happened at LastChanged ("Back in stock", "Price increased"); empty when unknown.
	LastChange string `json:"last_change,omitempty"`
	// LastChangeContext says whether that change was notable, if it was a price change ("Lowest price in 90
	// days."); empty when not.
	LastChangeContext string    `json:"last_change_context,omitempty"`
	FirstSeen         time.Time `json:"first_seen"`
	// Restocks are those of the last 90 days, oldest first, from which the UI says how its restocks have gone
	// as of when it is read (store.StockSummary).
	Restocks []store.Restock `json:"restocks,omitempty"`
	// PriceDrops are its price drops of the last 30 days, oldest first (store.RecentNews).
	PriceDrops []store.PriceChange `json:"price_drops,omitempty"`
	// PriceIncreases are its price increases of the last 30 days, oldest first; a sale ending is one.
	PriceIncreases []store.PriceChange `json:"price_increases,omitempty"`
	// PreordersOpened are when the store started taking pre-orders for it in the last 30 days, oldest first.
	PreordersOpened []time.Time `json:"preorders_opened,omitempty"`
}

// retiredJSON is a variant the store has taken off a product, kept so that old plan links to it still resolve.
type retiredJSON struct {
	Num int    `json:"num"`
	SKU string `json:"sku"`
}

// linkedJSON is a product sold with another, and what the store's page calls that choice ("2 TB"; empty when unknown).
type linkedJSON struct {
	Slug  string `json:"slug"`
	Label string `json:"label,omitempty"`
}

type productJSON struct {
	Region string `json:"region"`
	ID     string `json:"id"`
	Slug   string `json:"slug"`
	Title  string `json:"title"`
	// Type is the product type shown in the UI filter (Gateways, Switches, ...); empty when unknown.
	Type string `json:"type"`
	// Category is the store's category id (e.g. "physical-security-nvr"); the UI searches its words.
	Category string `json:"category"`
	// Tags are the store's labels for the product ("black-friday", "feature:4k", ...); the UI filters on them.
	Tags []string `json:"tags"`
	// Collection is the store collection slug; products sharing one are a single product to the store, and the UI merges them.
	Collection string `json:"collection"`
	// ShortTitle is the store's compact name; Group is the title the store's breadcrumbs file the
	// product under. Both are empty until a poll has seen them. The UI uses them to merge products.
	ShortTitle string `json:"short_title"`
	Group      string `json:"group"`
	URL        string `json:"url"`
	// TechSpecsURL is the product's page on techspecs.ui.com; empty when it has none or isn't checked yet.
	TechSpecsURL string        `json:"techspecs_url"`
	Variants     []variantJSON `json:"variants"`
	// Retired are variants taken off the product, by number and SKU, so a plan link made earlier still resolves.
	Retired []retiredJSON `json:"retired,omitempty"`
	// Linked are the products the store sells with this one (a gateway's SSDs), in the store's order, in the same region.
	Linked []linkedJSON `json:"linked,omitempty"`
	// LinkedNone is what the store's page calls having none of them ("No Storage"); empty when unknown.
	LinkedNone string `json:"linked_none,omitempty"`
	// NewAt is when the product was found new to the store (the "New product!" alert), if that was lately
	// (store.NewProducts); absent otherwise, as for a product tracked silently.
	NewAt *time.Time `json:"new_at,omitempty"`
}

type pendingJSON struct {
	Region string `json:"region"`
	Slug   string `json:"slug"`
}

type productsResponse struct {
	// LastSync is when the newest variant was last checked; null before the first poll.
	LastSync *time.Time    `json:"last_sync"`
	Regions  []string      `json:"regions"`
	Products []productJSON `json:"products"`
	// Pending are watched items that haven't been checked successfully yet.
	Pending []pendingJSON `json:"pending"`
	// RegionRestocks are each region's restocks of the last 30 days that ended and weren't inferred, which
	// is what the UI says how long restocks in the region usually last from.
	RegionRestocks map[string][]store.Restock `json:"region_restocks"`
}

// handleProducts returns every tracked product with its variants grouped
// beneath it, ordered by title (the UI re-sorts as chosen), plus what the page header needs.
func (srv *Server) handleProducts(w http.ResponseWriter, r *http.Request) {
	variants, err := srv.store.Variants(r.Context(), "")
	if err != nil {
		serverError(w, "failed to list variants", err)
		return
	}
	items, err := srv.store.Items(r.Context())
	if err != nil {
		serverError(w, "failed to list items", err)
		return
	}
	restocks, regionRestocks, err := srv.store.RecentRestocks(r.Context(), time.Now())
	if err != nil {
		serverError(w, "failed to list restocks", err)
		return
	}
	found, err := srv.store.NewProducts(r.Context(), time.Now())
	if err != nil {
		serverError(w, "failed to list new products", err)
		return
	}
	recent, err := srv.store.RecentNews(r.Context(), time.Now())
	if err != nil {
		serverError(w, "failed to list recent news", err)
		return
	}

	resp := productsResponse{Regions: []string{}, Products: []productJSON{}, Pending: []pendingJSON{}, RegionRestocks: regionRestocks}
	for _, reg := range srv.cfg.Regions {
		resp.Regions = append(resp.Regions, reg.ID)
	}

	index := map[[2]string]int{}
	for _, v := range variants {
		if !v.Delisted && (resp.LastSync == nil || v.LastChecked.After(*resp.LastSync)) {
			t := v.LastChecked
			resp.LastSync = &t
		}
		key := [2]string{v.Region, v.ProductID}
		i, ok := index[key]
		if !ok {
			p := productJSON{Region: v.Region, ID: v.ProductID, Slug: v.ProductSlug, Title: v.ProductTitle, Type: productType(v.ProductCategory, v.ProductSlug), Category: v.ProductCategory, Tags: v.ProductTags, Collection: v.ProductCollection, ShortTitle: v.ProductShortTitle, Group: v.ProductGroup, TechSpecsURL: v.ProductTechSpecsURL, Variants: []variantJSON{}}
			if reg, ok := srv.cfg.RegionByID(v.Region); ok {
				p.URL = fmt.Sprintf("%s/%s/products/%s", reg.BaseURL, reg.Path, url.PathEscape(v.ProductSlug))
			}
			if at, ok := found[key]; ok {
				p.NewAt = &at
			}
			resp.Products = append(resp.Products, p)
			i = len(resp.Products) - 1
			index[key] = i
		}
		if v.Delisted {
			// Not offered, but a link made while it was listed still names it.
			resp.Products[i].Retired = append(resp.Products[i].Retired, retiredJSON{Num: v.Num, SKU: v.SKU})
			continue
		}
		news := recent[[2]string{v.Region, v.VariantID}]
		resp.Products[i].Variants = append(resp.Products[i].Variants, variantJSON{
			ID: v.VariantID, Num: v.Num, SKU: v.SKU, Title: v.VariantTitle, Status: v.Status,
			PriceCents: v.PriceCents, RegularPriceCents: v.RegularPriceCents,
			PriceWithSurchargesCents: v.PriceWithSurchargesCents, SurchargeTypes: v.SurchargeTypes, Currency: v.Currency,
			RestockETA: v.RestockETA, PreOrder: v.PreOrder, AvailableFrom: unistore.AvailableFrom(v.ProductTags, v.Region, v.SKU), LastChecked: v.LastChecked, LastChanged: v.LastChanged, LastChange: v.LastChange, LastChangeContext: v.LastChangeContext, FirstSeen: v.FirstSeen,
			Restocks:        restocks[[2]string{v.Region, v.VariantID}],
			PriceDrops:      news.PriceDrops,
			PriceIncreases:  news.PriceIncreases,
			PreordersOpened: news.PreordersOpened,
		})
	}
	linked, none, err := srv.store.Linked(r.Context())
	if err != nil {
		serverError(w, "failed to list linked products", err)
		return
	}
	for i := range resp.Products {
		key := [2]string{resp.Products[i].Region, resp.Products[i].ID}
		for _, l := range linked[key] {
			resp.Products[i].Linked = append(resp.Products[i].Linked, linkedJSON{Slug: l.Slug, Label: l.Label})
		}
		resp.Products[i].LinkedNone = none[key]
	}
	sort.Slice(resp.Products, func(i, j int) bool {
		a, b := resp.Products[i], resp.Products[j]
		if ta, tb := strings.ToLower(a.Title), strings.ToLower(b.Title); ta != tb {
			return ta < tb
		}
		return a.Region < b.Region
	})

	for _, it := range items {
		if it.ProductID == "" {
			resp.Pending = append(resp.Pending, pendingJSON{Region: it.Region, Slug: it.Slug})
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

type addItemRequest struct {
	Item   string `json:"item"`
	Region string `json:"region"`
}

type addItemResponse struct {
	Region         string `json:"region"`
	Slug           string `json:"slug"`
	Title          string `json:"title"`
	Variants       int    `json:"variants"`
	AlreadyTracked bool   `json:"already_tracked"`
}

// addTimeout bounds how long adding one product may spend talking to the store.
const addTimeout = 75 * time.Second

// handleAddItem adds a product, given as a slug or store URL, to the watch list.
func (srv *Server) handleAddItem(w http.ResponseWriter, r *http.Request) {
	// A JSON body can't be sent cross-site without a CORS preflight, which
	// this server never grants; the Origin check backs that up.
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "send application/json"})
		return
	}
	if !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-site request refused"})
		return
	}

	var req addItemRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	if err := dec.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "malformed request"})
		return
	}

	if ok, wait := srv.adds.allow(); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "too many products added in the last minute; wait a moment and try again"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), addTimeout)
	defer cancel()
	res, err := srv.poller.Add(ctx, req.Item, req.Region)
	var ue *poller.UserError
	switch {
	case errors.As(err, &ue):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": ue.Msg})
	case err != nil:
		slog.Error("failed to add item", "input", req.Item, "err", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "couldn't reach the store to check that product; try again in a moment"})
	default:
		writeJSON(w, http.StatusOK, addItemResponse{
			Region: res.Region, Slug: res.Slug, Title: res.Title, Variants: res.Variants, AlreadyTracked: res.AlreadyTracked,
		})
	}
}

// sameOrigin rejects requests a browser marks as cross-site. Non-browser
// clients send neither header and pass.
func sameOrigin(r *http.Request) bool {
	if origin := r.Header.Get("Origin"); origin != "" {
		u, err := url.Parse(origin)
		return err == nil && strings.EqualFold(u.Host, r.Host)
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" {
		return site == "same-origin" || site == "none"
	}
	return true
}

// refreshResponse is the body of POST /v1/products/{region}/{slug}/refresh.
type refreshResponse struct {
	Region       string `json:"region"`
	Slug         string `json:"slug"`
	Title        string `json:"title"`
	Variants     int    `json:"variants"`
	SpecEntries  int    `json:"spec_entries"`
	SpecsChanged bool   `json:"specs_changed"`
	Events       int    `json:"events"`
}

// handleRefreshProduct fetches one tracked product from the store now, instead
// of waiting for the next scheduled read. The request has no body, so a browser
// could be made to send it from another site; the Origin check is what stops that.
func (srv *Server) handleRefreshProduct(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-site request refused"})
		return
	}
	if ok, wait := srv.refreshes.allow(); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "too many refreshes in the last minute; wait a moment and try again"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), addTimeout)
	defer cancel()
	region, slug := r.PathValue("region"), r.PathValue("slug")
	res, err := srv.poller.Refresh(ctx, region, slug)
	var ue *poller.UserError
	switch {
	case errors.Is(err, poller.ErrNotTracked):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown product"})
	case errors.As(err, &ue):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": ue.Msg})
	case err != nil:
		slog.Error("failed to refresh product", "region", region, "slug", slug, "err", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "couldn't refresh that product from the store; try again in a moment"})
	default:
		writeJSON(w, http.StatusOK, refreshResponse{
			Region: res.Region, Slug: res.Slug, Title: res.Title, Variants: res.Variants,
			SpecEntries: res.SpecEntries, SpecsChanged: res.SpecsChanged, Events: res.Events,
		})
	}
}
