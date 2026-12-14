package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

func TestRunSnapshot(t *testing.T) {
	dir := t.TempDir()
	db := filepath.Join(dir, "t.db")
	st, err := store.Open(db)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Apply(context.Background(), "us", &unistore.Product{
		ID: "p1", Slug: "widget", Title: "Widget",
		Variants: []unistore.Variant{{ID: "v1", SKU: "W-1", Title: "US", Status: "Available", Price: &unistore.Money{Amount: 1000, Currency: "USD"}}},
	}, time.Now()); err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	cfg := filepath.Join(dir, "config.yaml")
	if err := os.WriteFile(cfg, []byte("ntfy:\n  url: https://ntfy.example\n  topic: t\nregions:\n  - id: us\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(dir, "site")

	run := func() string {
		t.Helper()
		var o, e bytes.Buffer
		if code := runSnapshot([]string{"--config", cfg, "--db", db, "--out", out, "--no-devices"}, &o, &e); code != 0 {
			t.Fatalf("exit %d: %s%s", code, o.String(), e.String())
		}
		return o.String()
	}
	first := run()
	if !strings.Contains(first, "0 kept from earlier snapshots") {
		t.Errorf("first run: %s", first)
	}
	b, err := os.ReadFile(filepath.Join(out, "latest.json"))
	if err != nil {
		t.Fatal(err)
	}
	var ptr struct{ Snapshot, Index string }
	if err := json.Unmarshal(b, &ptr); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(out, "snap", ptr.Snapshot, "v1", "products", "us", "widget", "specs.json")); err != nil {
		t.Error(err)
	}
	if _, err := os.Stat(filepath.Join(out, filepath.FromSlash(ptr.Index))); err != nil {
		t.Error(err)
	}

	if second := run(); !strings.Contains(second, ", 0 product specs made") {
		t.Errorf("second run remade unchanged specs: %s", second)
	}
}

func TestRunSnapshotUsage(t *testing.T) {
	for name, args := range map[string][]string{
		"no out":   {},
		"both":     {"--out", t.TempDir(), "--to-bucket"},
		"extra":    {"--out", t.TempDir(), "extra"},
		"bad flag": {"--nope"},
	} {
		var o, e bytes.Buffer
		if code := runSnapshot(args, &o, &e); code != 2 {
			t.Errorf("%s: exit %d", name, code)
		}
	}
	var o, e bytes.Buffer
	if code := runSnapshot([]string{"--out", t.TempDir(), "--config", filepath.Join(t.TempDir(), "missing.yaml")}, &o, &e); code != 1 {
		t.Errorf("missing config: exit %d", code)
	}

	// A database that isn't there is an error, not a new empty one.
	dir := t.TempDir()
	cfg := filepath.Join(dir, "config.yaml")
	if err := os.WriteFile(cfg, []byte("ntfy:\n  url: https://ntfy.example\n  topic: t\nregions:\n  - id: us\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	db := filepath.Join(dir, "missing.db")
	if code := runSnapshot([]string{"--out", filepath.Join(dir, "site"), "--config", cfg, "--db", db}, &o, &e); code != 1 {
		t.Errorf("missing database: exit %d", code)
	}
	if _, err := os.Stat(db); !os.IsNotExist(err) {
		t.Errorf("a database was created: %v", err)
	}

	// --to-bucket needs a usable publish section, enabled or not.
	e.Reset()
	if code := runSnapshot([]string{"--to-bucket", "--config", cfg}, &o, &e); code != 1 || !strings.Contains(e.String(), "publish.endpoint") {
		t.Errorf("to-bucket with no publish section: exit %d, %s", code, e.String())
	}
}
