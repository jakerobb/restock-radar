package store

import (
	"context"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/specs"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

func TestSpecsSignatures(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	p := product("Available", 1000)
	p.Detailed = true
	p.Specs = []unistore.Spec{{SectionID: "s", Section: "Overview", SectionType: "Standard", FeatureID: "f1", Label: "PoE Budget", Kind: unistore.SpecText, Value: "30W"}}
	if _, err := s.Apply(ctx, "us", p, now); err != nil {
		t.Fatal(err)
	}
	sig := func() string {
		t.Helper()
		sigs, err := s.SpecsSignatures(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(sigs) != 1 || sigs[0].Region != "us" || sigs[0].Slug != "widget" || sigs[0].Signature == "" {
			t.Fatalf("signatures %+v", sigs)
		}
		return sigs[0].Signature
	}

	first := sig()
	// Another read of the same specification changes nothing.
	if _, err := s.Apply(ctx, "us", p, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if got := sig(); got != first {
		t.Error("signature changed with nothing to change it")
	}

	// A new specification does.
	p.Specs[0].Value = "60W"
	if _, err := s.Apply(ctx, "us", p, now.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	second := sig()
	if second == first {
		t.Error("signature unchanged by a new specification")
	}

	// So do overrides, even two changes within the same second.
	o := specs.Override{Region: "us", Slug: "widget", Action: specs.ActionSet, Section: "Overview", Label: "PoE Budget", Value: "40W"}
	at := now.Add(3 * time.Minute)
	if _, err := s.UpsertOverride(ctx, o, at); err != nil {
		t.Fatal(err)
	}
	third := sig()
	if third == second {
		t.Error("signature unchanged by an override")
	}
	o.Value = "45W"
	if _, err := s.UpsertOverride(ctx, o, at); err != nil {
		t.Fatal(err)
	}
	if got := sig(); got == third {
		t.Error("signature unchanged by an override changed in the same second")
	}
}
