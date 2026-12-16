package unistore

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
)

const productJSON = `{"pageProps":{"currentProductId":"p1","category":{"currentCategory":{"id":"c1"},"breadcrumbs":[
	{"title":"Others","productIds":["other"]},{"title":"Widgets","productIds":["p1","p1"]}]},"collection":{"products":[
	{"id":"other","slug":"other","name":"Other","title":"Other","variants":[]},
	{"id":"p1","slug":"widget","name":"Widget","title":"Widget Title","shortTitle":"Widget","variants":[
		{"id":"v1","sku":"W-1","title":"US","status":"SoldOut","displayPrice":{"amount":10900,"currency":"USD"},
		 "displayRegularPrice":null,"restockEtaAt":null}]}]}}}`

// A product page that sells SSDs with the product, and words the choices in its collection sections.
const gatewayJSON = `{"pageProps":{"currentProductId":"g1","category":{"currentCategory":{"id":"c1"},"breadcrumbs":[]},
	"collection":{"sections":[{"title":"Gateway","productTags":["gw"]},{"title":"No Storage","productTags":["gw","gw-ns"]},{"title":"1 TB","productTags":["gw","ssd-1tb"]}],
	"products":[{"id":"g1","slug":"ucg-fiber","name":"GW","title":"Gateway","tags":[{"name":"gw"},{"name":"gw-ns"}],"variants":[
		{"id":"gv","sku":"GW","status":"Available","displayPrice":{"amount":27900,"currency":"USD"}}]}]},
	"linkedProducts":[{"id":"s1","slug":"uacc-ssd-1tb","name":"UACC-SSD-1TB","variants":[
		{"id":"sv","sku":"UACC-SSD-1TB","status":"Available","displayPrice":{"amount":39000,"currency":"USD"}}]}]}}`

func newTestServer(t *testing.T, currentBuild *string) (*httptest.Server, config.Region) {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/us/en", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`<html>..."buildId":"` + *currentBuild + `"...</html>`))
	})
	mux.HandleFunc("/_next/data/{build}/us/en/products/{slug}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("build") != *currentBuild {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{}`))
			return
		}
		switch r.PathValue("slug") {
		case "widget.json":
			_, _ = w.Write([]byte(productJSON))
		case "gateway.json":
			_, _ = w.Write([]byte(gatewayJSON))
		case "old-widget.json":
			_, _ = w.Write([]byte(`{"pageProps":{"__N_REDIRECT":"/us/en/products/widget","__N_REDIRECT_STATUS":307}}`))
		case "category-thing.json":
			_, _ = w.Write([]byte(`{"pageProps":{"__N_REDIRECT":"/us/en/category/x"}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"notFound":true}`))
		}
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, config.Region{ID: "us", BaseURL: srv.URL, Path: "us/en"}
}

func TestFetchProduct(t *testing.T) {
	build := "b1"
	_, region := newTestServer(t, &build)
	c := New("test")

	p, err := c.FetchProduct(context.Background(), region, "widget")
	if err != nil {
		t.Fatal(err)
	}
	if p.ID != "p1" || len(p.Variants) != 1 {
		t.Fatalf("unexpected product: %+v", p)
	}
	if p.ShortTitle != "Widget" || p.Group != "Widgets" || !p.Detailed {
		t.Errorf("short title %q, group %q, detailed %v", p.ShortTitle, p.Group, p.Detailed)
	}
	v := p.Variants[0]
	if v.Status != "SoldOut" || v.Price == nil || v.Price.Amount != 10900 || v.RegularPrice != nil {
		t.Errorf("unexpected variant: %+v", v)
	}
}

func TestFetchProductFollowsRedirect(t *testing.T) {
	build := "b1"
	_, region := newTestServer(t, &build)
	p, err := New("test").FetchProduct(context.Background(), region, "old-widget")
	if err != nil {
		t.Fatal(err)
	}
	if p.Slug != "widget" {
		t.Errorf("got slug %q", p.Slug)
	}
}

func TestFetchProductRefreshesStaleBuildID(t *testing.T) {
	build := "b1"
	_, region := newTestServer(t, &build)
	c := New("test")
	if _, err := c.FetchProduct(context.Background(), region, "widget"); err != nil {
		t.Fatal(err)
	}
	build = "b2" // store deploys
	if _, err := c.FetchProduct(context.Background(), region, "widget"); err != nil {
		t.Fatalf("should recover from a stale buildId: %v", err)
	}
}

func TestFetchProductErrors(t *testing.T) {
	build := "b1"
	_, region := newTestServer(t, &build)
	c := New("test")

	if _, err := c.FetchProduct(context.Background(), region, "nope"); !errors.Is(err, ErrNotFound) {
		t.Errorf("want ErrNotFound, got %v", err)
	}
	// The store sends a product it no longer has to its category.
	if _, err := c.FetchProduct(context.Background(), region, "category-thing"); !errors.Is(err, ErrNotFound) {
		t.Errorf("want ErrNotFound, got %v", err)
	}
}

func TestBlockedStatus(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "30")
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer srv.Close()

	_, err := New("test").FetchProduct(context.Background(), config.Region{BaseURL: srv.URL, Path: "us/en"}, "widget")
	var he *HTTPError
	if !errors.As(err, &he) || !he.Blocked() || he.RetryAfter.Seconds() != 30 {
		t.Fatalf("want blocked HTTPError with Retry-After, got %v", err)
	}
}

func TestParseRetryAfter(t *testing.T) {
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	for header, want := range map[string]time.Duration{
		"":                                 0,
		"30":                               30 * time.Second,
		" 120 ":                            2 * time.Minute,
		"0":                                0,
		"-5":                               0,
		"1.5":                              0, // not a whole number of seconds, nor a date
		"soon":                             0,
		"999999999999":                     maxRetryAfter,
		"Thu, 03 Dec 2026 12:10:00 GMT":    10 * time.Minute,
		"Thu, 03 Dec 2026 11:59:00 GMT":    0, // already past
		"Fri, 04 Dec 2026 12:00:00 GMT":    maxRetryAfter,
		"Thursday, 03-Dec-26 12:01:00 GMT": time.Minute, // RFC 850, which HTTP still accepts
	} {
		if got := parseRetryAfter(header, now); got != want {
			t.Errorf("parseRetryAfter(%q) = %v, want %v", header, got, want)
		}
	}
}

func TestBlockedStatusWithRetryAfterDate(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", time.Now().Add(90*time.Second).UTC().Format(http.TimeFormat))
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	_, err := New("test").FetchProduct(context.Background(), config.Region{BaseURL: srv.URL, Path: "us/en"}, "widget")
	var he *HTTPError
	if !errors.As(err, &he) || !he.Blocked() || he.RetryAfter < 85*time.Second || he.RetryAfter > 90*time.Second {
		t.Fatalf("want blocked HTTPError with about 90s Retry-After, got %v (%v)", err, he)
	}
}

const categoryJSON = `{"pageProps":{"subCategories":[
	{"id":"cat-a","products":[
		{"id":"p1","slug":"widget","name":"Widget","title":"Widget Title","shortTitle":"Widget","variants":[
			{"id":"v1","sku":"W-1","title":"US","status":"SoldOut","displayPrice":{"amount":10900,"currency":"USD"},
			 "displayRegularPrice":null,"restockEtaAt":null}]},
		{"id":"empty","slug":"empty","name":"Empty","title":"Empty","variants":[]}]},
	{"id":"cat-b","products":[
		{"id":"p2","slug":"gadget","name":"Gadget","title":"Gadget","variants":[
			{"id":"v2","sku":"G-1","title":"US","status":"Available","displayPrice":{"amount":500,"currency":"USD"},
			 "displayRegularPrice":null,"restockEtaAt":null}]},
		{"id":"p1","slug":"widget","name":"Widget","title":"Widget Title","shortTitle":"Widget","variants":[]}]}]}}`

// newCategoryServer serves categoryJSON, encoding it as the request allows
// (or as forced, to cover encodings the client didn't ask for).
func newCategoryServer(t *testing.T, force string) (config.Region, *[]string) {
	t.Helper()
	var encodings []string
	mux := http.NewServeMux()
	mux.HandleFunc("/us/en", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`..."buildId":"b1"...`))
	})
	mux.HandleFunc("/_next/data/b1/us/en/category/{id}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("id") != "cat-a.json" {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"notFound":true}`))
			return
		}
		ae := r.Header.Get("Accept-Encoding")
		encodings = append(encodings, ae)
		enc := force
		if enc == "" {
			switch {
			case strings.Contains(ae, "deflate"):
				enc = "deflate"
			case strings.Contains(ae, "gzip"):
				enc = "gzip"
			}
		}
		var buf bytes.Buffer
		switch enc {
		case "gzip":
			zw := gzip.NewWriter(&buf)
			_, _ = zw.Write([]byte(categoryJSON))
			_ = zw.Close()
		case "deflate":
			zw := zlib.NewWriter(&buf)
			_, _ = zw.Write([]byte(categoryJSON))
			_ = zw.Close()
		case "raw-deflate":
			zw, _ := flate.NewWriter(&buf, flate.DefaultCompression)
			_, _ = zw.Write([]byte(categoryJSON))
			_ = zw.Close()
			enc = "deflate"
		default:
			buf.WriteString(categoryJSON)
		}
		if enc != "" {
			w.Header().Set("Content-Encoding", enc)
		}
		_, _ = w.Write(buf.Bytes())
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return config.Region{ID: "us", BaseURL: srv.URL, Path: "us/en"}, &encodings
}

func TestFetchCategory(t *testing.T) {
	for _, enc := range []string{"", "gzip", "deflate", "raw-deflate", "identity"} {
		t.Run("encoding="+enc, func(t *testing.T) {
			region, asked := newCategoryServer(t, enc)
			cat, err := New("test").FetchCategory(context.Background(), region, "cat-a")
			if err != nil {
				t.Fatal(err)
			}
			if got := strings.Join(cat.Subcategories, ","); got != "cat-a,cat-b" {
				t.Errorf("subcategories: %s", got)
			}
			// "empty" has no variants and p1 repeats (without variants) under cat-b.
			if len(cat.Products) != 2 || cat.Skipped != 1 {
				t.Fatalf("want 2 products and 1 skipped, got %+v", cat)
			}
			if p := cat.Products[0]; p.ID != "p1" || p.Category != "cat-a" || p.Variants[0].Price.Amount != 10900 {
				t.Errorf("unexpected first product: %+v", p)
			}
			if p := cat.Products[1]; p.ID != "p2" || p.Category != "cat-b" {
				t.Errorf("a product takes the category listing it: %+v", p)
			}
			if len(*asked) != 1 || !strings.Contains((*asked)[0], "deflate") || !strings.Contains((*asked)[0], "gzip") {
				t.Errorf("should advertise gzip and deflate, sent %q", *asked)
			}
		})
	}
}

func TestFetchCategoryErrors(t *testing.T) {
	region, _ := newCategoryServer(t, "")
	c := New("test")
	if _, err := c.FetchCategory(context.Background(), region, "nope"); !errors.Is(err, ErrNotFound) {
		t.Errorf("want ErrNotFound, got %v", err)
	}

	build := "b1"
	_, productRegion := newTestServer(t, &build)
	// The product test server answers category paths with a 404 that lacks the notFound marker.
	if _, err := c.FetchCategory(context.Background(), productRegion, "x"); err == nil {
		t.Error("an unexpected 404 should be an error")
	}
}

// collectionJSON is the shape of a collection's page, trimmed from the US
// store's apparel: the page of its first product, filed in no category.
const collectionJSON = `{"pageProps":{"currentProductId":"hoodie","category":{"currentCategory":null,"breadcrumbs":[]},
	"collection":{"slug":"apparel","products":[
		{"id":"hoodie","slug":"ui-hoodie","name":"UA-HD23-BLK","title":"UI Hoodie","shortTitle":"UI Hoodie","proCollectionSlug":"apparel",
		 "options":[{"id":"size","title":"Size","values":[{"id":"s","title":"S"},{"id":"m","title":"M"}]}],
		 "variants":[
			{"id":"hs","sku":"UA-HD23-BLK-S","title":"S","status":"Available","optionValueIds":["s"],"displayPrice":{"amount":4000,"currency":"USD"}},
			{"id":"hm","sku":"UA-HD23-BLK-M","title":"M","status":"SoldOut","optionValueIds":["m"],"displayPrice":{"amount":4000,"currency":"USD"}}]},
		{"id":"beanie","slug":"ui-beanie","name":"UA-B23-BLK","title":"UI Beanie","proCollectionSlug":"apparel","variants":[
			{"id":"b","sku":"UA-B23-BLK","title":"Default","status":"SoldOut","optionValueIds":[],"displayPrice":{"amount":1500,"currency":"USD"}}]},
		{"id":"empty","slug":"empty","name":"Empty","title":"Empty","variants":[]}]}}}`

func TestFetchCollection(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/us/en", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`..."buildId":"b1"...`))
	})
	pages := map[string]string{
		"apparel.json": collectionJSON,
		// Most collections are filed in a category, whose page lists them.
		"usw-industrial.json": `{"pageProps":{"category":{"currentCategory":{"id":"switching-utility"}},
			"collection":{"products":[{"id":"x","slug":"usw-industrial-din-8","variants":[{"id":"v","status":"Available"}]}]}}}`,
		// Some send the browser to their category's page.
		"cloud-gateway-max.json": `{"pageProps":{"__N_REDIRECT":"/us/en/category/cloud-gateways-compact/collections/cloud-gateway-max/products/ucg-max"}}`,
	}
	mux.HandleFunc("/_next/data/b1/us/en/collections/{file}", func(w http.ResponseWriter, r *http.Request) {
		body, ok := pages[r.PathValue("file")]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"notFound":true}`))
			return
		}
		_, _ = w.Write([]byte(body))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	region := config.Region{ID: "us", BaseURL: srv.URL, Path: "us/en"}
	c := New("test")

	cat, err := c.FetchCategory(context.Background(), region, "collection:apparel")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(cat.Subcategories, []string{"collection:apparel"}) || len(cat.Products) != 2 || cat.Skipped != 1 {
		t.Fatalf("want the collection's 2 products and 1 skipped, got %+v", cat)
	}
	hoodie := cat.Products[0]
	if hoodie.Slug != "ui-hoodie" || hoodie.Category != "collection:apparel" || hoodie.Collection != "apparel" || hoodie.Detailed {
		t.Errorf("unexpected hoodie: %+v", hoodie)
	}
	if v := hoodie.Variants; len(v) != 2 || v[0].Title != "S" || v[1].Status != "SoldOut" || v[0].Price.Amount != 4000 {
		t.Errorf("unexpected hoodie variants: %+v", v)
	}
	if p := cat.Products[1]; p.Slug != "ui-beanie" || p.Category != "collection:apparel" {
		t.Errorf("every product takes the collection's id: %+v", p)
	}

	for _, id := range []string{"collection:usw-industrial", "collection:cloud-gateway-max", "collection:gone"} {
		if _, err := c.FetchCategory(context.Background(), region, id); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: want ErrNotFound, got %v", id, err)
		}
	}
}

func TestRejectsUnknownContentEncoding(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Encoding", "br")
		_, _ = w.Write([]byte("whatever"))
	}))
	defer srv.Close()
	if _, err := New("test").FetchProduct(context.Background(), config.Region{BaseURL: srv.URL, Path: "us/en"}, "widget"); err == nil {
		t.Fatal("an encoding we can't decode must be an error, not garbage")
	}
}

func TestConvertProductTags(t *testing.T) {
	parse := func(js string) *Product {
		t.Helper()
		var raw rawProduct
		if err := json.Unmarshal([]byte(js), &raw); err != nil {
			t.Fatal(err)
		}
		p, err := convertProduct(&raw)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	const variants = `"variants":[{"id":"v","status":"Available"}]`

	p := parse(`{"id":"p","slug":"s","tags":[{"name":"feature:color-black"},{"name":"black-friday"},
		{"name":"pro-sort-weight:4075"},{"name":"techspecs-sort-weight:9585"},{"name":"black-friday"},{"name":""}],` + variants + `}`)
	if got := strings.Join(p.Tags, ","); got != "black-friday,feature:color-black" {
		t.Errorf("tags should be sorted, de-duplicated and free of sort weights, got %q", got)
	}

	if p := parse(`{"id":"p","slug":"s","tags":[],` + variants + `}`); p.Tags == nil || len(p.Tags) != 0 {
		t.Errorf("an empty list means no tags, got %#v", p.Tags)
	}
	if p := parse(`{"id":"p","slug":"s",` + variants + `}`); p.Tags != nil {
		t.Errorf("a missing list means unknown, got %#v", p.Tags)
	}
}

func TestConvertProductCollection(t *testing.T) {
	parse := func(js string) *Product {
		t.Helper()
		var raw rawProduct
		if err := json.Unmarshal([]byte(js), &raw); err != nil {
			t.Fatal(err)
		}
		p, err := convertProduct(&raw)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	const variants = `"variants":[{"id":"v","status":"Available"}]`
	if p := parse(`{"id":"p","slug":"s","proCollectionSlug":"pro-c","organizationalCollectionSlug":"org-c",` + variants + `}`); p.Collection != "pro-c" {
		t.Errorf("pro collection slug should win, got %q", p.Collection)
	}
	if p := parse(`{"id":"p","slug":"s","organizationalCollectionSlug":"org-c",` + variants + `}`); p.Collection != "org-c" {
		t.Errorf("organizational slug is the fallback, got %q", p.Collection)
	}
	if p := parse(`{"id":"p","slug":"s",` + variants + `}`); p.Collection != "" {
		t.Errorf("no slug means standalone, got %q", p.Collection)
	}
}

func TestConvertProductSurcharges(t *testing.T) {
	var raw rawProduct
	err := json.Unmarshal([]byte(`{"id":"p1","slug":"s","name":"S","title":"S",
		"productSurchargeTypes":["Memory","Tariff","Memory",""],
		"variants":[{"id":"v1","sku":"S-1","title":"US","status":"Available",
			"displayPrice":{"amount":129900,"currency":"USD"},
			"displayPriceWithSurcharges":{"amount":143100,"currency":"USD"}}]}`), &raw)
	if err != nil {
		t.Fatal(err)
	}
	p, err := convertProduct(&raw)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(p.SurchargeTypes, []string{"Memory", "Tariff"}) {
		t.Errorf("surcharge types = %v, want every distinct type kept", p.SurchargeTypes)
	}
	if v := p.Variants[0]; v.PriceWithSurcharges == nil || v.PriceWithSurcharges.Amount != 143100 {
		t.Errorf("price with surcharges = %+v", v.PriceWithSurcharges)
	}

}

func TestConvertProductSoldOutAt(t *testing.T) {
	var raw rawProduct
	err := json.Unmarshal([]byte(`{"id":"p1","slug":"s","name":"S","title":"S","variants":[
		{"id":"v1","status":"SoldOut","soldOutAt":"2026-12-11T21:10:22.316Z"},
		{"id":"v2","status":"Available","soldOutAt":null},
		{"id":"v3","status":"SoldOut","soldOutAt":"yesterday"}]}`), &raw)
	if err != nil {
		t.Fatal(err)
	}
	p, err := convertProduct(&raw)
	if err != nil {
		t.Fatal(err)
	}
	if want := time.Date(2026, 12, 11, 21, 10, 22, 316e6, time.UTC); !p.Variants[0].SoldOutAt.Equal(want) {
		t.Errorf("sold out at = %v, want %v", p.Variants[0].SoldOutAt, want)
	}
	for _, v := range p.Variants[1:] {
		if !v.SoldOutAt.IsZero() {
			t.Errorf("%s: sold out at = %v, want unknown", v.ID, v.SoldOutAt)
		}
	}
}

func TestConvertProductPreOrder(t *testing.T) {
	var raw rawProduct
	// As the store gave the UniFi Remote KVM in December 2026, and an ordinary variant beside it.
	err := json.Unmarshal([]byte(`{"id":"p1","slug":"ur","name":"UR","title":"UniFi Remote KVM","variants":[
		{"id":"v1","status":"PreOrderRegister","isPreOrderQueueFull":false,"preOrderCustomerCap":2,
			"preOrderPurchaseWindowHours":36,"preOrderLaunchDate":"2027-01-31"},
		{"id":"v2","status":"Available","isPreOrderQueueFull":false,"preOrderCustomerCap":null,
			"preOrderPurchaseWindowHours":null,"preOrderLaunchDate":null},
		{"id":"v3","status":"PreOrderRegister","isPreOrderQueueFull":true}]}`), &raw)
	if err != nil {
		t.Fatal(err)
	}
	p, err := convertProduct(&raw)
	if err != nil {
		t.Fatal(err)
	}
	want := []PreOrder{{LaunchDate: "2027-01-31", CustomerCap: 2, WindowHours: 36}, {}, {QueueFull: true}}
	for i, v := range p.Variants {
		if v.PreOrder != want[i] {
			t.Errorf("%s: pre-order = %+v, want %+v", v.ID, v.PreOrder, want[i])
		}
	}
}

func TestKnownStatus(t *testing.T) {
	for _, s := range []string{"Available", "SoldOut", "ComingSoon", "PreOrderRegister", "RegionNotAvailable"} {
		if !KnownStatus(s) {
			t.Errorf("%s isn't known", s)
		}
	}
	for _, s := range []string{"PreOrderUnlock", "Backorder", ""} {
		if KnownStatus(s) {
			t.Errorf("%q is known", s)
		}
	}
}

func TestAvailableFrom(t *testing.T) {
	// As the store tagged the UniFi Remote KVM and the UNAS Pro 4 in December 2026.
	tags := []string{"available:ca:unas-pro-4:quarter:2026-03-31", "available:us:ur-us:date:2027-01-31", "feature:1gbe", "pre-order-register"}
	tests := []struct {
		region, sku string
		want        *Availability
	}{
		{"us", "UR-US", &Availability{Date: "2027-01-31", Precision: "date"}},
		{"ca", "UNAS-Pro-4", &Availability{Date: "2026-03-31", Precision: "quarter"}},
		{"us", "UNAS-Pro-4", nil},
		{"ca", "UR-US", nil},
	}
	for _, tt := range tests {
		got := AvailableFrom(tags, tt.region, tt.sku)
		if (got == nil) != (tt.want == nil) || got != nil && *got != *tt.want {
			t.Errorf("%s %s: got %+v, want %+v", tt.region, tt.sku, got, tt.want)
		}
	}
	if got := AvailableFrom([]string{"available:us:ur-us:date", "available:us:ur-us::2027-01-31"}, "us", "UR-US"); got != nil {
		t.Errorf("malformed tags: got %+v", got)
	}
}

func TestVariantTitleFromOptions(t *testing.T) {
	var raw rawProduct
	// A category-page product: options and optionValueIds, but no variant titles.
	js := `{"id":"p","slug":"s","options":[
		{"title":"Color","values":[{"id":"w","title":"White"},{"id":"k","title":"Black"}]},
		{"title":"Length","values":[{"id":"1","title":"1 m"},{"id":"2","title":"2 m"}]}],
		"variants":[
		{"id":"v1","sku":"S-K-2","status":"Available","optionValueIds":["2","k"]},
		{"id":"v2","sku":"S-W","status":"Available","optionValueIds":["w"]},
		{"id":"v3","sku":"S-X","title":"Own title","status":"Available","optionValueIds":["unknown"]},
		{"id":"v4","sku":"S-Y","title":"Default","status":"Available"}]}`
	if err := json.Unmarshal([]byte(js), &raw); err != nil {
		t.Fatal(err)
	}
	p, err := convertProduct(&raw)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, v := range p.Variants {
		got = append(got, v.Title)
	}
	// Option order wins over the order of the ids; unresolvable ids fall back to the store's own title.
	want := []string{"Black / 2 m", "White", "Own title", "Default"}
	if !slices.Equal(got, want) {
		t.Errorf("titles = %q, want %q", got, want)
	}
}

// A single-value option (the 12U cabinets are only sold in white) says nothing about a variant, and
// the product endpoint's own title for it ("White") must not creep back in, or the two endpoints disagree.
func TestVariantTitleIgnoresSingleValueOptions(t *testing.T) {
	var raw rawProduct
	js := `{"id":"p","slug":"uacc-rack-12u-wall-sw-g","options":[
		{"title":"Color","values":[{"id":"w","title":"White"}]}],
		"variants":[{"id":"v1","sku":"UACC-Rack-12U-Wall-SW-G","title":"White","status":"Available","optionValueIds":["w"]}]}`
	if err := json.Unmarshal([]byte(js), &raw); err != nil {
		t.Fatal(err)
	}
	p, err := convertProduct(&raw)
	if err != nil {
		t.Fatal(err)
	}
	if got := p.Variants[0].Title; got != "" {
		t.Errorf("title = %q, want empty (the lone Color option is no distinction)", got)
	}
	// With a second option that does vary, the lone one is still left out.
	raw = rawProduct{}
	js = `{"id":"p","slug":"s","options":[
		{"title":"Color","values":[{"id":"w","title":"White"}]},
		{"title":"Length","values":[{"id":"1","title":"1 m"},{"id":"2","title":"2 m"}]}],
		"variants":[{"id":"v1","sku":"S-1","status":"Available","optionValueIds":["w","2"]}]}`
	if err := json.Unmarshal([]byte(js), &raw); err != nil {
		t.Fatal(err)
	}
	if p, err = convertProduct(&raw); err != nil {
		t.Fatal(err)
	}
	if got := p.Variants[0].Title; got != "2 m" {
		t.Errorf("title = %q, want %q", got, "2 m")
	}
}

func TestConvertProductLinkedProducts(t *testing.T) {
	var raw rawProduct
	err := json.Unmarshal([]byte(`{"id":"p1","slug":"ucg-fiber","name":"GW","title":"Gateway",
		"variants":[{"id":"v1","sku":"GW","title":"US","status":"Available","displayPrice":{"amount":27900,"currency":"USD"}}],
		"linkedProducts":[
			{"id":"s1","slug":"uacc-ssd-1tb","name":"SSD-1TB","status":"Available","variants":[{"id":"sv1","sku":"SSD-1TB","status":"Available","displayPrice":{"amount":39000,"currency":"USD"}}]},
			{"id":"","slug":"broken","name":"X","variants":[]}]}`), &raw)
	if err != nil {
		t.Fatal(err)
	}
	p, err := convertProduct(&raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Linked) != 1 || p.Linked[0].Slug != "uacc-ssd-1tb" || p.Linked[0].Title != "SSD-1TB" || p.Linked[0].Variants[0].Title != "SSD-1TB" || p.Linked[0].Variants[0].Price.Amount != 39000 {
		t.Fatalf("linked = %+v, want the one usable SSD, named by its SKU", p.Linked)
	}
	// A response with no such field says nothing, which isn't the same as none.
	var bare rawProduct
	_ = json.Unmarshal([]byte(`{"id":"p2","slug":"s","name":"S","title":"S","variants":[{"id":"v","sku":"S","status":"Available"}]}`), &bare)
	if q, _ := convertProduct(&bare); q.Linked != nil {
		t.Errorf("linked = %v, want nil when not given", q.Linked)
	}
}

func TestLinkLabelsFollowTheStoresTags(t *testing.T) {
	sections := []choiceSection{
		{Title: "Cloud Gateway Fiber", Tags: []string{"ucg-fiber"}},
		{Title: "Gateway", Tags: []string{"ucg-fiber", "fiber-gateway"}},
		{Title: "No Storage", Tags: []string{"fiber-gateway", "ucg-fiber", "fiber-gateway-ns"}},
		{Title: "1 TB", Tags: []string{"ucg-fiber", "fiber-gateway", "ssd-1tb"}},
		{Title: "2 TB", Tags: []string{"ucg-fiber", "fiber-gateway", "ssd-2tb"}},
	}
	base := []string{"fiber-gateway", "fiber-gateway-ns", "ucg", "ucg-fiber"}
	linked := []Product{{ID: "a", Slug: "uacc-ssd-2tb"}, {ID: "b", Slug: "uacc-ssd-1tb"}, {ID: "c", Slug: "unrelated"}}
	none, labels := linkLabels(sections, base, linked)
	if none != "No Storage" || labels["a"] != "2 TB" || labels["b"] != "1 TB" || labels["c"] != "" {
		t.Fatalf("none = %q, labels = %v", none, labels)
	}
	// Nothing to tell the choice of none from the plain product: no label rather than a guess.
	if none, _ := linkLabels(sections[:2], base, nil); none != "Gateway" {
		t.Errorf("none = %q, want the one section that fits", none)
	}
	if none, _ := linkLabels([]choiceSection{{Title: "A", Tags: []string{"x"}}, {Title: "B", Tags: []string{"y"}}}, []string{"x", "y"}, nil); none != "" {
		t.Errorf("none = %q, want no guess between equals", none)
	}
}

func TestFetchProductReadsLinkedProductsAndTheirLabels(t *testing.T) {
	build := "b1"
	_, region := newTestServer(t, &build)
	p, err := New("test").FetchProduct(context.Background(), region, "gateway")
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Linked) != 1 || p.Linked[0].Slug != "uacc-ssd-1tb" || p.LinkLabels["s1"] != "1 TB" || p.LinkBaseLabel != "No Storage" {
		t.Fatalf("linked = %+v, labels = %v, none = %q", p.Linked, p.LinkLabels, p.LinkBaseLabel)
	}
}

func TestOnlyTheLinkedProductsTheStoreOffersAreKept(t *testing.T) {
	pdu, ssd := Product{ID: "p", Slug: "usp-pdu-pro"}, Product{ID: "s", Slug: "uacc-ssd-1tb"}
	for slug, want := range map[string]int{"ups-2u-us": 1, "ups-2u-eu": 1, "ups-2u-pro-us": 0, "ucg-fiber": 1, "ucg-max": 0, "ucg-max-ns": 1} {
		if got := offered(slug, []Product{pdu, ssd}); len(got) != want || (want == 1 && slug == "ups-2u-us" && got[0].Slug != "usp-pdu-pro") {
			t.Errorf("%s keeps %+v, want %d", slug, got, want)
		}
	}
	if offered("ups-2u-us", nil) != nil {
		t.Error("not told should stay not told")
	}
	if got := offered("ups-2u-pro-us", []Product{pdu}); got == nil {
		t.Error("none offered should be empty, not nil, so earlier links are cleared")
	}
}

func TestFetchCategoryIfChanged(t *testing.T) {
	tag := `"v1"`
	var sent []string
	mux := http.NewServeMux()
	mux.HandleFunc("/us/en", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`..."buildId":"b1"...`))
	})
	mux.HandleFunc("/_next/data/b1/us/en/category/cat-a.json", func(w http.ResponseWriter, r *http.Request) {
		sent = append(sent, r.Header.Get("If-None-Match"))
		w.Header().Set("ETag", tag)
		if r.Header.Get("If-None-Match") == tag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		_, _ = w.Write([]byte(categoryJSON))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	region := config.Region{ID: "us", BaseURL: srv.URL, Path: "us/en"}
	c := New("test")
	ctx := context.Background()

	// Nothing read yet, so there's no tag to send.
	if cat, err := c.FetchCategoryIfChanged(ctx, region, "cat-a"); err != nil || len(cat.Products) != 2 {
		t.Fatalf("first read: %v, %+v", err, cat)
	}
	if _, err := c.FetchCategoryIfChanged(ctx, region, "cat-a"); !errors.Is(err, ErrNotModified) {
		t.Fatalf("unchanged page: want ErrNotModified, got %v", err)
	}
	// A plain fetch never asks conditionally, but its tag is remembered.
	if cat, err := c.FetchCategory(ctx, region, "cat-a"); err != nil || len(cat.Products) != 2 {
		t.Fatalf("plain read: %v", err)
	}
	tag = `"v2"`
	if cat, err := c.FetchCategoryIfChanged(ctx, region, "cat-a"); err != nil || len(cat.Products) != 2 {
		t.Fatalf("changed page: %v, %+v", err, cat)
	}
	if _, err := c.FetchCategoryIfChanged(ctx, region, "cat-a"); !errors.Is(err, ErrNotModified) {
		t.Fatalf("after the change: want ErrNotModified, got %v", err)
	}
	if want := []string{"", `"v1"`, "", `"v1"`, `"v2"`}; !slices.Equal(sent, want) {
		t.Errorf("If-None-Match sent: %q, want %q", sent, want)
	}
}

// A page that didn't parse leaves no tag behind, so the next conditional read
// fetches it again rather than skipping it as unchanged.
func TestFetchCategoryIfChangedForgetsUnreadablePages(t *testing.T) {
	body := `{"pageProps":{}}`
	mux := http.NewServeMux()
	mux.HandleFunc("/us/en", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`..."buildId":"b1"...`))
	})
	mux.HandleFunc("/_next/data/b1/us/en/category/cat-a.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"same"`)
		if r.Header.Get("If-None-Match") == `"same"` {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		_, _ = w.Write([]byte(body))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	region := config.Region{ID: "us", BaseURL: srv.URL, Path: "us/en"}
	c := New("test")
	if _, err := c.FetchCategoryIfChanged(context.Background(), region, "cat-a"); !errors.Is(err, ErrSchema) {
		t.Fatalf("want ErrSchema, got %v", err)
	}
	body = categoryJSON
	if cat, err := c.FetchCategoryIfChanged(context.Background(), region, "cat-a"); err != nil || len(cat.Products) != 2 {
		t.Fatalf("want the page read again, got %v", err)
	}
}
