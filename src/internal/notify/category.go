package notify

import (
	"strings"

	"github.com/jakerobb/restock-radar/internal/category"
	"github.com/jakerobb/restock-radar/internal/store"
)

// categoryName turns a category id like "wifi-mega-capacity" into "Wifi Mega Capacity".
func categoryName(id string) string {
	words := strings.Split(id, "-")
	for i, w := range words {
		if w != "" {
			words[i] = strings.ToUpper(w[:1]) + w[1:]
		}
	}
	return strings.Join(words, " ")
}

// FromCategory renders the announcement of a new category or subcategory.
// storeURL is the category's page in its region.
func FromCategory(n store.CategoryNotice, storeURL string) Message {
	names := make([]string, len(n.IDs))
	untyped := false
	for i, id := range n.IDs {
		names[i] = categoryName(id)
		untyped = untyped || category.Type(id) == ""
	}
	region := regionTag(store.Event{Region: n.Region})
	m := Message{Click: storeURL, Tags: []string{"file_folder"}}
	if n.Kind == store.AnnounceCategory {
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
