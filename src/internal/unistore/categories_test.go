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
				`<a href="/us/en/category/wifi-a/products/u7-pro?utm_source=web">e</a><a href="/us/en/products/udr">f</a>` +
				`<img src="https://cdn.example/products/5a176b22-af34-40f2-820c-958610df1825/a.png">` +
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
	if !slices.Equal(got.Linked, []string{"all-wifi", "wifi-a"}) || !slices.Equal(got.Listed, []string{"switching-enterprise", "smart-lighting"}) ||
		!slices.Equal(got.Collections, []string{"collection:apparel"}) || !slices.Equal(got.Products, []string{"u7-pro", "udr", "ui-hoodie"}) {
		t.Fatalf("got %+v", got)
	}
}
