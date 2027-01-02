// Package unistore reads product stock and price from the UniFi store's
// Next.js data endpoints (/_next/data/{buildId}/...), the same JSON the
// store's own pages render from.
package unistore

import (
	"bufio"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jakerobb/restock-radar/internal/category"
	"github.com/jakerobb/restock-radar/internal/config"
)

const (
	maxBody      = 8 << 20
	maxRedirects = 3
	// buildIDTTL bounds how long a cached buildId is trusted. A stale one is
	// also caught reactively (404), so this is only a backstop.
	buildIDTTL = time.Hour
)

var (
	// ErrNotFound means the store has no product with that slug, or no page of
	// its own for that category or collection.
	ErrNotFound = errors.New("product not found")
	// ErrSchema means the response parsed but no longer looks like what we expect.
	ErrSchema = errors.New("unexpected response shape")
	// ErrNotModified means a conditional fetch found the page as it was last read.
	ErrNotModified = errors.New("not modified")

	buildIDRe = regexp.MustCompile(`"buildId":"([^"]+)"`)
)

// HTTPError is a non-success response worth acting on. 403 and 429 mean we
// are being blocked or rate limited and should back off.
type HTTPError struct {
	Status int
	URL    string
	// RetryAfter is how long a blocking response asked us to wait (its
	// Retry-After header), or 0 when it didn't say.
	RetryAfter time.Duration
}

// maxRetryAfter caps what a Retry-After header can ask for, so a mistaken or
// hostile value can't stop polling for days.
const maxRetryAfter = 6 * time.Hour

// parseRetryAfter reads a Retry-After header, which is either a number of
// seconds or an HTTP date. It returns 0 for an absent, malformed or past
// value, and caps the rest at maxRetryAfter.
func parseRetryAfter(header string, now time.Time) time.Duration {
	header = strings.TrimSpace(header)
	if header == "" {
		return 0
	}
	var d time.Duration
	if secs, err := strconv.ParseInt(header, 10, 64); err == nil {
		if secs <= 0 {
			return 0
		}
		if secs > int64(maxRetryAfter/time.Second) {
			return maxRetryAfter
		}
		d = time.Duration(secs) * time.Second
	} else if at, err := http.ParseTime(header); err == nil {
		d = at.Sub(now)
	}
	return min(max(d, 0), maxRetryAfter)
}

func (e *HTTPError) Error() string { return fmt.Sprintf("HTTP %d from %s", e.Status, e.URL) }

// Blocked reports whether the response suggests rate limiting or bot defense.
func (e *HTTPError) Blocked() bool {
	return e.Status == http.StatusForbidden || e.Status == http.StatusTooManyRequests || e.Status == http.StatusServiceUnavailable
}

type Money struct {
	Amount   int64  `json:"amount"` // minor units (cents)
	Currency string `json:"currency"`
}

type Variant struct {
	ID           string
	SKU          string
	Title        string
	Status       string // one of the Status constants, or one we don't know yet (see KnownStatus)
	Price        *Money
	RegularPrice *Money // set when Price is a discount
	// PriceWithSurcharges is Price plus the store's add-on charges (memory,
	// tariffs, ...). Nil when the response didn't give one; equal to Price when
	// the product carries no surcharge.
	PriceWithSurcharges *Money
	RestockETA          string
	// SoldOutAt is when the store says the variant last sold out; zero when it
	// didn't say. The store clears it while the variant is in stock, and some
	// variants sold out long ago have none.
	SoldOutAt time.Time
	// PreOrder is what the store says about taking pre-orders for the variant; the zero value when it says
	// nothing, as it does for anything not up for pre-order.
	PreOrder PreOrder
}

// PreOrder is how the store takes pre-orders for a variant whose status is StatusPreOrderRegister. A
// pre-order holds a place in line without payment; when the buyer's unit is ready the store emails them, and
// they have WindowHours to buy it before their place lapses.
type PreOrder struct {
	// LaunchDate is the date the store expects the variant to be available ("2027-01-31"); empty when none.
	// The store shows it to the month ("Available Jan 2027").
	LaunchDate string `json:"launch_date,omitempty"`
	// CustomerCap is how many one customer may pre-order, and WindowHours how long a buyer has to complete
	// the purchase once theirs is ready; 0 when the store doesn't say.
	CustomerCap int `json:"customer_cap,omitempty"`
	WindowHours int `json:"window_hours,omitempty"`
	// QueueFull is true when the store is taking no more pre-orders because every place in line is taken.
	QueueFull bool `json:"queue_full"`
}

type Product struct {
	ID    string
	Slug  string
	Name  string
	Title string
	// ShortTitle is the store's compact name ("UniFi Etherlighting Patch Cable",
	// where Title may carry a qualifier like "(10 GbE)"); empty when not given.
	ShortTitle string
	// Group is the title the store's category breadcrumbs file the product
	// under ("UniFi Patch Cables"). Products sharing one are presented as a unit.
	// Only the product endpoint carries breadcrumbs, so it is empty otherwise.
	Group string
	// Detailed is true when the product came from the product endpoint, which
	// has fields the category endpoint lacks.
	Detailed bool
	// Category is the store's category id (e.g. "switching-enterprise"), or the
	// id of the collection whose page listed the product, for a collection filed
	// in no category ("collection:apparel"); empty when unknown.
	Category string
	// Collection is the slug of the store collection the product belongs to;
	// products sharing one are presented by the store as a single product with a
	// choice between them. Empty when the product stands alone or it is unknown.
	Collection string
	// Tags are the store's labels for the product (e.g. "black-friday",
	// "feature:4k"), sorted and without duplicates. Nil means the response
	// didn't say, which is different from having no tags.
	Tags []string
	// SurchargeTypes names every kind of surcharge the store adds on top of
	// the base price (e.g. "Memory"), in the store's order and unfiltered, so
	// kinds we have never seen are kept. Nil means the response didn't say.
	SurchargeTypes []string
	// Specs is the product's technical specification, in the store's order, with
	// entries that have no value left out. Only the product endpoint carries it
	// (category pages have just a short grid summary), so it is nil for anything
	// else, and also when the response had no specification at all: nil means
	// "not told", where an empty slice means the store says there is none.
	Specs []Spec
	// Linked are the products the store offers with this one on its page (a Cloud Gateway's SSDs, a UPS's PDU),
	// each a separate product with a variant of its own. Category pages give them, with little more than a
	// name, a price and stock; nil means the response didn't say, which is different from having none.
	Linked []Product
	// LinkLabels names each linked product's choice by its id ("1 TB"), and LinkBaseLabel the choice of having
	// none of them ("No Storage"), as the store's page words them. Only the product endpoint gives them.
	LinkLabels    map[string]string
	LinkBaseLabel string
	// SpecsSkipped counts specification entries dropped for being malformed
	// (no feature id, an unknown kind, an unreadable flag), so the caller can
	// say so. Entries that are merely empty aren't counted.
	SpecsSkipped int
	Variants     []Variant
}

// UnlistedTag, followed by a region's id, is the tag with which the store keeps
// a product off that region's category pages, though its own page still works.
// In January 2027 it was on 40 of the 596 products we knew, 25 of them for the
// US, Canada, the EU and the UK alike: nearly all old models.
const UnlistedTag = "exclude-from-store-grid:"

// Unlisted reports whether the store keeps the product off region's category
// pages on purpose.
func (p *Product) Unlisted(region string) bool {
	return slices.Contains(p.Tags, UnlistedTag+region)
}

// Kinds of Spec.
const (
	SpecText  = "text"  // a free-text value ("400W", "2 x 2 (DL/UL MU-MIMO)")
	SpecFlag  = "flag"  // a yes/no feature; Value is "true" or "false"
	SpecGroup = "group" // a heading with no value of its own; other entries name it as their parent
)

// Spec is one entry of a product's technical specification.
type Spec struct {
	// SectionID, Section and SectionType say where the entry is shown: the
	// store's id and label for the section ("Hardware"), and its type
	// ("Standard", or "Overview" for the grid summary, which repeats features
	// that appear in other sections).
	SectionID   string `json:"section_id"`
	Section     string `json:"section"`
	SectionType string `json:"section_type"`
	// FeatureID is the store's id for the feature, stable across products and
	// time, unlike its label. It is unique within a section but not within a
	// product. ParentID is the FeatureID of the group the entry sits under, or
	// empty at the top level.
	FeatureID string `json:"feature_id"`
	ParentID  string `json:"parent_id,omitempty"`
	Label     string `json:"label"`
	Kind      string `json:"kind"`
	// Value is the display text for SpecText, "true" or "false" for SpecFlag,
	// and empty for SpecGroup. Note is the store's footnote for the entry.
	Value string `json:"value,omitempty"`
	Note  string `json:"note,omitempty"`
}

type build struct {
	id      string
	fetched time.Time
}

type Client struct {
	http      *http.Client
	userAgent string

	mu     sync.Mutex
	builds map[string]build // keyed by region base URL + path
	// etags is the ETag of each category page as last read, keyed by region
	// and category id, for FetchCategoryIfChanged.
	etags map[string]etag
}

// etag is a page's ETag and the URL it came from: a new buildId means a new
// URL, and the old tag says nothing about it.
type etag struct {
	url, tag string
}

func New(userAgent string) *Client {
	return &Client{
		http:      &http.Client{Timeout: 30 * time.Second},
		userAgent: userAgent,
		builds:    make(map[string]build),
		etags:     make(map[string]etag),
	}
}

// FetchProduct returns the current state of the product with the given slug.
func (c *Client) FetchProduct(ctx context.Context, region config.Region, slug string) (p *Product, err error) {
	err = c.withBuildID(ctx, region, func(id string) (bool, error) {
		var stale bool
		p, stale, err = c.fetchProduct(ctx, region, id, "/"+region.Path+"/products/"+url.PathEscape(slug), slug)
		return stale, err
	})
	return p, err
}

// Category is every product the store lists in a category family: the page for
// any one category also carries its sibling categories. A collection's page is
// a family of one.
type Category struct {
	// Subcategories are the ids of the categories on the page, in page order.
	Subcategories []string
	// Products are all the products on the page, each with Category set to the
	// subcategory that lists it.
	Products []Product
	// Skipped counts products left out because their data was incomplete (no
	// variants, or a variant missing its id or status).
	Skipped int
}

// FetchCategory returns every product on the page for the given category id,
// which must be a leaf category (the store redirects parent categories home), or
// a collection's id (category.Collection). One request covers the whole family,
// so it replaces a request per product. A collection the store files in a
// category is reported as not found: that category's page is the one to read.
func (c *Client) FetchCategory(ctx context.Context, region config.Region, categoryID string) (*Category, error) {
	return c.fetchCategoryPage(ctx, region, categoryID, false)
}

// FetchCategoryIfChanged is FetchCategory, but returns ErrNotModified when the
// page is the same as when this client last read it. The store answers such a
// request with an empty 304, so it costs next to nothing to ask often.
func (c *Client) FetchCategoryIfChanged(ctx context.Context, region config.Region, categoryID string) (*Category, error) {
	return c.fetchCategoryPage(ctx, region, categoryID, true)
}

func (c *Client) fetchCategoryPage(ctx context.Context, region config.Region, categoryID string, conditional bool) (cat *Category, err error) {
	err = c.withBuildID(ctx, region, func(id string) (bool, error) {
		var stale bool
		cat, stale, err = c.fetchCategory(ctx, region, id, categoryID, conditional)
		return stale, err
	})
	return cat, err
}

func (c *Client) fetchCategory(ctx context.Context, region config.Region, buildID, categoryID string, conditional bool) (*Category, bool, error) {
	u := fmt.Sprintf("%s/_next/data/%s/%s/%s.json", region.BaseURL, buildID, region.Path, category.PagePath(categoryID))
	key := region.ID + "/" + categoryID
	ifNoneMatch := ""
	if conditional {
		c.mu.Lock()
		if e := c.etags[key]; e.url == u {
			ifNoneMatch = e.tag
		}
		c.mu.Unlock()
	}
	body, tag, stale, err := c.fetchDataIf(ctx, u, ifNoneMatch)
	if err != nil {
		return nil, stale, err
	}
	// Remembered only once the page has parsed, below: a tag for a page we
	// couldn't read would have the next conditional fetch skip it.
	remember := func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if tag == "" {
			delete(c.etags, key)
		} else {
			c.etags[key] = etag{url: u, tag: tag}
		}
	}

	parse := parseCategory
	if _, ok := category.CollectionSlug(categoryID); ok {
		parse = parseCollection
	}
	cat, err := parse(body, categoryID)
	if err != nil {
		return nil, false, err
	}
	remember()
	return cat, false, nil
}

// parseCategory reads a category's page, which lists the products of every
// category in its family.
func parseCategory(body []byte, categoryID string) (*Category, error) {
	var page struct {
		PageProps struct {
			Redirect      string `json:"__N_REDIRECT"`
			SubCategories []struct {
				ID       string       `json:"id"`
				Products []rawProduct `json:"products"`
			} `json:"subCategories"`
		} `json:"pageProps"`
	}
	if err := json.Unmarshal(body, &page); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrSchema, err)
	}
	if r := page.PageProps.Redirect; r != "" {
		return nil, fmt.Errorf("%w: category %q redirects to %s", ErrNotFound, categoryID, r)
	}
	if len(page.PageProps.SubCategories) == 0 {
		return nil, fmt.Errorf("%w: category %q has no subcategories", ErrSchema, categoryID)
	}

	cat := &Category{}
	seen := make(map[string]bool)
	for _, sc := range page.PageProps.SubCategories {
		cat.Subcategories = append(cat.Subcategories, sc.ID)
		for i := range sc.Products {
			raw := &sc.Products[i]
			if seen[raw.ID] {
				continue
			}
			seen[raw.ID] = true
			p, err := convertProduct(raw)
			if err != nil {
				cat.Skipped++
				continue
			}
			p.Category = sc.ID
			cat.Products = append(cat.Products, *p)
		}
	}
	return cat, nil
}

// parseCollection reads a collection's page. It is the page of the collection's
// first product, and like any product page it lists every product in the
// collection, with the same fields a category page has. The page names the
// category the store files the collection in, if any; most have one, and that
// category's page already lists their products.
func parseCollection(body []byte, id string) (*Category, error) {
	var page struct {
		PageProps struct {
			Redirect string `json:"__N_REDIRECT"`
			Category struct {
				Current *struct {
					ID string `json:"id"`
				} `json:"currentCategory"`
			} `json:"category"`
			Collection struct {
				Products []rawProduct `json:"products"`
			} `json:"collection"`
		} `json:"pageProps"`
	}
	if err := json.Unmarshal(body, &page); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrSchema, err)
	}
	if r := page.PageProps.Redirect; r != "" {
		return nil, fmt.Errorf("%w: %q redirects to %s", ErrNotFound, id, r)
	}
	if c := page.PageProps.Category.Current; c != nil && c.ID != "" {
		return nil, fmt.Errorf("%w: %q is in category %q", ErrNotFound, id, c.ID)
	}
	if len(page.PageProps.Collection.Products) == 0 {
		return nil, fmt.Errorf("%w: %q has no products", ErrSchema, id)
	}

	cat := &Category{Subcategories: []string{id}}
	for i := range page.PageProps.Collection.Products {
		p, err := convertProduct(&page.PageProps.Collection.Products[i])
		if err != nil {
			cat.Skipped++
			continue
		}
		p.Category = id
		cat.Products = append(cat.Products, *p)
	}
	return cat, nil
}

// withBuildID runs fn with the region's buildId. If fn reports the buildId as
// stale (the store deployed since it was cached), it refreshes it and tries once more.
func (c *Client) withBuildID(ctx context.Context, region config.Region, fn func(buildID string) (stale bool, err error)) error {
	for refreshed := false; ; refreshed = true {
		id, err := c.buildID(ctx, region, refreshed)
		if err != nil {
			return err
		}
		stale, err := fn(id)
		if stale && !refreshed {
			continue
		}
		return err
	}
}

// fetchData GETs one Next.js data URL. stale is true when a 404 without the
// store's notFound marker suggests the buildId is outdated.
func (c *Client) fetchData(ctx context.Context, u string) (body []byte, stale bool, err error) {
	body, _, stale, err = c.fetchDataIf(ctx, u, "")
	return body, stale, err
}

// fetchDataIf is fetchData with an If-None-Match of ifNoneMatch, when not
// empty; a 304 is ErrNotModified. It also returns the response's ETag.
func (c *Client) fetchDataIf(ctx context.Context, u, ifNoneMatch string) (body []byte, tag string, stale bool, err error) {
	resp, err := c.request(ctx, u, "application/json", ifNoneMatch)
	if err != nil {
		return nil, "", false, err
	}
	switch resp.status {
	case http.StatusOK:
		return resp.body, resp.etag, false, nil
	case http.StatusNotModified:
		return nil, "", false, ErrNotModified
	case http.StatusNotFound:
		var nf struct {
			NotFound bool `json:"notFound"`
		}
		if json.Unmarshal(resp.body, &nf) == nil && nf.NotFound {
			return nil, "", false, ErrNotFound
		}
		return nil, "", true, &HTTPError{Status: resp.status, URL: u}
	default:
		return nil, "", false, &HTTPError{Status: resp.status, URL: u}
	}
}

// fetchProduct follows the store's in-body redirects (old slugs answer 200
// with __N_REDIRECT). stale is true when the buildId looks outdated.
func (c *Client) fetchProduct(ctx context.Context, region config.Region, buildID, path, slug string) (p *Product, stale bool, err error) {
	for hop := 0; hop <= maxRedirects; hop++ {
		u := fmt.Sprintf("%s/_next/data/%s%s.json", region.BaseURL, buildID, path)
		body, stale, err := c.fetchData(ctx, u)
		if err != nil {
			return nil, stale, err
		}

		var page struct {
			PageProps struct {
				Redirect         string `json:"__N_REDIRECT"`
				CurrentProductID string `json:"currentProductId"`
				Category         struct {
					Current struct {
						ID string `json:"id"`
					} `json:"currentCategory"`
					Breadcrumbs []struct {
						Title      string   `json:"title"`
						ProductIDs []string `json:"productIds"`
					} `json:"breadcrumbs"`
				} `json:"category"`
				Collection struct {
					Products []rawProduct `json:"products"`
					Sections []struct {
						Title       string   `json:"title"`
						ProductTags []string `json:"productTags"`
					} `json:"sections"`
				} `json:"collection"`
				LinkedProducts []rawProduct `json:"linkedProducts"`
			} `json:"pageProps"`
		}
		if err := json.Unmarshal(body, &page); err != nil {
			return nil, false, fmt.Errorf("%w: %v", ErrSchema, err)
		}
		if r := page.PageProps.Redirect; r != "" {
			if !strings.Contains(r, "/products/") {
				// How the store answers for a product it no longer has: it sends the page to the product's category.
				return nil, false, fmt.Errorf("%w: slug %q redirects to non-product %s", ErrNotFound, slug, r)
			}
			path = strings.SplitN(r, "?", 2)[0]
			continue
		}
		prod, stale, err := parseProduct(page.PageProps.CurrentProductID, page.PageProps.Collection.Products, slug)
		if prod != nil {
			prod.Category = page.PageProps.Category.Current.ID
			prod.Detailed = true
			if page.PageProps.LinkedProducts != nil {
				prod.Linked = offered(prod.Slug, convertLinked(page.PageProps.LinkedProducts))
				sections := make([]choiceSection, 0, len(page.PageProps.Collection.Sections))
				for _, sc := range page.PageProps.Collection.Sections {
					sections = append(sections, choiceSection{Title: sc.Title, Tags: sc.ProductTags})
				}
				prod.LinkBaseLabel, prod.LinkLabels = linkLabels(sections, prod.Tags, prod.Linked)
			}
			for _, b := range page.PageProps.Category.Breadcrumbs {
				if slices.Contains(b.ProductIDs, prod.ID) {
					prod.Group = b.Title
					break
				}
			}
		}
		return prod, stale, err
	}
	return nil, false, fmt.Errorf("%w: too many redirects for slug %q", ErrSchema, slug)
}

type rawMoney struct {
	Amount   *int64 `json:"amount"`
	Currency string `json:"currency"`
}

type rawProduct struct {
	ID         string `json:"id"`
	Slug       string `json:"slug"`
	Name       string `json:"name"`
	Title      string `json:"title"`
	ShortTitle string `json:"shortTitle"`
	// The store shows products sharing a collection slug as one page with a
	// choice between them. Either field may carry it.
	ProCollectionSlug            string `json:"proCollectionSlug"`
	OrganizationalCollectionSlug string `json:"organizationalCollectionSlug"`
	Tags                         []struct {
		Name string `json:"name"`
	} `json:"tags"`
	SurchargeTypes []string `json:"productSurchargeTypes"`
	// LinkedProducts are other products sold with this one; only category pages carry them.
	LinkedProducts []rawProduct `json:"linkedProducts"`
	// TechnicalSpecification is on both endpoints, but category pages carry only
	// the grid summary, so only parseProduct reads it.
	TechnicalSpecification *rawSpecs `json:"technicalSpecification"`
	// Options are the choices a buyer makes (Color, Length, ...) in the order the
	// store shows them; each variant picks one value per option.
	Options []struct {
		Values []struct {
			ID    string `json:"id"`
			Title string `json:"title"`
		} `json:"values"`
	} `json:"options"`
	Variants []struct {
		ID  string `json:"id"`
		SKU string `json:"sku"`
		// Title is only on the product endpoint; category pages omit it.
		Title          string    `json:"title"`
		OptionValueIDs []string  `json:"optionValueIds"`
		Status         string    `json:"status"`
		Price          *rawMoney `json:"displayPrice"`
		RegularPrice   *rawMoney `json:"displayRegularPrice"`
		// The price including surcharges, which the store shows as a smaller secondary price.
		PriceWithSurcharges *rawMoney `json:"displayPriceWithSurcharges"`
		RestockETA          *string   `json:"restockEtaAt"`
		SoldOutAt           *string   `json:"soldOutAt"`
		PreOrderQueueFull   *bool     `json:"isPreOrderQueueFull"`
		PreOrderCustomerCap *int      `json:"preOrderCustomerCap"`
		PreOrderWindowHours *int      `json:"preOrderPurchaseWindowHours"`
		PreOrderLaunchDate  *string   `json:"preOrderLaunchDate"`
	} `json:"variants"`
}

func parseProduct(currentID string, products []rawProduct, slug string) (*Product, bool, error) {
	var raw *rawProduct
	for i := range products {
		if (currentID != "" && products[i].ID == currentID) || (currentID == "" && products[i].Slug == slug) {
			raw = &products[i]
			break
		}
	}
	if raw == nil {
		return nil, false, fmt.Errorf("%w: no product %q in response", ErrSchema, slug)
	}
	p, err := convertProduct(raw)
	if p != nil {
		p.Specs, p.SpecsSkipped = convertSpecs(raw.TechnicalSpecification)
	}
	return p, false, err
}

// convertProduct turns the store's JSON for one product into a Product,
// rejecting data too incomplete to track.
func convertProduct(raw *rawProduct) (*Product, error) {
	if len(raw.Variants) == 0 {
		return nil, fmt.Errorf("%w: product %q has no variants", ErrSchema, raw.Slug)
	}

	p := &Product{ID: raw.ID, Slug: raw.Slug, Name: raw.Name, Title: raw.Title, ShortTitle: raw.ShortTitle, Collection: raw.ProCollectionSlug}
	if p.Collection == "" {
		p.Collection = raw.OrganizationalCollectionSlug
	}
	if raw.Tags != nil {
		p.Tags = []string{}
		for _, t := range raw.Tags {
			// Sort weights are per-product numbers the store orders its pages by,
			// not labels anyone would filter on.
			if t.Name == "" || strings.Contains(t.Name, "-sort-weight:") || slices.Contains(p.Tags, t.Name) {
				continue
			}
			p.Tags = append(p.Tags, t.Name)
		}
		slices.Sort(p.Tags)
	}
	if raw.SurchargeTypes != nil {
		p.SurchargeTypes = []string{}
		for _, t := range raw.SurchargeTypes {
			if t != "" && !slices.Contains(p.SurchargeTypes, t) {
				p.SurchargeTypes = append(p.SurchargeTypes, t)
			}
		}
	}
	if raw.LinkedProducts != nil {
		p.Linked = offered(raw.Slug, convertLinked(raw.LinkedProducts))
	}
	for _, v := range raw.Variants {
		if v.ID == "" || v.Status == "" {
			return nil, fmt.Errorf("%w: variant of %q missing id or status", ErrSchema, raw.Slug)
		}
		label, resolved := optionLabel(raw, v.OptionValueIDs)
		title := label
		if !resolved {
			title = v.Title
		}
		pv := Variant{ID: v.ID, SKU: v.SKU, Title: title, Status: v.Status}
		pv.Price = money(v.Price)
		pv.RegularPrice = money(v.RegularPrice)
		pv.PriceWithSurcharges = money(v.PriceWithSurcharges)
		if v.RestockETA != nil {
			pv.RestockETA = *v.RestockETA
		}
		// One we can't read is left unknown rather than failing the product: nothing but backfilling missed
		// restocks depends on it.
		if v.SoldOutAt != nil {
			pv.SoldOutAt, _ = time.Parse(time.RFC3339Nano, *v.SoldOutAt)
		}
		pv.PreOrder = PreOrder{
			LaunchDate:  deref(v.PreOrderLaunchDate),
			CustomerCap: max(deref(v.PreOrderCustomerCap), 0),
			WindowHours: max(deref(v.PreOrderWindowHours), 0),
			QueueFull:   deref(v.PreOrderQueueFull),
		}
		p.Variants = append(p.Variants, pv)
	}
	return p, nil
}

// optionLabel names a variant by the option values it picks, in the store's
// option order ("White / 0.2 m / 10-Pack"). Both endpoints carry the options, so
// unlike the variant's own title, which only the product endpoint has, this reads
// the same whichever one we asked. An option with a single value is left out: it
// tells variants nothing apart ("White" on a cabinet sold only in white), and
// the product's own title says what does. resolved is false when the ids match
// no option value, so the caller falls back to the store's title; it is true,
// with an empty label, when every value picked was a lone one.
func optionLabel(raw *rawProduct, ids []string) (label string, resolved bool) {
	var parts []string
	for _, o := range raw.Options {
		for _, val := range o.Values {
			if val.Title != "" && slices.Contains(ids, val.ID) {
				resolved = true
				if len(o.Values) > 1 {
					parts = append(parts, val.Title)
				}
				break
			}
		}
	}
	return strings.Join(parts, " / "), resolved
}

// deref is what p points to, or the zero value for nil.
func deref[T any](p *T) T {
	if p == nil {
		var zero T
		return zero
	}
	return *p
}

func money(m *rawMoney) *Money {
	if m == nil || m.Amount == nil {
		return nil
	}
	return &Money{Amount: *m.Amount, Currency: m.Currency}
}

// buildID returns the region's current Next.js buildId, scraping it from the
// storefront's HTML when uncached, expired, or force-refreshed.
func (c *Client) buildID(ctx context.Context, region config.Region, force bool) (string, error) {
	key := region.BaseURL + "/" + region.Path
	c.mu.Lock()
	b, ok := c.builds[key]
	c.mu.Unlock()
	if ok && !force && time.Since(b.fetched) < buildIDTTL {
		return b.id, nil
	}

	u := key
	body, status, err := c.get(ctx, u, "text/html")
	if err != nil {
		return "", err
	}
	if status != http.StatusOK {
		return "", &HTTPError{Status: status, URL: u}
	}
	m := buildIDRe.FindSubmatch(body)
	if m == nil {
		return "", fmt.Errorf("%w: no buildId in %s", ErrSchema, u)
	}
	id := string(m[1])

	c.mu.Lock()
	c.builds[key] = build{id: id, fetched: time.Now()}
	c.mu.Unlock()
	return id, nil
}

// get returns the body and status for any HTTP response, erroring only on
// transport failures and on blocked/rate-limited statuses.
func (c *Client) get(ctx context.Context, u, accept string) ([]byte, int, error) {
	resp, err := c.request(ctx, u, accept, "")
	if err != nil {
		return nil, 0, err
	}
	return resp.body, resp.status, nil
}

// response is what request read: the status, the decoded body and the ETag.
type response struct {
	status int
	body   []byte
	etag   string
}

// request GETs u, conditionally when ifNoneMatch isn't empty. A blocking
// status is returned as an *HTTPError; any other status is the caller's to judge.
func (c *Client) request(ctx context.Context, u, accept, ifNoneMatch string) (*response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", c.userAgent)
	req.Header.Set("Accept", accept)
	// Setting this ourselves turns off net/http's transparent gzip, so decode
	// the response by hand. The store's JSON shrinks about 9x.
	req.Header.Set("Accept-Encoding", "gzip, deflate")
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	he := &HTTPError{Status: resp.StatusCode, URL: u}
	if he.Blocked() {
		he.RetryAfter = parseRetryAfter(resp.Header.Get("Retry-After"), time.Now())
		return nil, he
	}
	out := &response{status: resp.StatusCode, etag: resp.Header.Get("ETag")}
	if resp.StatusCode == http.StatusNotModified {
		return out, nil
	}

	r, err := decodedBody(resp)
	if err != nil {
		return nil, err
	}
	// The limit applies after decompression, so a tiny compressed body can't balloon.
	if out.body, err = io.ReadAll(io.LimitReader(r, maxBody)); err != nil {
		return nil, err
	}
	return out, nil
}

// decodedBody undoes the response's Content-Encoding. "deflate" is zlib-wrapped
// per the HTTP spec, but some servers send a bare deflate stream, so check.
func decodedBody(resp *http.Response) (io.Reader, error) {
	switch enc := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Encoding"))); enc {
	case "", "identity":
		return resp.Body, nil
	case "gzip", "x-gzip":
		return gzip.NewReader(resp.Body)
	case "deflate":
		br := bufio.NewReader(resp.Body)
		if h, err := br.Peek(2); err == nil && h[0]&0x0f == 8 && (int(h[0])<<8|int(h[1]))%31 == 0 {
			return zlib.NewReader(br)
		}
		return flate.NewReader(br), nil
	default:
		return nil, fmt.Errorf("unsupported Content-Encoding %q from %s", enc, resp.Request.URL)
	}
}

// convertLinked turns the store's linked products into Products, leaving out any too incomplete to track.
func convertLinked(raws []rawProduct) []Product {
	out := []Product{}
	for i := range raws {
		l := &raws[i]
		// A linked product has no title of its own here, so its name (the SKU, as the store calls it) stands in.
		lp, err := convertProduct(&rawProduct{ID: l.ID, Slug: l.Slug, Name: l.Name, Title: l.Name, Variants: l.Variants})
		if err != nil || lp.ID == "" || lp.Slug == "" {
			continue
		}
		for j := range lp.Variants {
			if lp.Variants[j].Title == "" {
				lp.Variants[j].Title = l.Name
			}
		}
		out = append(out, *lp)
	}
	return out
}

// choiceSection is one choice the store's collection page offers: a title ("1 TB") and the product tags that pick it.
type choiceSection struct {
	Title string
	Tags  []string
}

// linkLabels names the choices on a product's page. The store marks a linked product's choice with a tag
// that is the end of its slug (the tag "ssd-1tb" for "uacc-ssd-1tb"), and the choice of none of them with
// the tags of the product itself, the most specific such section ("No Storage" over the plain "Gateway").
func linkLabels(sections []choiceSection, baseTags []string, linked []Product) (base string, labels map[string]string) {
	labels = map[string]string{}
	taken := map[int]bool{}
	for _, l := range linked {
		for i, sc := range sections {
			if sc.Title != "" && slices.ContainsFunc(sc.Tags, func(t string) bool { return t != "" && (l.Slug == t || strings.HasSuffix(l.Slug, "-"+t)) }) {
				labels[l.ID] = sc.Title
				taken[i] = true
				break
			}
		}
	}
	best, tie := -1, false
	for i, sc := range sections {
		if taken[i] || sc.Title == "" || len(sc.Tags) == 0 {
			continue
		}
		if !slices.ContainsFunc(sc.Tags, func(t string) bool { return !slices.Contains(baseTags, t) }) {
			switch {
			case best < 0 || len(sc.Tags) > len(sections[best].Tags):
				best, tie = i, false
			case len(sc.Tags) == len(sections[best].Tags):
				tie = true
			}
		}
	}
	if best >= 0 && !tie {
		base = sections[best].Title
	}
	return base, labels
}

// offeredLinks is which linked products the store's page actually offers with a product, by the product's
// slug without its region suffix. The data lists more than that (the UPS 2U Pro and the Cloud Gateway Max
// list the same PDU and SSDs, and the store doesn't offer them there), so the choice is made in the
// storefront's own code, and is repeated here.
var offeredLinks = map[string][]string{
	"ucg-max-ns": {"uacc-ssd-1tb", "uacc-ssd-2tb"},
	"ucg-fiber":  {"uacc-ssd-1tb", "uacc-ssd-2tb"},
	"ups-2u":     {"usp-pdu-pro"},
}

// offered keeps the linked products the store offers with the product of this slug. Nil stays nil: not told.
func offered(slug string, linked []Product) []Product {
	if linked == nil {
		return nil
	}
	base := strings.TrimSuffix(strings.TrimSuffix(slug, "-us"), "-eu")
	out := []Product{}
	for _, l := range linked {
		if slices.Contains(offeredLinks[base], l.Slug) {
			out = append(out, l)
		}
	}
	return out
}
