package main

import (
	"bytes"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/publish"
)

func TestRecordPublish(t *testing.T) {
	m := metrics.New(time.Now())
	done := recordPublish(m)
	done(publish.Result{Uploaded: 12, UploadedBytes: 3_400}, nil, time.Second)
	done(publish.Result{Uploaded: 2, UploadedBytes: 100}, errors.New("bucket unreachable"), time.Second)
	var buf bytes.Buffer
	m.Render(&buf, metrics.Gauges{})
	for _, want := range []string{
		`restock_radar_publishes_total{result="ok"} 1`,
		`restock_radar_publishes_total{result="error"} 1`,
		"restock_radar_publish_uploaded_objects_total 14\n",
		"restock_radar_publish_uploaded_bytes_total 3500\n",
	} {
		if !strings.Contains(buf.String(), want) {
			t.Errorf("missing %q:\n%s", want, buf.String())
		}
	}
}
