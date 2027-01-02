package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jakerobb/restock-radar/internal/api"
	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/dbcopy"
	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/notify"
	"github.com/jakerobb/restock-radar/internal/poller"
	"github.com/jakerobb/restock-radar/internal/publish"
	"github.com/jakerobb/restock-radar/internal/push"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/techspecs"
	"github.com/jakerobb/restock-radar/internal/unistore"
	"github.com/jakerobb/restock-radar/internal/util"
	"github.com/jakerobb/restock-radar/internal/webui"
)

func main() {
	// The query subcommand needs no logging, config load or migration.
	if len(os.Args) > 1 && os.Args[1] == "query" {
		os.Exit(runQuery(os.Args[2:], os.Stdin, os.Stdout, os.Stderr))
	}
	if len(os.Args) > 1 && os.Args[1] == "fixture" {
		os.Exit(runFixture(os.Args[2:], os.Stdout, os.Stderr))
	}
	if len(os.Args) > 1 && os.Args[1] == "snapshot" {
		os.Exit(runSnapshot(os.Args[2:], os.Stdout, os.Stderr))
	}
	if len(os.Args) > 1 && os.Args[1] == "vapid-keys" {
		os.Exit(runVAPIDKeys(os.Stdout, os.Stderr))
	}

	logLevel := slog.LevelInfo
	if strings.ToLower(os.Getenv("LOG_LEVEL")) == "debug" {
		logLevel = slog.LevelDebug
	}
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: logLevel,
	})))

	cfg, err := config.Load()
	if err != nil {
		slog.Error("failed to load config", "err", err)
		os.Exit(1)
	}

	slog.Info("configuration loaded",
		"poll_interval", cfg.PollInterval,
		"poll_jitter", cfg.PollJitter,
		"http_port", cfg.HTTPPort,
		"db_path", cfg.DBPath,
		"ntfy_url", redactURL(cfg.Ntfy.URL),
		"ntfy_topic", cfg.Ntfy.Topic,
		"regions", len(cfg.Regions),
		"items", len(cfg.Items),
		"max_items", cfg.MaxItems,
		"backup_dir", cfg.BackupDir,
		"publish", cfg.Publish.Enabled,
		"publish_endpoint", cfg.Publish.Endpoint,
		"publish_bucket", cfg.Publish.Bucket,
		"publish_prefix", cfg.Publish.Prefix,
		"offline", cfg.Offline,
		"push", cfg.Push.Enabled,
		"push_api_url", cfg.Push.APIURL,
	)

	st, err := store.Open(cfg.DBPath)
	if err != nil {
		slog.Error("failed to open database", "err", err)
		os.Exit(1)
	}
	defer util.CloseCleanly(st)

	// An offline server runs on a copy of another's database, so its watch list
	// is that one's: syncing it to this config (which names no items) would
	// empty it.
	if cfg.Offline {
		slog.Info("offline: watch list left as the database has it")
	} else {
		keys := make([]store.ItemKey, len(cfg.Items))
		for i, it := range cfg.Items {
			keys[i] = store.ItemKey{Region: it.Region, Slug: it.Slug}
		}
		added, removed, err := st.SyncConfigItems(context.Background(), keys, time.Now())
		if err != nil {
			slog.Error("failed to sync watch list from config", "err", err)
			os.Exit(1)
		}
		slog.Info("watch list synced from config", "added", added, "removed", removed)
	}

	// Products whose specifications were stored before the current derivation
	// (or before anything was derived) are derived from what is stored; nothing
	// is fetched.
	// A failure is logged and does not stop startup: stock and price come first.
	if n, err := st.RederiveStale(context.Background(), time.Now()); err != nil {
		slog.Error("failed to derive stored specifications", "err", err)
	} else if n > 0 {
		slog.Info("derived stored specifications", "products", n)
	}
	// Events recorded before they had a context get one, worked out from the
	// history before each. Likewise, a failure doesn't stop startup.
	if n, err := st.FillEventContext(context.Background()); err != nil {
		slog.Error("failed to fill in event context", "err", err)
	} else if n > 0 {
		slog.Info("filled in event context", "events", n)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	client := unistore.New(cfg.UserAgent)
	ntfy := notify.NewNtfy(cfg.Ntfy.URL, cfg.Ntfy.Topic, cfg.Ntfy.Token)
	p := poller.New(cfg, client, st, ntfy)
	p.SetCategoryLister(client)
	p.SetStorefrontLister(client)
	p.SetTechSpecs(techspecs.New(cfg.UserAgent))
	srv := api.New(st, p, cfg)

	// The public snapshot is published whenever the poller or an edit changes
	// the data. Hooks go in before the poller starts.
	if cfg.Publish.Enabled {
		bucket, err := newBucket(cfg.Publish)
		if err != nil {
			slog.Error("failed to set up publishing", "err", err)
			os.Exit(1)
		}
		runner := publish.NewRunner(publish.New(publish.Options{
			Handler:  srv.Anonymous().Handler(),
			Catalog:  st,
			Storage:  bucket,
			Keep:     cfg.Publish.KeepSnapshots,
			LastPoll: p.LastCycle,
			Site:     webui.PublicSite(),
		}), publish.RunnerOptions{
			StaleAfter: cfg.PollInterval,
			Ready:      func() bool { return !p.LastCycle().IsZero() },
			PublicURL:  cfg.Publish.PublicBaseURL,
			OnDone:     recordPublish(p.Metrics()),
		})
		p.SetOnChange(runner.Trigger)
		srv.SetOnChange(runner.Trigger)
		go runner.Run(ctx)
	}

	// Alerts for public subscribers, as web push. They're read from the
	// events the poller records, so the sender needs nothing from it.
	if cfg.Push.Enabled {
		sender, vapid, err := push.New(cfg, st, p.Metrics(), ntfy)
		if err != nil {
			slog.Error("failed to set up push alerts", "err", err)
			os.Exit(1)
		}
		slog.Info("push alerts on", "vapid_public_key", vapid.PublicKey(), "sync_interval", cfg.Push.SyncInterval, "group_window", cfg.Push.GroupWindow)
		go sender.Run(ctx)
	}

	go p.Run(ctx)

	if cfg.BackupDir != "" {
		copier := dbcopy.New(st, cfg.BackupDir, cfg.BackupInterval, cfg.BackupKeep, p.Metrics())
		srv.SetBackups(copier)
		go copier.Run(ctx)
	}
	slog.Info("HTTP server starting", "port", cfg.HTTPPort)
	if err := srv.Serve(ctx); err != nil {
		slog.Error("HTTP server failed", "err", err)
		stop()
		util.CloseCleanly(st)
		os.Exit(1)
	}
	slog.Info("shut down")
}

// runVAPIDKeys prints a new VAPID key pair for push.vapid_private_key.
func runVAPIDKeys(stdout, stderr io.Writer) int {
	priv, pub, err := push.GenerateVAPIDKey()
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "making a key:", err)
		return 1
	}
	_, _ = fmt.Fprintf(stdout, "private_key: %s\npublic_key:  %s\n", priv, pub)
	return 0
}

// redactURL hides any password embedded in a URL so it can be logged.
func redactURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "(unparseable URL)"
	}
	return u.Redacted()
}

// recordPublish enables the publish metrics on m and returns the Runner hook
// that keeps them.
func recordPublish(m *metrics.Metrics) func(publish.Result, error, time.Duration) {
	m.EnablePublish(time.Now())
	return func(res publish.Result, err error, took time.Duration) {
		result := metrics.PublishOK
		if err != nil {
			result = metrics.PublishError
		}
		m.Publish(result, res.Uploaded, res.UploadedBytes, took, time.Now())
	}
}
