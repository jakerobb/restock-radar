package specs

import (
	"regexp"
	"strings"
)

// What the plan's rack fit check needs, kept as metrics:
//
//   - for a rack: rack_posts ("4 post"), rack_open_frame, rack_capacity_u and
//     rack_mount_depth_max_mm (how far apart the posts can be set);
//   - for what goes in one: rack_requires_4_post, and rack_rails_min_depth_mm,
//     the shortest post spacing its rails reach.

var (
	postsRe = regexp.MustCompile(`(?i)\b(\d)[ -]post`)
	openRe  = regexp.MustCompile(`(?i)\bopen[ -]frame`)
	// A single height: a product sold in several ("3U / 4U") says which by its variant.
	oneHeightRe = regexp.MustCompile(`(?i)^(\d+)\s*U$`)
	maxDepthRe  = regexp.MustCompile(`(?i)\bmax\.?\s*` + numRe + `\s*mm`)
	// "600 to 1,066 mm", "400~1200 mm", "600—1066 mm".
	depthRangeRe = regexp.MustCompile(`(?i)` + numRe + `\s*(?:mm)?\s*(?:~|-|–|—|to)\s*` + numRe + `\s*mm`)
	needs4PostRe = regexp.MustCompile(`(?i)\brequires an? (?:4|four)[ -]post`)
)

func deriveRackFit(ix *index, r *Result) {
	add := func(name, unit string, v float64, raw string) {
		r.Metrics = append(r.Metrics, Metric{Name: name, Value: v, Unit: unit, Raw: raw})
	}
	// first is the first entry with the label, which the store files under a group.
	first := func(label string) (Effective, string, bool) {
		es := ix.all(label)
		if len(es) == 0 {
			return Effective{}, "", false
		}
		return es[0], strings.Join(Lines(es[0].Value), " | "), true
	}

	// Only a rack has a "Rack Type"; a bracket that holds one device has a "U Height" too.
	if e, text, ok := first("Rack Type"); ok {
		posts, open := postsRe.FindStringSubmatch(text), openRe.MatchString(text)
		if posts == nil && !open {
			ix.issue("rack", e, "neither a post count nor open frame")
		}
		if posts != nil {
			v, _ := num(posts[1])
			add("rack_posts", "", v, text)
		}
		if open {
			add("rack_open_frame", "", 1, text)
		}
		if _, t, ok := first("U Height"); ok {
			if m := oneHeightRe.FindStringSubmatch(t); m != nil {
				v, _ := num(m[1])
				add("rack_capacity_u", "U", v, t)
			}
		}
		if e, t, ok := first("Adjustable Mounting Depth"); ok {
			if m := maxDepthRe.FindStringSubmatch(t); m != nil {
				v, _ := num(m[1])
				add("rack_mount_depth_max_mm", "mm", v, t)
			} else {
				ix.issue("rack", e, "no maximum mounting depth")
			}
		}
		return
	}

	for _, label := range []string{"Supported Rack Depth", "Slide Rails"} {
		e, text, ok := first(label)
		if !ok {
			continue
		}
		if m := depthRangeRe.FindStringSubmatch(text); m != nil {
			v, _ := num(m[1])
			add("rack_rails_min_depth_mm", "mm", v, text)
			break
		}
		ix.issue("rack", e, "no range of depths")
	}

	if e, ok := ix.scalar("Form Factor"); ok && needs4PostRe.MatchString(oneLine(e.Note)) {
		add("rack_requires_4_post", "", 1, oneLine(e.Note))
	}
}
