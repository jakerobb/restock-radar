package metrics

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

func TestRender(t *testing.T) {
	start := time.Unix(1_000, 0)
	m := New(start)
	var buf bytes.Buffer
	m.Render(&buf, Gauges{VariantsByStatus: map[string]int{"Available": 3, "SoldOut": 1}, WatchedItems: 4, PendingEvents: 2})
	out := buf.String()

	for _, want := range []string{
		"restock_radar_last_success_timestamp_seconds 1000\n", // starts at process start
		"restock_radar_last_cycle_timestamp_seconds 0\n",
		`restock_radar_fetches_total{result="ok"} 0`, // series exist before any fetch
		`restock_radar_fetches_total{result="blocked"} 0`,
		`restock_radar_events_total{kind="price"} 0`,
		`restock_radar_notifications_total{result="failed"} 0`,
		"restock_radar_items_failing 0\n",
		"restock_radar_watched_items 4\n",
		"restock_radar_pending_events 2\n",
		`restock_radar_variants{status="Available"} 3`,
		`restock_radar_variants{status="SoldOut"} 1`,
		"# TYPE restock_radar_fetches_total counter",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
}

func TestUpdates(t *testing.T) {
	m := New(time.Unix(1_000, 0))
	m.Fetch(FetchBlocked, time.Unix(2_000, 0))
	m.Fetch(FetchOK, time.Unix(3_000, 0))
	m.Fetch(FetchOK, time.Unix(4_000, 0))
	m.Event("status")
	m.Notification(NotifyFailed)
	m.CycleDone(time.Unix(5_000, 0))
	m.SetItemsFailing(2)

	var buf bytes.Buffer
	m.Render(&buf, Gauges{})
	out := buf.String()
	for _, want := range []string{
		`restock_radar_fetches_total{result="ok"} 2`,
		`restock_radar_fetches_total{result="blocked"} 1`,
		"restock_radar_last_success_timestamp_seconds 4000\n", // only successes move it
		"restock_radar_last_cycle_timestamp_seconds 5000\n",
		`restock_radar_events_total{kind="status"} 1`,
		`restock_radar_notifications_total{result="failed"} 1`,
		"restock_radar_items_failing 2\n",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
}

func TestBackupMetricsOnlyWhenEnabled(t *testing.T) {
	m := New(time.Unix(1_000, 0))
	var buf bytes.Buffer
	m.Render(&buf, Gauges{})
	if strings.Contains(buf.String(), "backup") {
		t.Fatalf("backup metrics must be absent when backups are off:\n%s", buf.String())
	}

	m.EnableBackup(time.Unix(2_000, 0))
	m.Backup(BackupError, time.Unix(3_000, 0))
	buf.Reset()
	m.Render(&buf, Gauges{})
	for _, want := range []string{"restock_radar_last_backup_timestamp_seconds 2000\n", `backups_total{result="error"} 1`, `backups_total{result="ok"} 0`} {
		if !strings.Contains(buf.String(), want) {
			t.Errorf("missing %q:\n%s", want, buf.String())
		}
	}

	m.Backup(BackupOK, time.Unix(4_000, 0))
	buf.Reset()
	m.Render(&buf, Gauges{})
	if !strings.Contains(buf.String(), "restock_radar_last_backup_timestamp_seconds 4000\n") {
		t.Errorf("a successful backup should move the timestamp:\n%s", buf.String())
	}
}

func TestPublishMetricsOnlyWhenEnabled(t *testing.T) {
	m := New(time.Unix(1_000, 0))
	var buf bytes.Buffer
	m.Render(&buf, Gauges{})
	if strings.Contains(buf.String(), "publish") {
		t.Fatalf("publish metrics must be absent when publishing is off:\n%s", buf.String())
	}

	m.EnablePublish(time.Unix(2_000, 0))
	m.Publish(PublishError, 40, 4_000, 90*time.Second, time.Unix(3_000, 0))
	m.Publish(PublishOK, 3_500, 25_000_000, 2500*time.Millisecond, time.Unix(4_000, 0))
	m.Publish(PublishError, 0, 0, 500*time.Millisecond, time.Unix(5_000, 0))
	buf.Reset()
	m.Render(&buf, Gauges{})
	for _, want := range []string{
		"restock_radar_last_publish_timestamp_seconds 4000\n",
		`restock_radar_publishes_total{result="error"} 2` + "\n",
		`restock_radar_publishes_total{result="ok"} 1` + "\n",
		"restock_radar_publish_uploaded_objects_total 3540\n",
		"restock_radar_publish_uploaded_bytes_total 25004000\n",
		"# TYPE restock_radar_publish_duration_seconds summary\n",
		"restock_radar_publish_duration_seconds_sum 93.000\n",
		"restock_radar_publish_duration_seconds_count 3\n",
	} {
		if !strings.Contains(buf.String(), want) {
			t.Errorf("missing %q:\n%s", want, buf.String())
		}
	}
}

func TestPushMetricsOnlyWhenEnabled(t *testing.T) {
	m := New(time.Unix(1_000, 0))
	var buf bytes.Buffer
	m.Render(&buf, Gauges{PushTargets: 3})
	if strings.Contains(buf.String(), "push") {
		t.Fatalf("push metrics must be absent when push is off:\n%s", buf.String())
	}

	m.EnablePush(time.Unix(2_000, 0))
	m.PushSync(PushSyncOK, time.Unix(3_000, 0))
	m.PushSync(PushSyncError, time.Unix(4_000, 0))
	m.PushDelivery(PushSent)
	m.PushDelivery(PushSent)
	m.PushDelivery(PushGone)
	m.PushDropped(PushDropLate)
	buf.Reset()
	m.Render(&buf, Gauges{PushTargets: 3, PushSubscriptions: 7, PushHeld: 2, PushOutbox: 1})
	for _, want := range []string{
		"restock_radar_last_push_sync_timestamp_seconds 3000\n",
		`restock_radar_push_syncs_total{result="error"} 1` + "\n",
		`restock_radar_push_syncs_total{result="resync"} 0` + "\n",
		`restock_radar_push_deliveries_total{result="sent"} 2` + "\n",
		`restock_radar_push_deliveries_total{result="gone"} 1` + "\n",
		`restock_radar_push_deliveries_total{result="expired"} 0` + "\n",
		`restock_radar_push_dropped_total{reason="late"} 1` + "\n",
		`restock_radar_push_dropped_total{reason="refused"} 0` + "\n",
		"restock_radar_push_targets 3\n",
		"restock_radar_push_subscriptions 7\n",
		"restock_radar_push_held_events 2\n",
		"restock_radar_push_outbox 1\n",
	} {
		if !strings.Contains(buf.String(), want) {
			t.Errorf("missing %q:\n%s", want, buf.String())
		}
	}
}
