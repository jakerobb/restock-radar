package specs

import (
	"maps"
	"testing"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

func TestRackFit(t *testing.T) {
	text := func(label, value, note string) Effective {
		return Effective{Spec: unistore.Spec{Label: label, Kind: unistore.SpecText, Value: value, Note: note}}
	}
	// The rack's facts sit under a "Rack Features" group in the store.
	grouped := func(label, value string) Effective {
		e := text(label, value, "")
		e.ParentID = "rack-features"
		return e
	}
	tests := []struct {
		name  string
		specs []Effective
		want  map[string]float64
	}{
		{"cabinet", []Effective{
			grouped("U Height", "12U"),
			grouped("Rack Type", "4 post, enclosed cabinet"),
			grouped("Adjustable Mounting Depth", "Default 283 mm (11.1\")\nMax. 305 mm (12\")\nAdjustable pitch 22 mm (0.9\")"),
		}, map[string]float64{"rack_posts": 4, "rack_capacity_u": 12, "rack_mount_depth_max_mm": 305}},
		{"bracket of several heights", []Effective{grouped("U Height", "3U / 4U / 5U / 6U"), grouped("Rack Type", "Open frame")},
			map[string]float64{"rack_open_frame": 1}},
		{"mount, not a rack", []Effective{text("U Height", "1U", "")}, map[string]float64{}},
		{"four-post rails", []Effective{text("Supported Rack Depth", "482.6 mm (19\") four-post racks\nPosts depths ranging from 650 to 1,000 mm (25.6–39.4”)", "")},
			map[string]float64{"rack_rails_min_depth_mm": 650}},
		{"tilde range", []Effective{text("Supported Rack Depth", "400~1200 mm\n(15.7-47.2\")", "")}, map[string]float64{"rack_rails_min_depth_mm": 400}},
		{"slide rails", []Effective{text("Slide Rails", "The rails support 482.6 mm (19\") four-post racks with square holes (9.5 x 9.5 mm) and posts depths ranging from 600–1066 mm (23.6–42\")", "")},
			map[string]float64{"rack_rails_min_depth_mm": 600}},
		{"needs four posts", []Effective{text("Form Factor", "Rack Mount (1U, Full-Depth)", "Requires a 4-post rack, or a center-mount bracket or cantilever shelf on 2-post racks for optimal support")},
			map[string]float64{"rack_requires_4_post": 1}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := map[string]float64{}
			for _, m := range Derive(Input{Specs: tt.specs}).Metrics {
				got[m.Name] = m.Value
			}
			if !maps.Equal(got, tt.want) {
				t.Errorf("metrics = %v, want %v", got, tt.want)
			}
		})
	}
}
