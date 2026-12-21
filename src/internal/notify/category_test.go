package notify

import (
	"strings"
	"testing"

	"github.com/jakerobb/restock-radar/internal/store"
)

func TestFromCategoryAnnouncesACollection(t *testing.T) {
	m := FromCategory(store.CategoryNotice{Region: "ca", Kind: store.AnnounceCategory, IDs: []string{"collection:apparel"}},
		"https://ca.store.example/ca/en/collections/apparel", true)
	if m.Title != "New collection! [CA] Apparel" || m.Body != "" || m.Click != "https://ca.store.example/ca/en/collections/apparel" {
		t.Errorf("got %+v", m)
	}

	m = FromCategory(store.CategoryNotice{Region: "us", Kind: store.AnnounceCategory, IDs: []string{"collection:holiday-gifts"}}, "", false)
	if m.Title != "New collection! Holiday Gifts" || !strings.Contains(m.Body, "No product type") {
		t.Errorf("an untyped collection should ask for a rule: %+v", m)
	}
}
