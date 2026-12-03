package api

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
	"testing"
)

// serve runs a request through encodeResponses wrapped round h.
func serve(h http.HandlerFunc, method, path string, headers map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	encodeResponses(h).ServeHTTP(rec, req)
	return rec
}

func jsonOf(size int) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"x": strings.Repeat("a", size)})
	}
}

func gunzip(t *testing.T, body io.Reader) string {
	t.Helper()
	zr, err := gzip.NewReader(body)
	if err != nil {
		t.Fatal(err)
	}
	b, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestGzipWhenAccepted(t *testing.T) {
	rec := serve(jsonOf(5000), "GET", "/v1/x", map[string]string{"Accept-Encoding": "br, gzip"})
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", rec.Header().Get("Content-Encoding"))
	}
	if rec.Header().Get("Vary") != "Accept-Encoding" {
		t.Errorf("Vary = %q", rec.Header().Get("Vary"))
	}
	if got := rec.Header().Get("Content-Length"); got != "" && got != strconv.Itoa(rec.Body.Len()) {
		t.Errorf("Content-Length = %s, body is %d bytes", got, rec.Body.Len())
	}
	if rec.Body.Len() > 200 {
		t.Errorf("compressed body is %d bytes", rec.Body.Len())
	}
	if got := gunzip(t, rec.Body); !strings.Contains(got, strings.Repeat("a", 5000)) {
		t.Errorf("decompressed body = %.60q...", got)
	}
}

func TestNoGzip(t *testing.T) {
	for name, tc := range map[string]struct {
		h      http.HandlerFunc
		path   string
		accept string
	}{
		"not accepted":     {jsonOf(5000), "/v1/x", ""},
		"refused with q=0": {jsonOf(5000), "/v1/x", "gzip;q=0, *"},
		"identity only":    {jsonOf(5000), "/v1/x", "identity"},
		"too small":        {jsonOf(10), "/v1/x", "gzip"},
		"outside the API":  {jsonOf(5000), "/assets/app.js", "gzip"},
		"not text or JSON": {func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(make([]byte, 5000))
		}, "/v1/x", "gzip"},
		"already compressed": {func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Encoding", "br")
			writeJSON(w, 200, strings.Repeat("a", 5000))
		}, "/v1/x", "gzip"},
	} {
		t.Run(name, func(t *testing.T) {
			rec := serve(tc.h, "GET", tc.path, map[string]string{"Accept-Encoding": tc.accept})
			if rec.Header().Get("Content-Encoding") == "gzip" {
				t.Error("gzipped")
			}
			if rec.Code != http.StatusOK {
				t.Errorf("status %d", rec.Code)
			}
		})
	}
}

func TestAcceptsGzip(t *testing.T) {
	for header, want := range map[string]bool{
		"":                      false,
		"gzip":                  true,
		"GZIP":                  true,
		"deflate, gzip;q=0.5":   true,
		"gzip;q=0":              false,
		"gzip; q=0.0, br":       false,
		"*":                     true,
		"*;q=0":                 false,
		"gzip;q=0, *":           false,
		"br, *;q=0.1":           true,
		"x-gzip":                false,
		"identity, deflate, br": false,
	} {
		if got := acceptsGzip(header); got != want {
			t.Errorf("acceptsGzip(%q) = %v, want %v", header, got, want)
		}
	}
}

func TestStatusAndHeadersPassThrough(t *testing.T) {
	rec := serve(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("X-Test", "1")
		writeJSON(w, http.StatusTeapot, map[string]string{"error": strings.Repeat("e", 5000)})
	}, "GET", "/v1/x", map[string]string{"Accept-Encoding": "gzip"})
	if rec.Code != http.StatusTeapot || rec.Header().Get("X-Test") != "1" {
		t.Errorf("status %d, X-Test %q", rec.Code, rec.Header().Get("X-Test"))
	}
	if got := gunzip(t, rec.Body); !strings.Contains(got, `"error"`) {
		t.Errorf("body = %.60q", got)
	}
}

func TestETagAndNotModified(t *testing.T) {
	srv, _ := newTestServer(t)
	first := request(srv, "GET", "/v1/products", "", nil)
	tag := first.Header().Get("ETag")
	if first.Code != 200 || !strings.HasPrefix(tag, `W/"`) {
		t.Fatalf("status %d, ETag %q", first.Code, tag)
	}
	if again := request(srv, "GET", "/v1/products", "", nil).Header().Get("ETag"); again != tag {
		t.Errorf("same data, different ETag: %q then %q", tag, again)
	}

	for _, inm := range []string{tag, strings.TrimPrefix(tag, "W/"), `W/"other", ` + tag, "*"} {
		rec := request(srv, "GET", "/v1/products", "", map[string]string{"If-None-Match": inm, "Accept-Encoding": "gzip"})
		if rec.Code != http.StatusNotModified {
			t.Errorf("If-None-Match %s: status %d, want 304", inm, rec.Code)
		}
		if rec.Body.Len() != 0 || rec.Header().Get("ETag") != tag || rec.Header().Get("Cache-Control") != cacheRevalidate {
			t.Errorf("If-None-Match %s: body %d bytes, ETag %q, Cache-Control %q", inm, rec.Body.Len(), rec.Header().Get("ETag"), rec.Header().Get("Cache-Control"))
		}
	}

	rec := request(srv, "GET", "/v1/products", "", map[string]string{"If-None-Match": `W/"stale"`})
	if rec.Code != 200 || rec.Body.String() != first.Body.String() {
		t.Errorf("stale ETag: status %d", rec.Code)
	}

	// A change to the data changes the tag.
	if _, err := srv.store.AddItem(t.Context(), "us", "another-slug", store.SourceUI, "", time.Now()); err != nil {
		t.Fatal(err)
	}
	if after := request(srv, "GET", "/v1/products", "", map[string]string{"If-None-Match": tag}); after.Code != 200 || after.Header().Get("ETag") == tag {
		t.Errorf("after a change: status %d, ETag %q", after.Code, after.Header().Get("ETag"))
	}
}

// Who someone is, metrics and the poller's state are never kept, so they get
// no ETag either.
func TestNoETagWhereNotCached(t *testing.T) {
	srv, _ := newTestServer(t)
	for _, path := range []string{"/v1/me", "/metrics", "/v1/debug/poller", "/health"} {
		rec := request(srv, "GET", path, "", nil)
		if rec.Header().Get("ETag") != "" {
			t.Errorf("%s has an ETag", path)
		}
		if path != "/health" && rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: Cache-Control = %q", path, rec.Header().Get("Cache-Control"))
		}
	}
}

func TestRevalidatedErrorIsNotKept(t *testing.T) {
	rec := serve(revalidate(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "boom"})
	}), "GET", "/v1/x", nil)
	if rec.Header().Get("ETag") != "" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("ETag %q, Cache-Control %q", rec.Header().Get("ETag"), rec.Header().Get("Cache-Control"))
	}
}

func TestProductsGzippedEndToEnd(t *testing.T) {
	srv, _ := newTestServer(t)
	plain := request(srv, "GET", "/v1/products", "", nil)
	zipped := request(srv, "GET", "/v1/products", "", map[string]string{"Accept-Encoding": "gzip"})
	if plain.Body.Len() < minGzipBytes {
		t.Skipf("fixture is only %d bytes", plain.Body.Len())
	}
	if zipped.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("Content-Encoding = %q", zipped.Header().Get("Content-Encoding"))
	}
	if got := gunzip(t, zipped.Body); got != plain.Body.String() {
		t.Error("gzipped body differs from the plain one")
	}
	if zipped.Header().Get("ETag") != plain.Header().Get("ETag") {
		t.Error("the ETag should be the same for both encodings")
	}
}
