package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"time"

	"github.com/jakerobb/restock-radar/internal/api"
	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/poller"
	"github.com/jakerobb/restock-radar/internal/publish"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unifidevices"
	"github.com/jakerobb/restock-radar/internal/util"
)

const snapshotUsage = `usage: restock-radar snapshot --out DIR [flags]

Writes the public snapshot of the read API to a directory, laid out as the
public site serves it, for a local static preview: latest.json, which names
snap/<id>/index.json, which says where each file under snap/ is (manifests/
is the publisher's own record). It is the same snapshot the publisher uploads,
built from anonymous requests and the public-field allowlist.

Run it against a copy of the database (a dbcopy backup, say) with --db. The
config (CONFIG_PATH, or --config) supplies the regions. Running it again into
the same directory publishes only what changed, and prunes old snapshots.

To look at it: python3 -m http.server -d DIR, then open /latest.json.
`

// runSnapshot is the "snapshot" subcommand. It returns the process exit code.
func runSnapshot(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("snapshot", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { _, _ = fmt.Fprint(stderr, snapshotUsage); fs.PrintDefaults() }
	out := fs.String("out", "", "directory to write the snapshot to (required)")
	dbPath := fs.String("db", "", "database file (default: db_path from the config)")
	cfgPath := fs.String("config", "", "config file (default: CONFIG_PATH, else "+config.DefaultPaths[0]+")")
	keep := fs.Int("keep", publish.DefaultKeep, "how many snapshots to keep in the directory")
	noDevices := fs.Bool("no-devices", false, "don't fetch Ubiquiti's device list (unifi-devices.json is left out)")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if *out == "" || fs.NArg() > 0 {
		fs.Usage()
		return 2
	}

	slog.SetDefault(slog.New(slog.NewTextHandler(stderr, nil)))

	var cfg *config.Config
	var err error
	if *cfgPath != "" {
		cfg, err = config.LoadFromPath(*cfgPath)
	} else {
		cfg, err = config.Load()
	}
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "can't load the config (pass --config, or set CONFIG_PATH):", err)
		return 1
	}
	path := cfg.DBPath
	if *dbPath != "" {
		path = *dbPath
	}
	// Opening a database that isn't there would create an empty one, and
	// publish an empty snapshot.
	if _, err := os.Stat(path); err != nil {
		_, _ = fmt.Fprintln(stderr, "can't find the database:", err)
		return 1
	}

	st, err := store.Open(path)
	if err != nil {
		_, _ = fmt.Fprintln(stderr, err)
		return 1
	}
	defer util.CloseCleanly(st)

	dir, err := publish.NewFileStorage(*out)
	if err != nil {
		_, _ = fmt.Fprintln(stderr, err)
		return 1
	}

	srv := api.New(st, idlePoller{}, cfg)
	if *noDevices {
		srv.SetDevices(noDeviceList{})
	}
	res, err := publish.New(publish.Options{
		Handler: srv.Anonymous().Handler(),
		Catalog: st,
		Storage: dir,
		Keep:    *keep,
	}).Publish(context.Background())
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "snapshot failed:", err)
		return 1
	}
	_, _ = fmt.Fprintf(stdout, "snapshot %s in %s: %d files, %d written (%d bytes), %d kept from earlier snapshots, %d product specs made, %d snapshots pruned\n",
		res.Snapshot, dir.Root(), res.Files, res.Uploaded, res.UploadedBytes, res.Reused, res.Rendered, res.Pruned)
	if res.Skipped > 0 {
		_, _ = fmt.Fprintf(stdout, "%d products left out: their region or slug can't be a path\n", res.Skipped)
	}
	return 0
}

// idlePoller stands in for the poller, which doesn't run here: status.json's
// last_poll and meta.json's are null.
type idlePoller struct{}

var errNoPoller = errors.New("the poller isn't running")

func (idlePoller) Metrics() *metrics.Metrics       { return metrics.New(time.Now()) }
func (idlePoller) LastCycle() time.Time            { return time.Time{} }
func (idlePoller) Diagnostics() poller.Diagnostics { return poller.Diagnostics{} }
func (idlePoller) Add(context.Context, string, string) (*poller.AddResult, error) {
	return nil, errNoPoller
}
func (idlePoller) Refresh(context.Context, string, string) (*poller.RefreshResult, error) {
	return nil, errNoPoller
}

type noDeviceList struct{}

func (noDeviceList) Devices(context.Context) ([]unifidevices.Device, error) {
	return nil, errors.New("not fetched (--no-devices)")
}
