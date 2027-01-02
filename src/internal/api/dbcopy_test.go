package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/dbcopy"
)

type fakeBackups struct {
	err   error
	taken int
}

func (f *fakeBackups) Now(context.Context) (dbcopy.Copy, error) {
	f.taken++
	return dbcopy.Copy{Path: "/backups/restock-radar-20270101-120000.db", Bytes: 4096, At: time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)}, f.err
}

func TestBackUp(t *testing.T) {
	srv, _ := newTestServer(t)
	fb := &fakeBackups{}
	srv.SetBackups(fb)

	rec := request(srv, "POST", "/v1/backups", "", nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body)
	}
	// The file's name, not where it is on the server.
	want := `{"file":"restock-radar-20270101-120000.db","bytes":4096,"at":"2027-01-01T12:00:00Z"}`
	if got := strings.TrimSpace(rec.Body.String()); got != want {
		t.Errorf("response = %s, want %s", got, want)
	}
	if fb.taken != 1 {
		t.Errorf("took %d backups, want 1", fb.taken)
	}
}

func TestBackUpErrors(t *testing.T) {
	for name, c := range map[string]struct {
		err  error
		want int
	}{
		"one under way": {dbcopy.ErrBusy, http.StatusConflict},
		"failed":        {errors.New("disk: boom"), http.StatusInternalServerError},
	} {
		t.Run(name, func(t *testing.T) {
			srv, _ := newTestServer(t)
			srv.SetBackups(&fakeBackups{err: c.err})
			rec := request(srv, "POST", "/v1/backups", "", nil)
			if rec.Code != c.want {
				t.Fatalf("status = %d, want %d: %s", rec.Code, c.want, rec.Body)
			}
			if strings.Contains(rec.Body.String(), "boom") {
				t.Errorf("leaked internal error: %s", rec.Body)
			}
		})
	}
}

func TestBackUpWithBackupsOff(t *testing.T) {
	srv, _ := newTestServer(t)
	rec := request(srv, "POST", "/v1/backups", "", nil)
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "backup_dir") {
		t.Errorf("status = %d: %s", rec.Code, rec.Body)
	}
}

func TestBackUpRefusesCrossSiteRequestsAndFloods(t *testing.T) {
	srv, _ := newTestServer(t)
	fb := &fakeBackups{}
	srv.SetBackups(fb)
	for _, h := range []map[string]string{{"Origin": "https://evil.example"}, {"Sec-Fetch-Site": "cross-site"}} {
		if rec := request(srv, "POST", "/v1/backups", "", h); rec.Code != http.StatusForbidden {
			t.Errorf("%v: status = %d, want 403", h, rec.Code)
		}
	}
	if fb.taken != 0 {
		t.Errorf("a cross-site request took a backup")
	}

	for range backupsPerWindow {
		if rec := request(srv, "POST", "/v1/backups", "", nil); rec.Code != http.StatusCreated {
			t.Fatalf("status = %d: %s", rec.Code, rec.Body)
		}
	}
	rec := request(srv, "POST", "/v1/backups", "", nil)
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Errorf("over the limit: %d, Retry-After %q", rec.Code, rec.Header().Get("Retry-After"))
	}
	if fb.taken != backupsPerWindow {
		t.Errorf("took %d backups, want %d", fb.taken, backupsPerWindow)
	}
}
