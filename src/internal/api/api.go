package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/jakerobb/restock-radar/internal/auth"
	"github.com/jakerobb/restock-radar/internal/buildinfo"
	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/poller"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unifidevices"
	"github.com/jakerobb/restock-radar/internal/webui"
)

const (
	defaultEventLimit = 100
	maxEventLimit     = 1000
)

// Poller is the part of the poller the server needs.
type Poller interface {
	Metrics() *metrics.Metrics
	LastCycle() time.Time
	Diagnostics() poller.Diagnostics
	Add(ctx context.Context, input, regionID string) (*poller.AddResult, error)
	Refresh(ctx context.Context, regionID, slug string) (*poller.RefreshResult, error)
}

// Server serves the web UI and exposes current state and change history as
// JSON. The JSON API is region-aware: an empty ?region= means all regions.
type Server struct {
	store  *store.Store
	poller Poller
	cfg    *config.Config
	// adds limits how fast products can be added, since each one is checked
	// against the live store.
	adds *windowLimiter
	// overrides limits changes to the user's spec overrides, which re-derive a product each.
	overrides *windowLimiter
	// refreshes limits on-demand fetches of a product, each of which is a request to the live store.
	refreshes *windowLimiter
	// backups takes database backups on demand; nil when backups are off.
	backups Backups
	// backupLimit limits those, since each one pushes the oldest backup out.
	backupLimit *windowLimiter
	// auth says who each request is from, and so what it may change.
	auth auth.Authenticator
	// devices is Ubiquiti's public list of devices, for matching the codes a console reports to products.
	devices DeviceSource
	// onChange, when set, is told when a request changed what the read API serves (see SetOnChange).
	onChange func(reason string)
}

// DeviceSource gives Ubiquiti's device list.
type DeviceSource interface {
	Devices(ctx context.Context) ([]unifidevices.Device, error)
}

const (
	addsPerWindow = 10
	addsWindow    = time.Minute

	refreshesPerWindow = 10
	refreshesWindow    = time.Minute
)

func New(s *store.Store, p Poller, cfg *config.Config) *Server {
	return &Server{store: s, poller: p, cfg: cfg, adds: newWindowLimiter(addsPerWindow, addsWindow), overrides: newWindowLimiter(overridesPerWindow, overridesWindow), refreshes: newWindowLimiter(refreshesPerWindow, refreshesWindow), backupLimit: newWindowLimiter(backupsPerWindow, backupsWindow), auth: auth.New(cfg.Auth), devices: unifidevices.New(cfg.UserAgent)}
}

// Anonymous returns a copy of the server that treats every request as from
// somebody who isn't signed in, whatever the config's auth mode, for building
// the public snapshot (internal/publish). It shares the original's store,
// poller and rate limits.
func (srv *Server) Anonymous() *Server {
	c := *srv
	c.auth = auth.Anonymous()
	return &c
}

// SetOnChange has f told, with a reason, whenever a request changes what the
// read API serves: an override, or the list of products with no specs to
// expect. Adding and refreshing products go through the poller, which says so
// itself. f must be safe for concurrent use and must not block.
func (srv *Server) SetOnChange(f func(reason string)) { srv.onChange = f }

func (srv *Server) changed(reason string) {
	if srv.onChange != nil {
		srv.onChange(reason)
	}
}

// SetDevices replaces where Ubiquiti's device list comes from.
func (srv *Server) SetDevices(d DeviceSource) { srv.devices = d }

// SetBackups lets the server back the database up on demand. Without it, that
// is refused.
func (srv *Server) SetBackups(b Backups) { srv.backups = b }

func (srv *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/products", revalidate(srv.handleProducts))
	mux.HandleFunc("POST /v1/items", srv.require(auth.WatchlistWrite, srv.handleAddItem))
	mux.HandleFunc("GET /v1/products/{region}/{slug}/specs", revalidate(srv.handleProductSpecs))
	mux.HandleFunc("POST /v1/products/{region}/{slug}/refresh", srv.require(auth.ProductsRefresh, srv.handleRefreshProduct))
	mux.HandleFunc("GET /v1/derived", revalidate(srv.handleDerived))
	mux.HandleFunc("GET /v1/overrides", revalidate(srv.handleOverrides))
	mux.HandleFunc("PUT /v1/overrides", srv.require(auth.OverridesWrite, srv.handlePutOverride))
	mux.HandleFunc("DELETE /v1/overrides/{id}", srv.require(auth.OverridesWrite, srv.handleDeleteOverride))
	mux.HandleFunc("GET /v1/overrides/history", srv.require(auth.OverridesWrite, srv.handleOverrideHistory))
	mux.HandleFunc("GET /v1/specs/gaps", revalidate(srv.handleSpecsGaps))
	mux.HandleFunc("PUT /v1/specs/not-expected", srv.require(auth.OverridesWrite, srv.handleMarkSpecsNotExpected))
	mux.HandleFunc("DELETE /v1/specs/not-expected/{slug}", srv.require(auth.OverridesWrite, srv.handleUnmarkSpecsNotExpected))
	mux.HandleFunc("PUT /v1/categories/{region}/{id}/pin", srv.require(auth.CategoriesPin, srv.handlePinCategory))
	mux.HandleFunc("DELETE /v1/categories/{region}/{id}/pin", srv.require(auth.CategoriesPin, srv.handleUnpinCategory))
	mux.HandleFunc("POST /v1/backups", srv.require(auth.BackupsWrite, srv.handleBackUp))
	mux.HandleFunc("GET /v1/unifi-devices", revalidate(srv.handleUnifiDevices))
	mux.HandleFunc("GET /v1/me", srv.handleMe)
	mux.HandleFunc("GET /health", srv.handleHealth)
	mux.HandleFunc("GET /metrics", srv.handleMetrics)
	mux.HandleFunc("GET /v1/history", revalidate(srv.handleHistory))
	mux.HandleFunc("GET /v1/variants", revalidate(srv.handleVariants))
	mux.HandleFunc("GET /v1/events", revalidate(srv.handleEvents))
	mux.HandleFunc("GET /v1/status", revalidate(srv.handleStatus))
	mux.HandleFunc("GET /v1/debug/poller", srv.handleDebugPoller)
	// Everything else is the web UI; the patterns above are more specific.
	mux.Handle("GET /", webui.Handler())
	return securityHeaders(encodeResponses(mux))
}

// Serve listens until ctx is cancelled, then shuts down gracefully.
func (srv *Server) Serve(ctx context.Context) error {
	server := &http.Server{
		Addr:              fmt.Sprintf("0.0.0.0:%d", srv.cfg.HTTPPort),
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       15 * time.Second,
		// Adding a product fetches from the store, which can take most of
		// addTimeout; the write timeout leaves room for the response after it.
		WriteTimeout:   addTimeout + 15*time.Second,
		IdleTimeout:    60 * time.Second,
		MaxHeaderBytes: 16 << 10,
	}
	errCh := make(chan error, 1)
	go func() { errCh <- server.ListenAndServe() }()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(shutdownCtx)
	}
}

// handleMetrics serves Prometheus metrics: the poller's counters plus a few
// gauges read from the database.
func (srv *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	stats, err := srv.store.Stats(r.Context())
	if err != nil {
		serverError(w, "failed to read stats", err)
		return
	}
	g := metrics.Gauges{WatchedItems: stats.Items, PendingEvents: stats.PendingEvents, VariantsByStatus: stats.VariantsByStatus}
	if srv.cfg.Push.Enabled {
		ps, err := srv.store.PushStats(r.Context())
		if err != nil {
			serverError(w, "failed to read push stats", err)
			return
		}
		g.PushTargets, g.PushSubscriptions, g.PushHeld, g.PushOutbox = ps.Targets, ps.Subscriptions, ps.Held, ps.Outbox
	}
	// Render into a buffer first, so a failure above can still be a 500.
	var buf bytes.Buffer
	srv.poller.Metrics().Render(&buf, g)
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	if _, err := w.Write(buf.Bytes()); err != nil {
		slog.Error("failed to write metrics response", "err", err)
	}
}

// handleHealth reports the process is up and when the poller last finished.
func (srv *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	body := map[string]any{"status": "ok"}
	if buildinfo.Revision != "" {
		body["revision"] = buildinfo.Revision
	}
	if t := srv.poller.LastCycle(); !t.IsZero() {
		body["last_poll"] = t.UTC()
	}
	writeJSON(w, http.StatusOK, body)
}

// handleDebugPoller reports the poller's in-memory state (cycle timing, backoff,
// and which items are failing and why), which neither the database nor the
// metrics hold. Like the rest of the read API it needs no permission: it names
// products and store error text, nothing about people.
func (srv *Server) handleDebugPoller(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, srv.poller.Diagnostics())
}

func (srv *Server) handleVariants(w http.ResponseWriter, r *http.Request) {
	variants, err := srv.store.Variants(r.Context(), r.URL.Query().Get("region"))
	if err != nil {
		serverError(w, "failed to list variants", err)
		return
	}
	writeJSON(w, http.StatusOK, nonNil(variants))
}

// handleEvents lists changes with id > ?since (default 0), oldest first, so
// a client can page forward by passing the last id it saw.
func (srv *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	since, limit := int64(0), defaultEventLimit
	if v := q.Get("since"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "since must be a non-negative integer"})
			return
		}
		since = n
	}
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "limit must be a positive integer"})
			return
		}
		limit = min(n, maxEventLimit)
	}

	events, err := srv.store.Events(r.Context(), q.Get("region"), since, limit)
	if err != nil {
		serverError(w, "failed to list events", err)
		return
	}
	writeJSON(w, http.StatusOK, nonNil(events))
}

func nonNil[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}

func serverError(w http.ResponseWriter, msg string, err error) {
	slog.Error(msg, "err", err)
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": msg})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Error("failed to encode JSON response", "err", err)
	}
}

// handleUnifiDevices serves Ubiquiti's device list, cut down to what the plan's UniFi import needs to turn the
// model codes in a console's support file or backup into products. It holds nothing about the user: the import
// reads their file in the browser and only ever asks for this.
func (srv *Server) handleUnifiDevices(w http.ResponseWriter, r *http.Request) {
	if srv.cfg.Offline {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "the UniFi device list is unavailable on an offline server"})
		return
	}
	devices, err := srv.devices.Devices(r.Context())
	if err != nil {
		slog.Error("failed to read the UniFi device list", "err", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "the UniFi device list is unavailable"})
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=3600")
	writeJSON(w, http.StatusOK, map[string]any{"devices": devices})
}
