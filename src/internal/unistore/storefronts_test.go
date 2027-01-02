package unistore

import (
	"context"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/jakerobb/restock-radar/internal/config"
)

// roundTrip answers requests in place of the store, whose real addresses the
// storefront list is recognized by.
type roundTrip func(*http.Request) *http.Response

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) {
	resp := f(r)
	resp.Request = r
	return resp, nil
}

func answer(status int, location, body string) *http.Response {
	h := http.Header{}
	if location != "" {
		h.Set("Location", location)
	}
	return &http.Response{StatusCode: status, Header: h, Body: io.NopCloser(strings.NewReader(body))}
}

func TestFetchStorefronts(t *testing.T) {
	c := New("test")
	bundle := `store:{type:"regional",defaultRegion:{type:"basic",baseUrl:"https://store.ui.com/us",defaultLanguage:"en"},` +
		`regions:{us:{type:"basic",baseUrl:"https://store.ui.com/us",defaultLanguage:"en",languages:["en","es"]},` +
		`ph:{type:"basic",baseUrl:"https://ph.store.ui.com/ph",defaultLanguage:"en"}}},` +
		`ui:{type:"regional",regions:{us:{type:"basic",baseUrl:"https://ui.com"},kr:{type:"basic",baseUrl:"https://ui.com"}}}`
	c.http.Transport = roundTrip(func(r *http.Request) *http.Response {
		switch r.URL.String() {
		case "https://store.ui.com/us/en":
			return answer(200, "", `<script src="https://assets.ecomm.ui.com/_next/static/chunks/pages/_app-0af3.js"></script>`)
		case "https://assets.ecomm.ui.com/_next/static/chunks/pages/_app-0af3.js":
			return answer(200, "", bundle)
		}
		return answer(404, "", "")
	})
	us := config.Region{ID: "us", BaseURL: "https://store.ui.com", Path: "us/en"}

	got, err := c.FetchStorefronts(context.Background(), us)
	want := []Storefront{{"us", "https://store.ui.com/us"}, {"ph", "https://ph.store.ui.com/ph"}}
	if err != nil || !slices.Equal(got, want) {
		t.Fatalf("got %+v (%v), want %+v", got, err, want)
	}

	// A bundle that no longer has the list gives none, rather than an error.
	bundle = `x`
	if got, err := c.FetchStorefronts(context.Background(), us); err != nil || len(got) != 0 {
		t.Fatalf("got %+v (%v), want none", got, err)
	}
}

func TestStorefrontOpen(t *testing.T) {
	mx := Storefront{"mx", "https://mx.store.ui.com/mx"}
	for _, tc := range []struct {
		name     string
		s        Storefront
		status   int
		location string
		open     bool
		fails    bool
	}{
		{"its own pages", mx, 307, "https://mx.store.ui.com/mx/es", true, false},
		{"its own pages, relative", mx, 307, "/mx/es", true, false},
		{"answers itself", mx, 200, "", true, false},
		{"the US store", mx, 307, "https://store.ui.com/us/en", false, false},
		{"another region on the same host", Storefront{"us", "https://store.ui.com/us"}, 307, "https://store.ui.com/usa/en", false, false},
		{"not found", mx, 404, "", false, false},
		{"rate limited", mx, 429, "", false, true},
		{"server error", mx, 503, "", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requests := 0
			c := New("test")
			c.http.Transport = roundTrip(func(*http.Request) *http.Response {
				requests++
				return answer(tc.status, tc.location, "")
			})
			open, err := c.StorefrontOpen(context.Background(), tc.s)
			var he *HTTPError
			if open != tc.open || errors.As(err, &he) != tc.fails || (err != nil) != tc.fails {
				t.Errorf("got %v, %v", open, err)
			}
			if requests != 1 {
				t.Errorf("made %d requests; the redirect must not be followed", requests)
			}
		})
	}
}
