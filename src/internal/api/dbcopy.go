package api

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strconv"
	"time"

	"github.com/jakerobb/restock-radar/internal/dbcopy"
)

// Backups is the part of the backup runner the server needs.
type Backups interface {
	Now(ctx context.Context) (dbcopy.Copy, error)
}

const (
	// Each backup pushes the oldest one out once there are backup_keep of them,
	// so this also bounds how fast the older ones can be lost.
	backupsPerWindow = 3
	backupsWindow    = time.Hour
	// backupTimeout is within the server's write timeout, so a slow volume gets an answer too.
	backupTimeout = addTimeout
)

type backupResponse struct {
	File  string    `json:"file"`
	Bytes int64     `json:"bytes"`
	At    time.Time `json:"at"`
}

// handleBackUp copies the database to the backup directory now, instead of
// waiting for the next scheduled backup. Like a refresh, the request has no
// body, so the Origin check is what stops another site from sending it.
func (srv *Server) handleBackUp(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-site request refused"})
		return
	}
	if srv.backups == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "backups are off on this server (backup_dir isn't set)"})
		return
	}
	if ok, wait := srv.backupLimit.allow(); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "too many backups in the last hour; try again later"})
		return
	}

	// Leaving the page doesn't stop a backup that has started.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), backupTimeout)
	defer cancel()
	made, err := srv.backups.Now(ctx)
	switch {
	case errors.Is(err, dbcopy.ErrBusy):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
	case err != nil:
		serverError(w, "failed to back up the database", err)
	default:
		writeJSON(w, http.StatusCreated, backupResponse{File: filepath.Base(made.Path), Bytes: made.Bytes, At: made.At})
	}
}
