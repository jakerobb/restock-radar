package api

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"log/slog"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// minGzipBytes is the smallest body worth compressing: below it, gzip's own
// header and the work of compressing cost more than they save.
const minGzipBytes = 1024

// cacheRevalidate is the Cache-Control of a response with an ETag: a browser
// may keep it, but must ask again each time (and gets a 304 when nothing
// changed). private keeps shared caches, such as a proxy, from storing it.
const cacheRevalidate = "private, no-cache"

var gzipWriters = sync.Pool{New: func() any {
	w, _ := gzip.NewWriterLevel(nil, gzip.DefaultCompression)
	return w
}}

// encodeResponses buffers each API and metrics response so it can be
// compressed when the client accepts gzip, and given an ETag where the
// handler opted in with revalidate. The web UI's files are left alone.
func encodeResponses(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/v1/") && r.URL.Path != "/metrics" && r.URL.Path != "/health" {
			next.ServeHTTP(w, r)
			return
		}
		bw := &bufferedWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(bw, r)
		bw.finish(r)
	})
}

// revalidate marks a read endpoint whose response a browser may keep and
// check again with If-None-Match. Only for responses that are the same for
// everyone allowed to read them, or that only the caller's own browser holds.
func revalidate(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if bw, ok := w.(*bufferedWriter); ok {
			bw.etag = true
			w.Header().Set("Cache-Control", cacheRevalidate)
		}
		h(w, r)
	}
}

// bufferedWriter holds a response until the handler is done. Headers go
// straight to the real writer's map; status and body wait for finish.
type bufferedWriter struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
	buf         bytes.Buffer
	etag        bool
}

func (b *bufferedWriter) WriteHeader(status int) {
	if !b.wroteHeader {
		b.status = status
		b.wroteHeader = true
	}
}

func (b *bufferedWriter) Write(p []byte) (int, error) {
	b.wroteHeader = true
	return b.buf.Write(p)
}

// finish writes the held response: a 304 if the client already has it,
// otherwise the body, gzipped when that is worth it and accepted.
func (b *bufferedWriter) finish(r *http.Request) {
	w, h, body := b.ResponseWriter, b.ResponseWriter.Header(), b.buf.Bytes()

	compressible := isCompressible(h.Get("Content-Type"))
	if compressible {
		h.Add("Vary", "Accept-Encoding")
	}

	if b.etag {
		if b.status != http.StatusOK || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
			// An error isn't something to keep.
			h.Set("Cache-Control", "no-store")
		} else {
			sum := sha256.Sum256(body)
			// Weak, because the same tag stands for the gzipped and plain bytes.
			tag := `W/"` + hex.EncodeToString(sum[:16]) + `"`
			h.Set("ETag", tag)
			if etagMatches(r.Header.Get("If-None-Match"), tag) {
				h.Del("Content-Type")
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
	}

	if compressible && len(body) >= minGzipBytes && h.Get("Content-Encoding") == "" && acceptsGzip(r.Header.Get("Accept-Encoding")) {
		if gz, err := gzipBytes(body); err != nil {
			slog.Error("failed to gzip response; sending it plain", "err", err)
		} else {
			h.Set("Content-Encoding", "gzip")
			body = gz
		}
	}

	if b.status != http.StatusNoContent && b.status != http.StatusNotModified {
		h.Set("Content-Length", strconv.Itoa(len(body)))
	}
	w.WriteHeader(b.status)
	if _, err := w.Write(body); err != nil {
		slog.Debug("failed to write response", "err", err)
	}
}

func gzipBytes(body []byte) ([]byte, error) {
	var out bytes.Buffer
	out.Grow(len(body) / 8)
	zw := gzipWriters.Get().(*gzip.Writer)
	defer gzipWriters.Put(zw)
	zw.Reset(&out)
	if _, err := zw.Write(body); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// isCompressible says whether a response of this type shrinks under gzip.
func isCompressible(contentType string) bool {
	mt, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return false
	}
	return mt == "application/json" || strings.HasPrefix(mt, "text/")
}

// acceptsGzip reads an Accept-Encoding header: gzip is accepted if it is
// listed with a quality above 0, or, when it isn't listed, if * is.
func acceptsGzip(header string) bool {
	gzipQ, starQ := -1.0, -1.0
	for part := range strings.SplitSeq(header, ",") {
		coding, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		coding = strings.ToLower(strings.TrimSpace(coding))
		if coding != "gzip" && coding != "*" {
			continue
		}
		q := 1.0
		for p := range strings.SplitSeq(params, ";") {
			k, v, ok := strings.Cut(strings.TrimSpace(p), "=")
			if ok && strings.EqualFold(strings.TrimSpace(k), "q") {
				if f, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil {
					q = f
				}
			}
		}
		if coding == "gzip" {
			gzipQ = q
		} else {
			starQ = q
		}
	}
	if gzipQ >= 0 {
		return gzipQ > 0
	}
	return starQ > 0
}

// etagMatches compares an If-None-Match header with tag, weakly as RFC 9110
// requires for If-None-Match: W/"x" and "x" are the same.
func etagMatches(header, tag string) bool {
	if header == "" {
		return false
	}
	want := strings.TrimPrefix(tag, "W/")
	for part := range strings.SplitSeq(header, ",") {
		part = strings.TrimSpace(part)
		if part == "*" || strings.TrimPrefix(part, "W/") == want {
			return true
		}
	}
	return false
}
