package api

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

func TestPinCategory(t *testing.T) {
	srv, st := newSpecsServer(t)
	ctx := context.Background()
	var ids []string
	for i := range store.MaxPinnedCategories + 1 {
		ids = append(ids, fmt.Sprintf("cat-%02d", i))
	}
	if err := st.RecordCategories(ctx, "us", ids, false, time.Now()); err != nil {
		t.Fatal(err)
	}

	if rec := request(srv, "PUT", "/v1/categories/us/cat-00/pin", "", nil); rec.Code != 204 {
		t.Fatalf("pin: %d %s", rec.Code, rec.Body)
	}
	status := decode[statusResponse](t, request(srv, "GET", "/v1/status", "", nil))
	for _, c := range status.Categories {
		if c.Pinned != (c.Region == "us" && c.ID == "cat-00") {
			t.Errorf("status category %+v", c)
		}
	}
	if rec := request(srv, "PUT", "/v1/categories/us/nope/pin", "", nil); rec.Code != 404 {
		t.Errorf("unknown category: %d", rec.Code)
	}
	if rec := request(srv, "PUT", "/v1/categories/us/cat-01/pin", "", map[string]string{"Origin": "https://evil.example"}); rec.Code != 403 {
		t.Errorf("cross-site: %d", rec.Code)
	}
	for _, id := range ids[1:store.MaxPinnedCategories] {
		if rec := request(srv, "PUT", "/v1/categories/us/"+id+"/pin", "", nil); rec.Code != 204 {
			t.Fatalf("pin %s: %d", id, rec.Code)
		}
	}
	if rec := request(srv, "PUT", "/v1/categories/us/"+ids[store.MaxPinnedCategories]+"/pin", "", nil); rec.Code != 409 {
		t.Errorf("past the limit: %d", rec.Code)
	}

	if rec := request(srv, "DELETE", "/v1/categories/us/cat-00/pin", "", nil); rec.Code != 204 {
		t.Errorf("unpin: %d", rec.Code)
	}
	if rec := request(srv, "DELETE", "/v1/categories/us/cat-00/pin", "", nil); rec.Code != 404 {
		t.Errorf("unpin again: %d", rec.Code)
	}
}
