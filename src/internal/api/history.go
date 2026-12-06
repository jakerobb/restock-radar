package api

import (
	"net/http"
	"strconv"
	"time"
)

const (
	defaultHistoryDays = 30
	maxHistoryDays     = 365
)

// handleHistory returns the stock and price timelines over the last ?days
// (default 30) of the listed variants that changed in that window. The UI
// draws the others as a flat line from their state in /v1/products. The
// window ends at the latest check, not the time of
// the request, so the response stays the same (and its ETag matches) until
// the poller reads something. The UI slides the window along with its own
// clock.
func (srv *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	days := defaultHistoryDays
	if v := r.URL.Query().Get("days"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "days must be a positive integer"})
			return
		}
		days = min(n, maxHistoryDays)
	}
	latest, err := srv.store.LatestCheck(r.Context())
	if err != nil {
		serverError(w, "failed to read history", err)
		return
	}
	until := time.Now().UTC()
	if latest != nil {
		until = latest.UTC()
	}
	since := until.AddDate(0, 0, -days)

	history, err := srv.store.History(r.Context(), since)
	if err != nil {
		serverError(w, "failed to read history", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"since": since, "until": until, "variants": nonNil(history)})
}
