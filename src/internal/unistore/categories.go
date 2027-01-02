package unistore

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"slices"

	"github.com/jakerobb/restock-radar/internal/category"
	"github.com/jakerobb/restock-radar/internal/config"
)

// CategoryIDs are the category ids a region's store mentions, from two places,
// and the collections and products its home page links to. Neither place is an official list,
// so each is reported separately: an empty one means the store changed shape and
// that source needs another look.
type CategoryIDs struct {
	// Linked are the categories the home page links to. They are curated, and
	// include parents ("all-switching") and pages that aren't categories.
	Linked []string
	// Listed is the category enum in the site's JavaScript bundle, which also
	// names categories a region has no page for.
	Listed []string
	// Collections are the collections the home page links to, as the ids they
	// are tracked under ("collection:apparel"). Most belong to a category, whose
	// page already lists their products; a region may link none.
	Collections []string
	// Products are the slugs of the products the home page links to. Some are on
	// no category page, and some have no page of their own.
	Products []string
}

var (
	categoryLinkRe   = regexp.MustCompile(`/category/([a-z0-9]+(?:-[a-z0-9]+)*)`)
	collectionLinkRe = regexp.MustCompile(`/collections/([a-z0-9]+(?:-[a-z0-9]+)*)`)
	appBundleRe      = regexp.MustCompile(`src="([^"]*/_next/static/chunks/pages/_app-[\w-]+\.js)"`)
	// One member of a minified TypeScript enum: `r.WiFiWall="wifi-wall"`.
	enumMemberRe = regexp.MustCompile(`\.\w+="([a-z0-9]+(?:-[a-z0-9]+)*)"`)
	// What separates two members of the same enum: `,r`.
	enumGapRe = regexp.MustCompile(`^,[\w$]+$`)
)

// enumAnchors are long-standing category ids that tell the category enum apart
// from every other enum in the bundle.
var enumAnchors = []string{"switching-enterprise", "wifi-flagship", "cloud-gateways-compact"}

// FetchCategoryIDs reads the region's home page and the JavaScript bundle it
// loads for the category ids and collections they mention.
func (c *Client) FetchCategoryIDs(ctx context.Context, region config.Region) (CategoryIDs, error) {
	var out CategoryIDs
	page := region.BaseURL + "/" + region.Path
	home, err := c.getOK(ctx, page, "text/html")
	if err != nil {
		return out, err
	}
	for _, m := range categoryLinkRe.FindAllSubmatch(home, -1) {
		out.Linked = append(out.Linked, string(m[1]))
	}
	slices.Sort(out.Linked)
	out.Linked = slices.Compact(out.Linked)
	for _, m := range collectionLinkRe.FindAllSubmatch(home, -1) {
		out.Collections = append(out.Collections, category.Collection(string(m[1])))
	}
	slices.Sort(out.Collections)
	out.Collections = slices.Compact(out.Collections)

	// Under the region's own path, since the store's image addresses have
	// /products/ in them too.
	productLinkRe := regexp.MustCompile(`"/` + regexp.QuoteMeta(region.Path) + `/(?:[a-z0-9-]+/)*products/([a-z0-9]+(?:-[a-z0-9]+)*)["?#]`)
	for _, m := range productLinkRe.FindAllSubmatch(home, -1) {
		out.Products = append(out.Products, string(m[1]))
	}
	slices.Sort(out.Products)
	out.Products = slices.Compact(out.Products)

	js, err := c.appBundle(ctx, page, home)
	if err != nil {
		return out, err
	}
	out.Listed = categoryEnum(js)
	return out, nil
}

// appBundle returns the JavaScript bundle that home, the HTML of the page at
// pageURL, loads on every page, or nil when it names none.
func (c *Client) appBundle(ctx context.Context, pageURL string, home []byte) ([]byte, error) {
	m := appBundleRe.FindSubmatch(home)
	if m == nil {
		return nil, nil
	}
	base, err := url.Parse(pageURL)
	if err != nil {
		return nil, err
	}
	ref, err := url.Parse(string(m[1]))
	if err != nil {
		return nil, nil
	}
	return c.getOK(ctx, base.ResolveReference(ref).String(), "*/*")
}

func (c *Client) getOK(ctx context.Context, u, accept string) ([]byte, error) {
	body, status, err := c.get(ctx, u, accept)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, &HTTPError{Status: status, URL: u}
	}
	return body, nil
}

// categoryEnum returns the members of the enum holding the category ids, or nil.
func categoryEnum(js []byte) []string {
	var run []string
	end := 0
	isCategories := func() bool {
		return slices.ContainsFunc(enumAnchors, func(a string) bool { return slices.Contains(run, a) })
	}
	for _, m := range enumMemberRe.FindAllSubmatchIndex(js, -1) {
		if len(run) > 0 && (m[0]-end > 8 || !enumGapRe.Match(js[end:m[0]])) {
			if isCategories() {
				return run
			}
			run = nil
		}
		run = append(run, string(js[m[2]:m[3]]))
		end = m[1]
	}
	if isCategories() {
		return run
	}
	return nil
}
