// Package dbcopy copies the database to a directory (a volume on a different
// machine from the live one), on a schedule and on demand, keeping the newest
// few copies.
package dbcopy

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jakerobb/restock-radar/internal/metrics"
)

const (
	prefix = "restock-radar-"
	suffix = ".db"
	// retryAfter is how long to wait after a failed attempt, however long
	// the interval is.
	retryAfter = 15 * time.Minute
	// busyAgain is how long the schedule waits when a backup is already being
	// written, before looking at whether one is still due.
	busyAgain = time.Minute
)

// Source is something that can write a consistent copy of itself to a path.
type Source interface {
	Backup(ctx context.Context, dest string) error
}

// Once writes one backup into dir, then prunes all but the newest keep. It
// returns the new file's path.
func Once(ctx context.Context, src Source, dir string, keep int, now time.Time) (string, error) {
	dest := filepath.Join(dir, prefix+now.UTC().Format("20060102-150405")+suffix)
	if err := src.Backup(ctx, dest); err != nil {
		return "", err
	}
	if err := prune(dir, keep); err != nil {
		// The new backup is safe; failing to tidy old ones shouldn't fail the run.
		slog.Warn("failed to prune old backups", "dir", dir, "err", err)
	}
	return dest, nil
}

// list returns the backup files in dir, oldest first. The names sort by time.
func list(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, e := range entries {
		n := e.Name()
		if !e.IsDir() && strings.HasPrefix(n, prefix) && strings.HasSuffix(n, suffix) {
			names = append(names, n)
		}
	}
	sort.Strings(names)
	return names, nil
}

func prune(dir string, keep int) error {
	names, err := list(dir)
	if err != nil {
		return err
	}
	for len(names) > keep {
		if err := os.Remove(filepath.Join(dir, names[0])); err != nil {
			return err
		}
		names = names[1:]
	}
	return nil
}

// Newest returns the path of the most recent backup in dir.
func Newest(dir string) (string, error) {
	names, err := list(dir)
	if err != nil {
		return "", err
	}
	if len(names) == 0 {
		return "", fmt.Errorf("no backups (%s*%s) in %s", prefix, suffix, dir)
	}
	return filepath.Join(dir, names[len(names)-1]), nil
}

// newest returns the modification time of the most recent backup.
func newest(dir string) (time.Time, bool) {
	names, err := list(dir)
	if err != nil || len(names) == 0 {
		return time.Time{}, false
	}
	info, err := os.Stat(filepath.Join(dir, names[len(names)-1]))
	if err != nil {
		return time.Time{}, false
	}
	return info.ModTime(), true
}

// ErrBusy is returned by Now while another backup is being written.
var ErrBusy = errors.New("a backup is already being written")

// Copy is a finished backup.
type Copy struct {
	Path  string
	Bytes int64
	At    time.Time
}

// Copier takes the backups, both on a schedule (Run) and on demand (Now), one
// at a time.
type Copier struct {
	src      Source
	dir      string
	interval time.Duration
	keep     int
	metrics  *metrics.Metrics
	writing  sync.Mutex
}

// New returns a Copier that copies src into dir, and turns on m's backup metrics.
func New(src Source, dir string, interval time.Duration, keep int, m *metrics.Metrics) *Copier {
	m.EnableBackup(time.Now())
	return &Copier{src: src, dir: dir, interval: interval, keep: keep, metrics: m}
}

// Now takes a backup at once. It counts as any other does: toward how many are
// kept, and as the newest one, which the schedule is anchored on.
func (c *Copier) Now(ctx context.Context) (Copy, error) {
	if !c.writing.TryLock() {
		return Copy{}, ErrBusy
	}
	defer c.writing.Unlock()

	at := time.Now()
	path, err := Once(ctx, c.src, c.dir, c.keep, at)
	if err != nil {
		// Shutting down isn't a failure; running out of time is.
		if !errors.Is(ctx.Err(), context.Canceled) {
			c.metrics.Backup(metrics.BackupError, time.Now())
		}
		return Copy{}, err
	}
	c.metrics.Backup(metrics.BackupOK, time.Now())
	made := Copy{Path: path, At: at.UTC()}
	if info, err := os.Stat(path); err == nil {
		made.Bytes = info.Size()
	}
	slog.Info("database backed up", "file", path, "bytes", made.Bytes)
	return made, nil
}

// untilDue is how long until the newest backup is an interval old.
func (c *Copier) untilDue() time.Duration {
	last, ok := newest(c.dir)
	if !ok {
		return 0
	}
	return max(0, time.Until(last.Add(c.interval)))
}

// Run takes a backup every interval until ctx is cancelled. The schedule is
// anchored on the newest existing backup, so restarting the service doesn't
// trigger a fresh one each time (which would also push the older ones out),
// and one taken with Now puts the next off.
func (c *Copier) Run(ctx context.Context) {
	slog.Info("database backups enabled", "dir", c.dir, "interval", c.interval, "keep", c.keep)
	for {
		wait := c.untilDue()
		if wait == 0 {
			_, err := c.Now(ctx)
			switch {
			case ctx.Err() != nil:
				return
			case err == nil:
				// Wait the full interval even if the file's mtime is in the past.
				wait = c.interval
			case errors.Is(err, ErrBusy):
				wait = min(busyAgain, c.interval)
			default:
				slog.Error("database backup failed", "dir", c.dir, "err", err)
				wait = min(retryAfter, c.interval)
			}
		}
		// Then look again at whether one is due: Now may have taken one meanwhile.
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// Latest reports the path of the newest backup in dir, for tooling and tests.
func Latest(dir string) (string, error) {
	names, err := list(dir)
	if err != nil {
		return "", err
	}
	if len(names) == 0 {
		return "", fmt.Errorf("no backups in %s", dir)
	}
	return filepath.Join(dir, names[len(names)-1]), nil
}
