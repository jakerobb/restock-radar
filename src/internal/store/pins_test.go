package store

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestPinCategory(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	var ids []string
	for i := range MaxPinnedCategories + 1 {
		ids = append(ids, fmt.Sprintf("cat-%02d", i))
	}
	if err := s.RecordCategories(ctx, "us", ids, false, now); err != nil {
		t.Fatal(err)
	}

	if err := s.PinCategory(ctx, "us", "nope", "kim", now); !errors.Is(err, ErrUnknownCategory) {
		t.Errorf("unknown category: err = %v", err)
	}
	if err := s.PinCategory(ctx, "eu", "cat-00", "kim", now); !errors.Is(err, ErrUnknownCategory) {
		t.Errorf("category read only in another region: err = %v", err)
	}
	for i, id := range ids[:MaxPinnedCategories] {
		if err := s.PinCategory(ctx, "us", id, "kim", now.Add(time.Duration(i)*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	// Pinning one already pinned changes nothing, even at the limit.
	if err := s.PinCategory(ctx, "us", "cat-00", "lee", now.Add(time.Hour)); err != nil {
		t.Errorf("re-pin: %v", err)
	}
	if err := s.PinCategory(ctx, "us", ids[MaxPinnedCategories], "kim", now); !errors.Is(err, ErrTooManyPins) {
		t.Errorf("past the limit: err = %v", err)
	}

	pins, err := s.PinnedCategories(ctx)
	if err != nil || len(pins) != MaxPinnedCategories {
		t.Fatalf("pins = %v (%v)", pins, err)
	}
	if p := pins[0]; p.Region != "us" || p.Category != "cat-00" || p.PinnedBy != "kim" || !p.PinnedAt.Equal(now) {
		t.Errorf("first pin = %+v", p)
	}

	st, err := s.Status(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	pinned := 0
	for _, c := range st.Categories {
		if c.Pinned {
			pinned++
		}
	}
	if pinned != MaxPinnedCategories {
		t.Errorf("status shows %d pinned, want %d", pinned, MaxPinnedCategories)
	}

	if ok, err := s.UnpinCategory(ctx, "us", "cat-00"); !ok || err != nil {
		t.Errorf("unpin: %v, %v", ok, err)
	}
	if ok, err := s.UnpinCategory(ctx, "us", "cat-00"); ok || err != nil {
		t.Errorf("unpin again: %v, %v; want not pinned", ok, err)
	}
	if err := s.PinCategory(ctx, "us", ids[MaxPinnedCategories], "kim", now); err != nil {
		t.Errorf("pin after making room: %v", err)
	}
}
