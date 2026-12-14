package unistore

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/jakerobb/restock-radar/internal/config"
)

func TestFetchCategoryIDs(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/us/en":
			_, _ = w.Write([]byte(`<a href="/us/en/category/all-wifi">a</a><a href="/us/en/category/all-wifi">b</a>` +
				`<a href="/us/en/collections/apparel">c</a><a href="/us/en/collections/apparel/products/ui-hoodie">d</a>` +
				`<script src="/_next/static/chunks/pages/_app-0af3.js"></script>`))
		case "/_next/static/chunks/pages/_app-0af3.js":
			_, _ = w.Write([]byte(`x.Other="not-a-category";var a=((r=a||{}).A="switching-enterprise",r.B="smart-lighting",r),s=((i=s||{}).C="other",i)`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	got, err := New("test").FetchCategoryIDs(context.Background(), config.Region{ID: "us", BaseURL: srv.URL, Path: "us/en"})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got.Linked, []string{"all-wifi"}) || !slices.Equal(got.Listed, []string{"switching-enterprise", "smart-lighting"}) ||
		!slices.Equal(got.Collections, []string{"collection:apparel"}) {
		t.Fatalf("got %+v", got)
	}
}
