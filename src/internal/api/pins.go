package api

import (
	"errors"
	"net/http"
	"time"

	"github.com/jakerobb/restock-radar/internal/auth"
	"github.com/jakerobb/restock-radar/internal/store"
)

// handlePinCategory pins a region's category page hot, so the poller reads it every minute between cycles.
func (srv *Server) handlePinCategory(w http.ResponseWriter, r *http.Request) {
	if !srv.guardMutation(w, r, false) {
		return
	}
	region, id := r.PathValue("region"), r.PathValue("id")
	err := srv.store.PinCategory(r.Context(), region, id, auth.FromContext(r.Context()).Actor(), time.Now())
	switch {
	case errors.Is(err, store.ErrUnknownCategory):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown category"})
	case errors.Is(err, store.ErrTooManyPins):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error() + "; unpin one first"})
	case err != nil:
		serverError(w, "failed to pin the category", err)
	default:
		srv.changed("category pinned")
		w.WriteHeader(http.StatusNoContent)
	}
}

// handleUnpinCategory unpins a category page, leaving it to the automatic hot rules.
func (srv *Server) handleUnpinCategory(w http.ResponseWriter, r *http.Request) {
	if !srv.guardMutation(w, r, false) {
		return
	}
	ok, err := srv.store.UnpinCategory(r.Context(), r.PathValue("region"), r.PathValue("id"))
	switch {
	case err != nil:
		serverError(w, "failed to unpin the category", err)
	case !ok:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not pinned"})
	default:
		srv.changed("category unpinned")
		w.WriteHeader(http.StatusNoContent)
	}
}
