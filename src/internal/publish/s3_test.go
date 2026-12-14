package publish

import (
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeS3 is just enough of an S3-compatible service, addressed path-style, to
// test S3Storage: PUT, GET and DELETE of an object, and ListObjectsV2 in pages.
// It serves TLS, as R2 does: over plain HTTP the client would sign uploads in
// the aws-chunked streaming form, which it doesn't use over HTTPS.
type fakeS3 struct {
	t        *testing.T
	bucket   string
	pageSize int

	mu      sync.Mutex
	objects map[string]fakeObject
	lists   int
}

type fakeObject struct {
	body                      []byte
	contentType, cacheControl string
}

func newFakeS3(t *testing.T, bucket string) (*fakeS3, *httptest.Server) {
	f := &fakeS3{t: t, bucket: bucket, pageSize: 1000, objects: map[string]fakeObject{}}
	srv := httptest.NewTLSServer(f)
	t.Cleanup(srv.Close)
	return f, srv
}

func (f *fakeS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if auth := r.Header.Get("Authorization"); !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=test-key/") || !strings.Contains(auth, "/auto/s3/aws4_request") {
		f.fail(w, http.StatusForbidden, "AccessDenied", "unsigned request: "+auth)
		return
	}
	bucket, key, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	if bucket != f.bucket {
		f.fail(w, http.StatusNotFound, "NoSuchBucket", "no bucket "+bucket)
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case r.Method == http.MethodPut && key != "":
		if sha := r.Header.Get("X-Amz-Content-Sha256"); sha != "UNSIGNED-PAYLOAD" && len(sha) != 64 {
			f.fail(w, http.StatusNotImplemented, "NotImplemented", "payload signed as "+sha)
			return
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			f.fail(w, http.StatusBadRequest, "IncompleteBody", err.Error())
			return
		}
		f.objects[key] = fakeObject{body: body, contentType: r.Header.Get("Content-Type"), cacheControl: r.Header.Get("Cache-Control")}
		w.Header().Set("ETag", `"`+strconv.Itoa(len(body))+`"`)
	case r.Method == http.MethodGet && key != "":
		o, ok := f.objects[key]
		if !ok {
			f.fail(w, http.StatusNotFound, "NoSuchKey", "The specified key does not exist.")
			return
		}
		w.Header().Set("Content-Type", o.contentType)
		w.Header().Set("Content-Length", strconv.Itoa(len(o.body)))
		w.Header().Set("ETag", `"`+strconv.Itoa(len(o.body))+`"`)
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		_, _ = w.Write(o.body)
	case r.Method == http.MethodDelete && key != "":
		delete(f.objects, key)
		w.WriteHeader(http.StatusNoContent)
	case r.Method == http.MethodGet && r.URL.Query().Get("list-type") == "2":
		f.lists++
		f.list(w, r)
	default:
		f.fail(w, http.StatusNotImplemented, "NotImplemented", r.Method+" "+r.URL.String())
	}
}

func (f *fakeS3) list(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var keys []string
	for k := range f.objects {
		if strings.HasPrefix(k, q.Get("prefix")) && k > q.Get("continuation-token") {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	type content struct {
		Key          string
		LastModified string
		ETag         string
		Size         int
	}
	res := struct {
		XMLName               xml.Name `xml:"ListBucketResult"`
		Name                  string
		Prefix                string
		KeyCount              int
		MaxKeys               int
		IsTruncated           bool
		NextContinuationToken string `xml:",omitempty"`
		Contents              []content
	}{Name: f.bucket, Prefix: q.Get("prefix"), MaxKeys: f.pageSize}
	if len(keys) > f.pageSize {
		keys = keys[:f.pageSize]
		res.IsTruncated, res.NextContinuationToken = true, keys[len(keys)-1]
	}
	for _, k := range keys {
		res.Contents = append(res.Contents, content{Key: k, LastModified: "2026-12-14T12:00:00.000Z", ETag: `"x"`, Size: len(f.objects[k].body)})
	}
	res.KeyCount = len(res.Contents)
	w.Header().Set("Content-Type", "application/xml")
	_, _ = io.WriteString(w, xml.Header)
	_ = xml.NewEncoder(w).Encode(res)
}

func (f *fakeS3) fail(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(status)
	_, _ = fmt.Fprintf(w, `%s<Error><Code>%s</Code><Message>%s</Message><RequestId>1</RequestId><HostId>1</HostId></Error>`, xml.Header, code, msg)
}

func (f *fakeS3) keys() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	keys := make([]string, 0, len(f.objects))
	for k := range f.objects {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func newTestS3(t *testing.T, prefix string) (*fakeS3, *S3Storage) {
	t.Helper()
	f, srv := newFakeS3(t, "site")
	s, err := NewS3Storage(S3Options{Endpoint: srv.URL, Region: "auto", Bucket: "site", Prefix: prefix, AccessKeyID: "test-key", SecretAccessKey: "test-secret", Transport: srv.Client().Transport})
	if err != nil {
		t.Fatal(err)
	}
	return f, s
}

func TestS3Storage(t *testing.T) {
	f, s := newTestS3(t, "public/")
	f.pageSize = 2 // so List has to follow continuation tokens
	ctx := context.Background()

	for _, k := range []string{"latest.json", "manifests/1.json", "manifests/2.json", "manifests/3.json", "snap/1/v1/a.json"} {
		if err := s.Put(ctx, k, []byte("body of "+k), ObjectMeta{ContentType: contentJSON, CacheControl: cacheImmutable}); err != nil {
			t.Fatalf("put %s: %v", k, err)
		}
	}
	if o := f.objects["public/latest.json"]; o.contentType != contentJSON || o.cacheControl != cacheImmutable {
		t.Errorf("stored with Content-Type %q, Cache-Control %q", o.contentType, o.cacheControl)
	}
	if b, err := s.Get(ctx, "snap/1/v1/a.json"); err != nil || string(b) != "body of snap/1/v1/a.json" {
		t.Errorf("get: %q %v", b, err)
	}
	if _, err := s.Get(ctx, "missing.json"); !errors.Is(err, ErrNotFound) {
		t.Errorf("get of a missing key: %v", err)
	}

	keys, err := s.List(ctx, "manifests/")
	if want := []string{"manifests/1.json", "manifests/2.json", "manifests/3.json"}; err != nil || !slices.Equal(keys, want) {
		t.Errorf("list: %q %v, want %q", keys, err, want)
	}
	if f.lists < 2 {
		t.Errorf("list made %d requests; the fake's pages hold 2 keys", f.lists)
	}

	if err := s.Delete(ctx, "manifests/2.json"); err != nil {
		t.Fatal(err)
	}
	if err := s.Delete(ctx, "manifests/2.json"); err != nil {
		t.Errorf("deleting a missing key: %v", err)
	}
	if _, err := s.Get(ctx, "manifests/2.json"); !errors.Is(err, ErrNotFound) {
		t.Errorf("deleted key still there: %v", err)
	}
	if err := s.Put(ctx, "../escape", nil, ObjectMeta{}); err == nil {
		t.Error("put of an invalid key succeeded")
	}
}

func TestNewS3StorageRefusesABadEndpoint(t *testing.T) {
	for _, e := range []string{"", "r2.example", "ftp://r2.example", "https://r2.example/bucket"} {
		if _, err := NewS3Storage(S3Options{Endpoint: e, Bucket: "b"}); err == nil {
			t.Errorf("endpoint %q accepted", e)
		}
	}
}

func TestPublishToS3(t *testing.T) {
	fx := newFixture(t)
	f, s := newTestS3(t, "")
	p := fx.publisher(s, 2)
	for range 3 {
		fx.publish(p)
	}
	assertNoOrphans(t, s)
	ptr, _, files := published(t, s)
	if len(files) == 0 || f.objects[pointerKey].cacheControl != cachePointer {
		t.Errorf("pointer %+v, %d files, pointer Cache-Control %q", ptr, len(files), f.objects[pointerKey].cacheControl)
	}
	for _, k := range f.keys() {
		if k != pointerKey && f.objects[k].cacheControl != cacheImmutable {
			t.Errorf("%s has Cache-Control %q", k, f.objects[k].cacheControl)
		}
	}
}
