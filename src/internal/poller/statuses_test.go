package poller

import (
	"context"
	"strings"
	"testing"
)

func TestWarnsOnceOfAnUnknownStatus(t *testing.T) {
	p, f, n := setup(t)
	ctx := context.Background()

	f.status = "PreOrderRegister"
	p.cycle(ctx)
	if len(n.sent) != 0 {
		t.Fatalf("a known status warned: %+v", n.sent)
	}

	// The first sight of a status the app doesn't know warns, retrying until the warning goes out.
	f.status = "PreOrderUnlock"
	n.fail = true
	p.cycle(ctx)
	n.fail = false
	p.cycle(ctx)
	var warnings []string
	for _, m := range n.sent {
		if strings.Contains(m.Title, "unknown status") {
			warnings = append(warnings, m.Title+": "+m.Body)
			if m.Click != "https://store.example/us/en/products/widget" {
				t.Errorf("link = %q", m.Click)
			}
		}
	}
	want := "Restock Radar: unknown status PreOrderUnlock: The US store gives Widget (W-1) a status the app doesn't know: PreOrderUnlock. The UI shows it as is until it's taught what it means."
	if len(warnings) != 1 || warnings[0] != want {
		t.Fatalf("warnings = %q", warnings)
	}

	// Once warned, never again, even after a restart.
	p.cycle(ctx)
	restarted := New(p.cfg, f, p.store, n)
	restarted.cycle(ctx)
	count := 0
	for _, m := range n.sent {
		if strings.Contains(m.Title, "unknown status") {
			count++
		}
	}
	if count != 1 {
		t.Errorf("warned %d times", count)
	}
}
