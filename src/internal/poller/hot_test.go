package poller

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// pageFetcher serves a category page per id, and can say a page is unchanged
// or block it, as the store's conditional reads do.
type pageFetcher struct {
	pages     map[string]*unistore.Category
	unchanged map[string]bool
	blocked   *unistore.HTTPError
	// reads lists the categories asked for, and conditional which of those
	// asked only if changed.
	reads, conditional []string
}

func (f *pageFetcher) FetchProduct(context.Context, config.Region, string) (*unistore.Product, error) {
	return nil, unistore.ErrNotFound
}

func (f *pageFetcher) FetchCategory(_ context.Context, _ config.Region, id string) (*unistore.Category, error) {
	f.reads = append(f.reads, id)
	if f.blocked != nil {
		return nil, f.blocked
	}
	if c, ok := f.pages[id]; ok {
		return c, nil
	}
	return nil, unistore.ErrNotFound
}

func (f *pageFetcher) FetchCategoryIfChanged(ctx context.Context, r config.Region, id string) (*unistore.Category, error) {
	f.conditional = append(f.conditional, id)
	if f.unchanged[id] && f.blocked == nil {
		f.reads = append(f.reads, id)
		return nil, unistore.ErrNotModified
	}
	return f.FetchCategory(ctx, r, id)
}

func page(id string, products ...unistore.Product) *unistore.Category {
	return &unistore.Category{Subcategories: []string{id}, Products: products}
}

// hotSetup tracks two products: "cam", which sold out an hour ago, so its
// cameras page is hot, and "switch", in stock throughout. Both pages say what
// the store last showed until a test changes them, and nothing is pending.
func hotSetup(t *testing.T) (*Poller, *pageFetcher, *fakeNotifier) {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	now := time.Now()
	for _, obs := range []struct {
		p  unistore.Product
		at time.Time
	}{
		{listing("cam", "cam", "cameras", "Available"), now.Add(-2 * time.Hour)},
		{listing("cam", "cam", "cameras", "SoldOut"), now.Add(-time.Hour)},
		{listing("switch", "switch", "switches", "Available"), now.Add(-2 * time.Hour)},
	} {
		if _, err := st.Discover(ctx, "us", &obs.p, false, obs.at); err != nil {
			t.Fatal(err)
		}
		if _, err := st.Apply(ctx, "us", &obs.p, obs.at); err != nil {
			t.Fatal(err)
		}
	}
	f := &pageFetcher{
		pages: map[string]*unistore.Category{
			"cameras":  page("cameras", listing("cam", "cam", "cameras", "SoldOut")),
			"switches": page("switches", listing("switch", "switch", "switches", "Available")),
		},
		unchanged: map[string]bool{},
	}
	n := &fakeNotifier{}
	cfg := &config.Config{Regions: []config.Region{{ID: "us", BaseURL: "https://store.example", Path: "us/en"}}}
	p := New(cfg, f, st, n)
	p.flush(ctx)
	n.take(t, p) // the sell-out
	return p, f, n
}

func TestHotPassCatchesARestock(t *testing.T) {
	p, f, n := hotSetup(t)
	ctx := context.Background()

	f.pages["cameras"] = page("cameras", listing("cam", "cam", "cameras", "Available"))
	if _, blocked := p.hotPass(ctx); blocked {
		t.Fatal("not blocked")
	}
	// Only the hot page is read, and only if it changed.
	if !slices.Equal(f.reads, []string{"cameras"}) || !slices.Equal(f.conditional, []string{"cameras"}) {
		t.Fatalf("reads %v, conditional %v", f.reads, f.conditional)
	}
	if got := n.take(t, p); len(got) != 1 || !strings.Contains(got[0].Title, "is in stock") {
		t.Fatalf("want the restock recorded at once, got %+v", got)
	}
	d := p.Diagnostics()
	if d.HotPasses != 1 || !slices.Equal(d.HotRead, []string{"us/cameras"}) || !slices.Equal(d.HotChanged, []string{"us/cameras"}) {
		t.Errorf("diagnostics: %+v", d)
	}

	// Back in stock, so no longer hot: the next pass reads nothing.
	f.reads = nil
	p.lastPolled["cat:us/cameras"] = time.Time{}
	p.hotPass(ctx)
	if len(f.reads) != 0 {
		t.Errorf("read %v after the restock", f.reads)
	}
}

func TestHotPassUnchangedPage(t *testing.T) {
	p, f, n := hotSetup(t)
	f.unchanged["cameras"] = true
	p.hotPass(context.Background())
	if got := n.take(t, p); !slices.Equal(f.reads, []string{"cameras"}) || len(got) != 0 {
		t.Fatalf("reads %v, recorded %v", f.reads, got)
	}
	if d := p.Diagnostics(); !slices.Equal(d.HotRead, []string{"us/cameras"}) || len(d.HotChanged) != 0 {
		t.Errorf("diagnostics: read %v, changed %v", d.HotRead, d.HotChanged)
	}
	// An unchanged page leaves the cycle's schedule alone: a rolling region
	// still reads it in turn, which is what records it as checked.
	if !p.lastPolled["cat:us/cameras"].IsZero() {
		t.Error("an unchanged page counted as read")
	}
}

// A page the cycle has just read isn't read again by the next hot pass.
func TestHotPassSkipsPagesJustRead(t *testing.T) {
	p, f, _ := hotSetup(t)
	p.lastPolled["cat:us/cameras"] = time.Now().Add(-30 * time.Second)
	p.hotPass(context.Background())
	if len(f.reads) != 0 {
		t.Fatalf("read %v", f.reads)
	}
	p.lastPolled["cat:us/cameras"] = time.Now().Add(-90 * time.Second)
	p.hotPass(context.Background())
	if len(f.reads) != 1 {
		t.Fatalf("read %v", f.reads)
	}
}

func TestIdleRunsHotPasses(t *testing.T) {
	p, f, _ := hotSetup(t)
	p.hotEvery = 20 * time.Millisecond
	f.unchanged["cameras"] = true
	if !p.idle(context.Background(), 110*time.Millisecond, 1) {
		t.Fatal("idle returned false")
	}
	if n := len(f.reads); n < 3 || n > 5 {
		t.Errorf("%d hot reads in 110ms at one per 20ms", n)
	}
}

func TestIdleSkipsHotPassesWhileBackingOff(t *testing.T) {
	p, f, _ := hotSetup(t)
	p.hotEvery = 10 * time.Millisecond
	p.idle(context.Background(), 60*time.Millisecond, 2)
	if len(f.reads) != 0 {
		t.Errorf("read %v while backing off", f.reads)
	}
}

// A blocked hot read stops hot reads, and the next cycle waits at least as
// long as the store asked.
func TestIdleStopsHotPassesWhenBlocked(t *testing.T) {
	p, f, _ := hotSetup(t)
	p.hotEvery = 10 * time.Millisecond
	f.blocked = &unistore.HTTPError{Status: 429, RetryAfter: 150 * time.Millisecond}
	start := time.Now()
	p.idle(context.Background(), 50*time.Millisecond, 1)
	if took := time.Since(start); took < 150*time.Millisecond {
		t.Errorf("idle took %v; the store asked for 150ms", took)
	}
	if len(f.reads) != 1 {
		t.Errorf("%d reads after being blocked, want 1", len(f.reads))
	}
	if next := p.Diagnostics().NextCycle; next == nil || next.Before(start.Add(150*time.Millisecond)) {
		t.Errorf("next_cycle = %v", next)
	}
}

func TestIdleEndsWithContext(t *testing.T) {
	p, _, _ := hotSetup(t)
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(20*time.Millisecond, cancel)
	if p.idle(ctx, time.Hour, 1) {
		t.Error("want false once ctx ends")
	}
}

// The cycle after a hot pass leaves out a page the pass found changed and
// recorded within hotEvery, but still reads one it found unchanged, since only
// a full read records its products as checked.
func TestCycleSkipsPagesAHotPassRecorded(t *testing.T) {
	for _, tc := range []struct {
		name      string
		unchanged bool
		age       time.Duration
		want      []string
	}{
		{"changed", false, 0, []string{"switches"}},
		{"unchanged", true, 0, []string{"cameras", "switches"}},
		{"changed too long ago", false, 2 * time.Minute, []string{"cameras", "switches"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, f, _ := hotSetup(t)
			ctx := context.Background()
			if tc.unchanged {
				f.unchanged["cameras"] = true
			} else {
				f.pages["cameras"] = page("cameras", listing("cam", "cam", "cameras", "Available"))
			}
			p.hotPass(ctx)
			for _, r := range p.hotRecorded {
				r.at = r.at.Add(-tc.age)
			}
			f.reads = nil
			if p.cycle(ctx) {
				t.Fatal("blocked")
			}
			if !slices.Equal(f.reads, tc.want) {
				t.Errorf("cycle read %v, want %v", f.reads, tc.want)
			}
			if len(p.hotRecorded) != 0 {
				t.Errorf("hot records kept past the cycle: %v", p.hotRecorded)
			}
		})
	}
}

// The poller says when the data may have changed: after a hot pass that read a
// changed page, and after a cycle, but not after a hot pass that found nothing.
func TestOnChange(t *testing.T) {
	p, f, _ := hotSetup(t)
	var reasons []string
	p.SetOnChange(func(r string) { reasons = append(reasons, r) })
	ctx := context.Background()

	f.unchanged["cameras"] = true
	p.hotPass(ctx)
	if len(reasons) != 0 {
		t.Fatalf("an unchanged hot pass reported %v", reasons)
	}
	f.unchanged["cameras"] = false
	p.lastPolled["cat:us/cameras"] = time.Time{}
	p.hotPass(ctx)
	if !slices.Equal(reasons, []string{"hot pass"}) {
		t.Fatalf("reasons %v after a changed hot pass", reasons)
	}

	reasons = nil
	p.cfg.PollInterval = time.Hour
	p.hotEvery = 0
	ctx, cancel := context.WithCancel(ctx)
	p.SetOnChange(func(r string) { reasons = append(reasons, r); cancel() })
	p.Run(ctx) // one cycle, then the wait ends with ctx
	if !slices.Equal(reasons, []string{"poll cycle"}) {
		t.Errorf("reasons %v after a cycle", reasons)
	}
}

// A pinned page is read every pass, though nothing on it is hot, and before the automatic ones.
func TestHotPassReadsPinnedPages(t *testing.T) {
	p, f, _ := hotSetup(t)
	ctx := context.Background()
	if err := p.store.RecordCategories(ctx, "us", []string{"cameras", "switches"}, true, time.Now()); err != nil {
		t.Fatal(err)
	}
	for i, c := range []string{"switches", "cameras"} {
		if err := p.store.PinCategory(ctx, "us", c, "kim", time.Now().Add(time.Duration(i)*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	p.hotPass(ctx)
	// cameras is both pinned and hot, and read once.
	if !slices.Equal(f.reads, []string{"switches", "cameras"}) {
		t.Fatalf("reads %v, want the pins in order, each once", f.reads)
	}
	f.reads = nil
	p.lastPolled = map[string]time.Time{}
	if _, err := p.store.UnpinCategory(ctx, "us", "switches"); err != nil {
		t.Fatal(err)
	}
	p.hotPass(ctx)
	if !slices.Equal(f.reads, []string{"cameras"}) {
		t.Errorf("reads %v after unpinning, want only the hot page", f.reads)
	}
}
