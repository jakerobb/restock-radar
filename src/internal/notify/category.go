package notify

import (
	"strings"

	"github.com/jakerobb/restock-radar/internal/category"
	"github.com/jakerobb/restock-radar/internal/store"
)

// categoryName turns a category id like "wifi-mega-capacity" into "Wifi Mega
// Capacity", and a collection's ("collection:apparel") into its slug's words.
func categoryName(id string) string {
	if slug, ok := category.CollectionSlug(id); ok {
		id = slug
	}
	words := strings.Split(id, "-")
	for i, w := range words {
		if w != "" {
			words[i] = strings.ToUpper(w[:1]) + w[1:]
		}
	}
	return strings.Join(words, " ")
}

// FromCategory renders the announcement of a new category, subcategory or
// collection. storeURL is its page in its region; tagged is as for
// FromEvent.
func FromCategory(n store.CategoryNotice, storeURL string, tagged bool) Message {
	names := make([]string, len(n.IDs))
	untyped := false
	for i, id := range n.IDs {
		names[i] = categoryName(id)
		untyped = untyped || category.Type(id) == ""
	}
	region := regionTag(n.Region, tagged)
	m := Message{Click: storeURL, Tags: []string{"file_folder"}}
	if _, ok := category.CollectionSlug(n.IDs[0]); ok {
		// A collection's page is a family of one, with nothing more to list.
		m.Title = "New collection! " + region + names[0]
	} else if n.Kind == store.AnnounceCategory {
		m.Title = "New category! " + region + names[0]
		if len(names) > 1 {
			m.Title += " and more"
		}
		m.Body = "Subcategories: " + strings.Join(names, ", ") + "."
	} else {
		m.Title = "New subcategory! " + region + names[0]
		if t := category.Type(n.IDs[0]); t != "" {
			m.Body = "In " + t + "."
		}
	}
	if untyped {
		m.Body = strings.TrimSpace(m.Body + "\nNo product type is set for it; add a rule in category.go.")
	}
	return m
}
