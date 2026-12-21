package store

import (
	"context"
	"encoding/json"
	"os"
	"strconv"
	"testing"
	"time"
)

type summaryRestock struct {
	Ago      string `json:"ago"`
	Lasted   string `json:"lasted"`
	Ended    string `json:"ended"`
	Inferred bool   `json:"inferred"`
	Launch   bool   `json:"launch"`
}

type summaryCase struct {
	Name     string           `json:"name"`
	Tracked  string           `json:"tracked"`
	Restocks []summaryRestock `json:"restocks"`
	Region   []summaryRestock `json:"region"`
	Want     string           `json:"want"`
}

// span reads the cases' durations: a whole number of minutes, hours or days ("20m", "5h", "3d").
func span(t *testing.T, s string) time.Duration {
	t.Helper()
	n, err := strconv.Atoi(s[:len(s)-1])
	unit := map[byte]time.Duration{'m': time.Minute, 'h': time.Hour, 'd': day}[s[len(s)-1]]
	if err != nil || unit == 0 {
		t.Fatalf("bad duration %q", s)
	}
	return time.Duration(n) * unit
}

func summaryRestocks(t *testing.T, now time.Time, in []summaryRestock) []Restock {
	var out []Restock
	for _, r := range in {
		x := Restock{At: now.Add(-span(t, r.Ago)), Inferred: r.Inferred, Launch: r.Launch}
		if r.Lasted != "" {
			x.EndedAt, x.EndedStatus = x.At.Add(span(t, r.Lasted)), "SoldOut"
			if r.Ended != "" {
				x.EndedStatus = r.Ended
			}
		}
		out = append(out, x)
	}
	return out
}

// The UI runs the same cases against its copy (ui/src/lib/stockSummary.test.ts).
func TestStockSummary(t *testing.T) {
	raw, err := os.ReadFile("testdata/stock_summary.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Now   time.Time     `json:"now"`
		Cases []summaryCase `json:"cases"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			now := cases.Now
			got := StockSummary(now, now.Add(-span(t, tc.Tracked)), summaryRestocks(t, now, tc.Restocks), summaryRestocks(t, now, tc.Region))
			if got != tc.Want {
				t.Errorf("got %q\nwant %q", got, tc.Want)
			}
		})
	}
}

func TestSelloutContext(t *testing.T) {
	variant := concat(restocked("v", ago(10*day), 2*time.Hour), []eventFacts{status(ago(6*time.Minute), "v", "SoldOut", "Available")})
	got := eventContext(status(ctxNow, "v", "Available", "SoldOut"), variant, nil, ago(100*day))
	if want := "Sold out after about 6 minutes. Back in stock 2 times in the last 30 days."; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestRestocksOfMarksLaunches(t *testing.T) {
	for old, want := range map[string]bool{"ComingSoon": true, "PreOrderRegister": true, "SoldOut": false, "": false} {
		got := restocksOf([]eventFacts{status(ago(time.Hour), "v", old, "Available")})
		if len(got) != 1 || got[0].Launch != want {
			t.Errorf("from %q: got %+v, want launch %v", old, got, want)
		}
	}
}

func TestRecentRestocks(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	steps := []struct {
		at     time.Time
		status string
	}{
		{ago(120 * day), "SoldOut"},
		{ago(100 * day), "Available"}, // began too long ago
		{ago(80 * day), "SoldOut"},
		{ago(40 * day), "Available"},
		{ago(40*day - 2*time.Hour), "SoldOut"},
		{ago(2 * day), "Available"},
		{ago(2*day - 3*time.Hour), "SoldOut"},
		{ago(time.Hour), "Available"},
	}
	for _, st := range steps {
		if _, err := s.Apply(ctx, "us", product(st.status, 10000), st.at); err != nil {
			t.Fatal(err)
		}
	}
	byVariant, byRegion, err := s.RecentRestocks(ctx, ctxNow)
	if err != nil {
		t.Fatal(err)
	}
	vid := product("SoldOut", 0).Variants[0].ID
	got := byVariant[[2]string{"us", vid}]
	want := []Restock{
		{At: ago(40 * day), EndedAt: ago(40*day - 2*time.Hour), EndedStatus: "SoldOut"},
		{At: ago(2 * day), EndedAt: ago(2*day - 3*time.Hour), EndedStatus: "SoldOut"},
		{At: ago(time.Hour)},
	}
	if len(got) != len(want) {
		t.Fatalf("variant's restocks = %+v, want %+v", got, want)
	}
	for i := range want {
		if !got[i].At.Equal(want[i].At) || !got[i].EndedAt.Equal(want[i].EndedAt) || got[i].EndedStatus != want[i].EndedStatus {
			t.Errorf("restock %d = %+v, want %+v", i, got[i], want[i])
		}
	}
	// Only the region's ended restocks of the last 30 days.
	if r := byRegion["us"]; len(r) != 1 || !r[0].At.Equal(ago(2*day)) {
		t.Errorf("region's restocks = %+v", r)
	}
}
