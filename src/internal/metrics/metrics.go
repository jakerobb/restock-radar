// Package metrics keeps the poller's counters and renders them, with a few
// gauges read from the database at scrape time, in the Prometheus text format.
// It is hand-rolled (like nut-relay's) because the surface is tiny.
package metrics

import (
	"fmt"
	"io"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// Fetch results, as the `result` label of restock_radar_fetches_total.
const (
	FetchOK        = "ok"
	FetchUnchanged = "unchanged" // a conditional read found the page as it was (304)
	FetchBlocked   = "blocked"   // 403, 429 or 503: the store is pushing back
	FetchNotFound  = "not_found" // the slug no longer exists
	FetchSchema    = "schema"    // the store's JSON changed shape
	FetchError     = "error"     // network errors and everything else
)

// Notification results, as the `result` label of restock_radar_notifications_total.
const (
	NotifySent    = "sent"
	NotifyFailed  = "failed"  // an attempt failed and will be retried
	NotifyDropped = "dropped" // permanently rejected; given up on
)

// Backup results, as the `result` label of restock_radar_backups_total.
const (
	BackupOK    = "ok"
	BackupError = "error"
)

// Publish results, as the `result` label of restock_radar_publishes_total.
const (
	PublishOK    = "ok"
	PublishError = "error"
)

// Push delivery results, as the `result` label of restock_radar_push_deliveries_total.
const (
	PushSent     = "sent"
	PushRetried  = "retried"  // an attempt failed and will be retried
	PushGone     = "gone"     // the device's subscription no longer exists; it is removed
	PushRejected = "rejected" // the push service refused it; given up on
	PushExpired  = "expired"  // not delivered before it stopped being worth sending
)

// Why an alert a subscriber wanted was dropped, as the `reason` label of
// restock_radar_push_dropped_total. A device that is gone isn't a drop.
const (
	PushDropLate    = "late"    // too old to send when matched; counted once per subscriber
	PushDropExpired = "expired" // expired before it was sent
	PushDropGaveUp  = "gave_up" // still failing when the next attempt would be past its expiry
	PushDropRefused = "refused" // the push service refused it
)

// Push sync results, as the `result` label of restock_radar_push_syncs_total.
const (
	PushSyncOK     = "ok"
	PushSyncError  = "error"
	PushSyncResync = "resync" // the copy was read again from the start
)

type counterVec struct {
	mu     sync.Mutex
	values map[string]uint64
}

func newCounterVec(labels ...string) *counterVec {
	c := &counterVec{values: make(map[string]uint64, len(labels))}
	for _, l := range labels {
		c.values[l] = 0 // series exist from the start, so rate() has a baseline
	}
	return c
}

func (c *counterVec) inc(label string) {
	c.mu.Lock()
	c.values[label]++
	c.mu.Unlock()
}

func (c *counterVec) snapshot() map[string]uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make(map[string]uint64, len(c.values))
	for k, v := range c.values {
		out[k] = v
	}
	return out
}

// Metrics is the set of counters the poller updates. The zero value is not
// usable; call New.
type Metrics struct {
	fetches       *counterVec
	events        *counterVec
	notifications *counterVec
	backups       *counterVec
	backupEnabled atomic.Bool
	lastBackup    atomic.Int64 // unix seconds
	publish       publishStats
	push          pushStats
	lastSuccess   atomic.Int64 // unix seconds
	lastCycle     atomic.Int64 // unix seconds
	itemsFailing  atomic.Int64
}

// New returns Metrics whose "last success" starts at now, so an instance that
// never manages a fetch looks stale from the moment it starts.
func New(now time.Time) *Metrics {
	m := &Metrics{
		fetches:       newCounterVec(FetchOK, FetchUnchanged, FetchBlocked, FetchNotFound, FetchSchema, FetchError),
		events:        newCounterVec("status", "price"),
		notifications: newCounterVec(NotifySent, NotifyFailed, NotifyDropped),
		backups:       newCounterVec(BackupOK, BackupError),
	}
	m.publish.results = newCounterVec(PublishOK, PublishError)
	m.push.deliveries = newCounterVec(PushSent, PushRetried, PushGone, PushRejected, PushExpired)
	m.push.syncs = newCounterVec(PushSyncOK, PushSyncError, PushSyncResync)
	m.push.dropped = newCounterVec(PushDropLate, PushDropExpired, PushDropGaveUp, PushDropRefused)
	m.lastSuccess.Store(now.Unix())
	return m
}

// Fetch records one product fetch. A successful fetch also marks the poller as
// having recently made progress.
func (m *Metrics) Fetch(result string, now time.Time) {
	m.fetches.inc(result)
	if result == FetchOK || result == FetchUnchanged {
		m.lastSuccess.Store(now.Unix())
	}
}

// EnableBackup turns on the backup metrics. The last-backup time starts at now,
// so a backup job that never succeeds looks stale from the moment it starts.
func (m *Metrics) EnableBackup(now time.Time) {
	m.lastBackup.Store(now.Unix())
	m.backupEnabled.Store(true)
}

// Backup records one backup attempt.
func (m *Metrics) Backup(result string, now time.Time) {
	m.backups.inc(result)
	if result == BackupOK {
		m.lastBackup.Store(now.Unix())
	}
}

// pushStats are the push sender's metrics, rendered once enabled.
type pushStats struct {
	enabled    atomic.Bool
	lastSync   atomic.Int64 // unix seconds of the last successful sync
	deliveries *counterVec
	syncs      *counterVec
	dropped    *counterVec
}

// EnablePush turns on the push metrics. The last-sync time starts at now, so
// a sender that never reaches the subscriber service looks stale from the
// moment it starts.
func (m *Metrics) EnablePush(now time.Time) {
	m.push.lastSync.Store(now.Unix())
	m.push.enabled.Store(true)
}

// PushDelivery records one attempt to deliver an alert to a device.
func (m *Metrics) PushDelivery(result string) { m.push.deliveries.inc(result) }

// PushDropped records an alert a subscriber wanted and won't get.
func (m *Metrics) PushDropped(reason string) { m.push.dropped.inc(reason) }

// PushSync records one sync with the subscriber service.
func (m *Metrics) PushSync(result string, now time.Time) {
	m.push.syncs.inc(result)
	if result != PushSyncError {
		m.push.lastSync.Store(now.Unix())
	}
}

// publishStats are the public snapshot's metrics, rendered once enabled.
type publishStats struct {
	enabled atomic.Bool
	last    atomic.Int64 // unix seconds of the last successful publish
	results *counterVec

	mu       sync.Mutex
	objects  uint64
	bytes    uint64
	duration time.Duration // summed over every publish
	count    uint64
}

// EnablePublish turns on the publish metrics. The last-publish time starts at
// now, so a publisher that never succeeds looks stale from the moment it starts.
func (m *Metrics) EnablePublish(now time.Time) {
	m.publish.last.Store(now.Unix())
	m.publish.enabled.Store(true)
}

// Publish records one publish of the public snapshot: its result, the objects
// and bytes it wrote (a failed one may have written some), and how long it took.
func (m *Metrics) Publish(result string, objects int, bytes int64, took time.Duration, now time.Time) {
	p := &m.publish
	p.results.inc(result)
	if result == PublishOK {
		p.last.Store(now.Unix())
	}
	p.mu.Lock()
	p.objects += uint64(max(objects, 0))
	p.bytes += uint64(max(bytes, 0))
	p.duration += took
	p.count++
	p.mu.Unlock()
}

func (m *Metrics) Event(kind string)          { m.events.inc(kind) }
func (m *Metrics) Notification(result string) { m.notifications.inc(result) }
func (m *Metrics) CycleDone(now time.Time)    { m.lastCycle.Store(now.Unix()) }
func (m *Metrics) SetItemsFailing(n int)      { m.itemsFailing.Store(int64(n)) }

// Gauges are values read from the database at scrape time.
type Gauges struct {
	WatchedItems  int
	PendingEvents int
	// VariantsByStatus counts variants per store status (Available, SoldOut, ...).
	VariantsByStatus map[string]int
	// The push sender's copy and queues; rendered only with push enabled.
	PushTargets       int
	PushSubscriptions int
	PushHeld          int
	PushOutbox        int
}

func writeFamily(w io.Writer, name, kind, help string) {
	_, _ = fmt.Fprintf(w, "# HELP %s %s\n# TYPE %s %s\n", name, help, name, kind)
}

func writeLabeled[V uint64 | int](w io.Writer, name, label string, values map[string]V) {
	keys := make([]string, 0, len(values))
	for k := range values {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		_, _ = fmt.Fprintf(w, "%s{%s=%q} %d\n", name, label, k, values[k])
	}
}

// Render writes every metric in the Prometheus text exposition format.
func (m *Metrics) Render(w io.Writer, g Gauges) {
	writeFamily(w, "restock_radar_last_success_timestamp_seconds", "gauge",
		"Unix time of the last successful product fetch (process start time until the first one).")
	_, _ = fmt.Fprintf(w, "restock_radar_last_success_timestamp_seconds %d\n", m.lastSuccess.Load())

	writeFamily(w, "restock_radar_last_cycle_timestamp_seconds", "gauge",
		"Unix time the last poll cycle finished (0 before the first).")
	_, _ = fmt.Fprintf(w, "restock_radar_last_cycle_timestamp_seconds %d\n", m.lastCycle.Load())

	writeFamily(w, "restock_radar_fetches_total", "counter", "Product fetches, by result.")
	writeLabeled(w, "restock_radar_fetches_total", "result", m.fetches.snapshot())

	writeFamily(w, "restock_radar_events_total", "counter", "Changes detected, by kind.")
	writeLabeled(w, "restock_radar_events_total", "kind", m.events.snapshot())

	writeFamily(w, "restock_radar_notifications_total", "counter", "Notification delivery attempts, by result.")
	writeLabeled(w, "restock_radar_notifications_total", "result", m.notifications.snapshot())

	if m.backupEnabled.Load() {
		writeFamily(w, "restock_radar_last_backup_timestamp_seconds", "gauge",
			"Unix time of the last successful database backup (process start time until the first one).")
		_, _ = fmt.Fprintf(w, "restock_radar_last_backup_timestamp_seconds %d\n", m.lastBackup.Load())
		writeFamily(w, "restock_radar_backups_total", "counter", "Database backup attempts, by result.")
		writeLabeled(w, "restock_radar_backups_total", "result", m.backups.snapshot())
	}

	if p := &m.publish; p.enabled.Load() {
		writeFamily(w, "restock_radar_last_publish_timestamp_seconds", "gauge",
			"Unix time of the last successful publish of the public snapshot (process start time until the first one).")
		_, _ = fmt.Fprintf(w, "restock_radar_last_publish_timestamp_seconds %d\n", p.last.Load())
		writeFamily(w, "restock_radar_publishes_total", "counter", "Publishes of the public snapshot, by result.")
		writeLabeled(w, "restock_radar_publishes_total", "result", p.results.snapshot())
		p.mu.Lock()
		objects, bytes, duration, count := p.objects, p.bytes, p.duration, p.count
		p.mu.Unlock()
		writeFamily(w, "restock_radar_publish_uploaded_objects_total", "counter", "Objects written to the bucket by publishes, failed ones included.")
		_, _ = fmt.Fprintf(w, "restock_radar_publish_uploaded_objects_total %d\n", objects)
		writeFamily(w, "restock_radar_publish_uploaded_bytes_total", "counter", "Bytes written to the bucket by publishes, failed ones included.")
		_, _ = fmt.Fprintf(w, "restock_radar_publish_uploaded_bytes_total %d\n", bytes)
		writeFamily(w, "restock_radar_publish_duration_seconds", "summary", "Time each publish took, failed ones included.")
		_, _ = fmt.Fprintf(w, "restock_radar_publish_duration_seconds_sum %.3f\nrestock_radar_publish_duration_seconds_count %d\n", duration.Seconds(), count)
	}

	if p := &m.push; p.enabled.Load() {
		writeFamily(w, "restock_radar_last_push_sync_timestamp_seconds", "gauge",
			"Unix time of the last successful sync with the subscriber service (process start time until the first one).")
		_, _ = fmt.Fprintf(w, "restock_radar_last_push_sync_timestamp_seconds %d\n", p.lastSync.Load())
		writeFamily(w, "restock_radar_push_syncs_total", "counter", "Syncs with the subscriber service, by result.")
		writeLabeled(w, "restock_radar_push_syncs_total", "result", p.syncs.snapshot())
		writeFamily(w, "restock_radar_push_deliveries_total", "counter", "Attempts to deliver an alert to a device, by result.")
		writeLabeled(w, "restock_radar_push_deliveries_total", "result", p.deliveries.snapshot())
		writeFamily(w, "restock_radar_push_dropped_total", "counter", "Alerts subscribers wanted and didn't get, by reason.")
		writeLabeled(w, "restock_radar_push_dropped_total", "reason", p.dropped.snapshot())
		writeFamily(w, "restock_radar_push_targets", "gauge", "Subscribers' devices, as copied from the subscriber service.")
		_, _ = fmt.Fprintf(w, "restock_radar_push_targets %d\n", g.PushTargets)
		writeFamily(w, "restock_radar_push_subscriptions", "gauge", "Subscribers' subscriptions, as copied from the subscriber service.")
		_, _ = fmt.Fprintf(w, "restock_radar_push_subscriptions %d\n", g.PushSubscriptions)
		writeFamily(w, "restock_radar_push_held_events", "gauge", "Price events held to be grouped into one alert per subscriber.")
		_, _ = fmt.Fprintf(w, "restock_radar_push_held_events %d\n", g.PushHeld)
		writeFamily(w, "restock_radar_push_outbox", "gauge", "Alerts waiting to be delivered to a device.")
		_, _ = fmt.Fprintf(w, "restock_radar_push_outbox %d\n", g.PushOutbox)
	}

	writeFamily(w, "restock_radar_items_failing", "gauge", "Watched items whose last fetch failed.")
	_, _ = fmt.Fprintf(w, "restock_radar_items_failing %d\n", m.itemsFailing.Load())

	writeFamily(w, "restock_radar_watched_items", "gauge", "Products on the watch list.")
	_, _ = fmt.Fprintf(w, "restock_radar_watched_items %d\n", g.WatchedItems)

	writeFamily(w, "restock_radar_pending_events", "gauge", "Detected changes not yet matched to alert subscriptions.")
	_, _ = fmt.Fprintf(w, "restock_radar_pending_events %d\n", g.PendingEvents)

	writeFamily(w, "restock_radar_variants", "gauge", "Tracked variants, by store status.")
	writeLabeled(w, "restock_radar_variants", "status", g.VariantsByStatus)
}
