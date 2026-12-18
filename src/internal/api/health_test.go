package api

import (
	"encoding/json"
	"testing"

	"github.com/jakerobb/restock-radar/internal/buildinfo"
)

// /health reports the commit the binary was built from, when it was stamped
// with one, so the end-to-end tests can wait for a preview to run theirs.
func TestHealthReportsRevision(t *testing.T) {
	srv, _ := newTestServer(t)
	health := func() map[string]any {
		rec := request(srv, "GET", "/health", "", nil)
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != 200 {
			t.Fatalf("status %d, body %q: %v", rec.Code, rec.Body.String(), err)
		}
		return body
	}
	if _, ok := health()["revision"]; ok {
		t.Error("an unstamped build reports a revision")
	}
	old := buildinfo.Revision
	t.Cleanup(func() { buildinfo.Revision = old })
	buildinfo.Revision = "0123abc"
	if got := health()["revision"]; got != "0123abc" {
		t.Errorf("revision = %v, want 0123abc", got)
	}
}
