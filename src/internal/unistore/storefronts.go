package unistore

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
)

// Storefront is a regional store that the store's own code lists, open or not.
type Storefront struct {
	ID  string // the store's region id ("ph")
	URL string // its address, without a language ("https://ph.store.ui.com/ph")
}

// One entry of the store's list of regional addresses in its JavaScript
// bundle: `ph:{type:"basic",baseUrl:"https://ph.store.ui.com/ph",...`. The
// bundle has the same kind of list for other sites, on other hosts.
var storefrontRe = regexp.MustCompile(`[{,]"?([\w-]+)"?:\{type:"basic",baseUrl:"(https://(?:[\w-]+\.)?store\.ui\.com/[\w-]+)"`)

// FetchStorefronts reads the store's list of regional stores from the
// JavaScript bundle region's home page loads. An empty list means the store
// changed shape, not that it has no regions.
func (c *Client) FetchStorefronts(ctx context.Context, region config.Region) ([]Storefront, error) {
	page := region.BaseURL + "/" + region.Path
	home, err := c.getOK(ctx, page, "text/html")
	if err != nil {
		return nil, err
	}
	js, err := c.appBundle(ctx, page, home)
	if err != nil {
		return nil, err
	}
	var out []Storefront
	seen := map[string]bool{}
	for _, m := range storefrontRe.FindAllSubmatch(js, -1) {
		id := string(m[1])
		// The list's fallback for an unknown region repeats the US.
		if id == "defaultRegion" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, Storefront{ID: id, URL: string(m[2])})
	}
	return out, nil
}

// StorefrontOpen reports whether a regional store is open. An open store's
// address leads to its own pages (mx to mx/es); one that is listed but not open
// redirects to the US store, as an address the store has never heard of does.
// Any other failure to answer is an error: it doesn't say either way.
func (c *Client) StorefrontOpen(ctx context.Context, s Storefront) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.URL, nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("User-Agent", c.userAgent)
	req.Header.Set("Accept", "text/html")
	// The redirect is the answer, so don't follow it.
	hc := *c.http
	hc.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := hc.Do(req)
	if err != nil {
		return false, err
	}
	_ = resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
		return true, nil
	case http.StatusNotFound, http.StatusGone:
		return false, nil
	case http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther, http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
		to, err := resp.Location()
		if err != nil {
			return false, err
		}
		own, err := url.Parse(s.URL)
		if err != nil {
			return false, err
		}
		return to.Host == own.Host && (to.Path == own.Path || strings.HasPrefix(to.Path, own.Path+"/")), nil
	default:
		return false, &HTTPError{Status: resp.StatusCode, URL: s.URL, RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After"), time.Now())}
	}
}
