package store

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

func TestPreOrdersAreRecorded(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 12, 15, 17, 0, 0, 0, time.UTC)
	read := func(status string, pre unistore.PreOrder, when time.Time) []Event {
		t.Helper()
		p := product(status, 19900)
		p.Variants[0].PreOrder = pre
		events, err := s.Apply(ctx, "us", p, when)
		if err != nil {
			t.Fatal(err)
		}
		return events
	}
	open := unistore.PreOrder{LaunchDate: "2027-01-31", CustomerCap: 2, WindowHours: 36}
	full := open
	full.QueueFull = true

	read(unistore.StatusComingSoon, unistore.PreOrder{}, t0)
	// Pre-orders open: a status event that says the line has room, and the launch date, kept as history.
	opened := read(unistore.StatusPreOrderRegister, open, t0.Add(time.Hour))
	if len(opened) != 2 {
		t.Fatalf("opening: %+v", opened)
	}
	if e := opened[0]; e.Kind != KindStatus || e.NewStatus != unistore.StatusPreOrderRegister || e.NewQueueFull || e.NotifiedAt != nil {
		t.Errorf("status event = %+v", e)
	}
	if e := opened[1]; e.Kind != KindPreOrderLaunch || e.OldLaunchDate != "" || e.NewLaunchDate != "2027-01-31" || e.NotifiedAt == nil {
		t.Errorf("launch event = %+v, want a silent preorder_launch event", e)
	}
	vs, err := s.Variants(ctx, "us")
	if err != nil {
		t.Fatal(err)
	}
	if v := vs[0]; v.PreOrder == nil || *v.PreOrder != open || v.LastChange != "Available for pre-order" {
		t.Errorf("variant = %+v (pre-order %+v)", v, v.PreOrder)
	}

	// The line fills up, then makes room again: each a change of its own, notified.
	filled := read(unistore.StatusPreOrderRegister, full, t0.Add(2*time.Hour))
	if len(filled) != 1 || filled[0].Kind != KindPreOrderQueue || filled[0].OldQueueFull || !filled[0].NewQueueFull {
		t.Fatalf("filling up: %+v", filled)
	}
	vs, _ = s.Variants(ctx, "us")
	if v := vs[0]; !v.LastChanged.Equal(t0.Add(2*time.Hour)) || v.LastChange != "Pre-orders full" {
		t.Errorf("last change = %q at %v", v.LastChange, v.LastChanged)
	}
	reopened := read(unistore.StatusPreOrderRegister, open, t0.Add(3*time.Hour))
	if len(reopened) != 1 || reopened[0].Kind != KindPreOrderQueue || !reopened[0].OldQueueFull || reopened[0].NewQueueFull {
		t.Fatalf("reopening: %+v", reopened)
	}
	vs, _ = s.Variants(ctx, "us")
	if v := vs[0]; v.LastChange != "Pre-orders reopened" {
		t.Errorf("last change = %q", v.LastChange)
	}

	// A launch date moving changes nothing that can be had.
	moved := open
	moved.LaunchDate = "2027-02-28"
	if events := read(unistore.StatusPreOrderRegister, moved, t0.Add(4*time.Hour)); len(events) != 1 || events[0].Kind != KindPreOrderLaunch {
		t.Fatalf("moving the date: %+v", events)
	}
	vs, _ = s.Variants(ctx, "us")
	if !vs[0].LastChanged.Equal(t0.Add(3 * time.Hour)) {
		t.Errorf("last changed = %v, want the reopening", vs[0].LastChanged)
	}

	// On sale: the store drops the pre-order, which the status event says was open.
	sale := read(unistore.StatusAvailable, unistore.PreOrder{}, t0.Add(5*time.Hour))
	if len(sale) != 2 || sale[0].Kind != KindStatus || sale[0].OldQueueFull || sale[1].Kind != KindPreOrderLaunch {
		t.Fatalf("on sale: %+v", sale)
	}
	vs, _ = s.Variants(ctx, "us")
	if vs[0].PreOrder != nil {
		t.Errorf("pre-order = %+v, want none", vs[0].PreOrder)
	}

	pending, err := s.PendingEvents(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, e := range pending {
		kinds = append(kinds, e.Kind)
	}
	if want := []string{KindStatus, KindPreOrderQueue, KindPreOrderQueue, KindStatus}; !slices.Equal(kinds, want) {
		t.Errorf("pending = %v, want %v", kinds, want)
	}

	// History draws stock and price: the queue and launch date aren't in it.
	h, err := s.History(ctx, t0.Add(-time.Hour))
	if err != nil || len(h) != 1 {
		t.Fatalf("history = %+v (%v)", h, err)
	}
	if n := len(h[0].Points); n != 3 {
		t.Errorf("history has %d points, want the start and two status changes: %+v", n, h[0].Points)
	}
}

func TestUnknownStatusesAreRememberedOnce(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	t0 := time.Date(2026, 12, 16, 9, 0, 0, 0, time.UTC)
	if got, err := s.UnknownStatuses(ctx); err != nil || len(got) != 0 {
		t.Fatalf("unknown statuses = %v (%v)", got, err)
	}
	for i, slug := range []string{"ur", "ur-rack"} {
		if err := s.RecordUnknownStatus(ctx, "PreOrderUnlock", "us", slug, t0.Add(time.Duration(i)*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.UnknownStatuses(ctx)
	if err != nil || len(got) != 1 || !got["PreOrderUnlock"] {
		t.Errorf("unknown statuses = %v (%v)", got, err)
	}
	var slug string
	if err := s.db.QueryRowContext(ctx, `SELECT slug FROM unknown_statuses`).Scan(&slug); err != nil || slug != "ur" {
		t.Errorf("first seen on %q (%v), want ur", slug, err)
	}
}
