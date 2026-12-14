package publish

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestFileStorage(t *testing.T) {
	dir := t.TempDir()
	s, err := NewFileStorage(dir)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, k := range []string{"latest.json", "snap/1/v1/a.json", "snap/1/v1/products/us/x/specs.json", "manifests/1.json"} {
		if err := s.Put(ctx, k, []byte(k), ObjectMeta{}); err != nil {
			t.Fatal(err)
		}
	}
	if b, err := s.Get(ctx, "snap/1/v1/a.json"); err != nil || string(b) != "snap/1/v1/a.json" {
		t.Errorf("get: %q %v", b, err)
	}
	if err := s.Put(ctx, "latest.json", []byte("v2"), ObjectMeta{}); err != nil {
		t.Fatal(err)
	}
	if b, _ := s.Get(ctx, "latest.json"); string(b) != "v2" {
		t.Errorf("overwrite: %q", b)
	}
	if _, err := s.Get(ctx, "nope.json"); !errors.Is(err, ErrNotFound) {
		t.Errorf("missing key: %v", err)
	}

	keys, err := s.List(ctx, "snap/")
	if want := []string{"snap/1/v1/a.json", "snap/1/v1/products/us/x/specs.json"}; err != nil || !slices.Equal(keys, want) {
		t.Errorf("list snap/: %q %v, want %q", keys, err, want)
	}

	// Deleting removes the directories it empties, and a missing key is fine.
	if err := s.Delete(ctx, "snap/1/v1/products/us/x/specs.json"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "snap/1/v1/products")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("empty directories left behind: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "snap/1/v1")); err != nil {
		t.Errorf("a directory still in use was removed: %v", err)
	}
	if err := s.Delete(ctx, "snap/1/v1/products/us/x/specs.json"); err != nil {
		t.Errorf("deleting a missing key: %v", err)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Errorf("root removed: %v", err)
	}

	for _, bad := range []string{"", "/abs", "../up", "a/../b", "a//b", "a/./b", `a\b`, ".", ".."} {
		if err := s.Put(ctx, bad, nil, ObjectMeta{}); err == nil {
			t.Errorf("Put(%q) accepted", bad)
		}
	}
}
