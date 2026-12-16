package publish

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
)

// metaRecorder keeps what each object was last written with.
type metaRecorder struct {
	*recorder
	mu   sync.Mutex
	meta map[string]ObjectMeta
}

func (r *metaRecorder) Put(ctx context.Context, key string, body []byte, m ObjectMeta) error {
	r.mu.Lock()
	r.meta[key] = m
	r.mu.Unlock()
	return r.recorder.Put(ctx, key, body, m)
}

func newMetaRecorder(t *testing.T) *metaRecorder {
	return &metaRecorder{recorder: newRecorder(t), meta: map[string]ObjectMeta{}}
}

// siteBuild is a UI build whose index.html names one script asset.
func siteBuild(script string) fstest.MapFS {
	return fstest.MapFS{
		"index.html":         {Data: []byte(`<script src="/assets/` + script + `"></script>`)},
		"assets/" + script:   {Data: []byte("console.log('" + script + "')")},
		"assets/index-1.css": {Data: []byte("body{}")},
		"favicon.svg":        {Data: []byte("<svg/>")},
		".gitkeep":           {},
	}
}

func (f *fixture) sitePublisher(s Storage, keep int, site fstest.MapFS) *Publisher {
	p := f.publisher(s, keep)
	if site != nil {
		p.opts.Site = site
	}
	return p
}

func TestSitePublishedAtTheRoot(t *testing.T) {
	f := newFixture(t)
	s := newMetaRecorder(t)
	res := f.publish(f.sitePublisher(s, 3, siteBuild("app-1.js")))
	if res.Site != 4 {
		t.Errorf("published %d site files, want 4", res.Site)
	}
	want := map[string]ObjectMeta{
		"index.html":         {ContentType: "text/html; charset=utf-8", CacheControl: "no-cache"},
		"favicon.svg":        {ContentType: "image/svg+xml", CacheControl: "no-cache"},
		"assets/app-1.js":    {ContentType: "text/javascript; charset=utf-8", CacheControl: cacheImmutable},
		"assets/index-1.css": {ContentType: "text/css; charset=utf-8", CacheControl: cacheImmutable},
	}
	for key, m := range want {
		if got := s.meta[key]; got != m {
			t.Errorf("%s written with %+v, want %+v", key, got, m)
		}
	}
	if _, ok := s.meta[".gitkeep"]; ok {
		t.Error(".gitkeep was published")
	}
	ptr, m, files := published(t, s)
	if got := s.meta[ptr.Index]; got != jsonMeta(cacheImmutable) {
		t.Errorf("the index was written with %+v", got)
	}
	if got := s.meta[pointerKey]; got != jsonMeta(cachePointer) {
		t.Errorf("the pointer was written with %+v", got)
	}
	if len(m.Site) != 4 || m.Site["index.html"].Key != "index.html" {
		t.Errorf("manifest's site: %+v", m.Site)
	}
	if _, ok := files["index.html"]; ok {
		t.Error("the readers' index lists the site")
	}
	assertNoOrphans(t, s)
}

func TestSiteAssetsWrittenOnceAndBeforeIndexHTML(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	f.publish(f.sitePublisher(s, 3, siteBuild("app-1.js")))
	s.take()

	// The same build: its assets are there already; the named files are written again.
	f.publish(f.sitePublisher(s, 3, siteBuild("app-1.js")))
	ops := s.take()
	for _, op := range ops {
		if strings.HasPrefix(op, "put assets/") {
			t.Errorf("an unchanged asset was written again: %q", op)
		}
	}
	if !slices.Contains(ops, "put index.html") || !slices.Contains(ops, "put favicon.svg") {
		t.Errorf("index.html and favicon.svg weren't written: %q", ops)
	}

	// A new build: its new script goes up before the index.html that names it, and both before the pointer.
	f.publish(f.sitePublisher(s, 3, siteBuild("app-2.js")))
	ops = s.take()
	asset, html, ptr := slices.Index(ops, "put assets/app-2.js"), slices.Index(ops, "put index.html"), slices.Index(ops, "put latest.json")
	if asset < 0 || html < 0 || ptr < 0 || asset > html || html > ptr {
		t.Errorf("want the asset, then index.html, then the pointer: %q", ops)
	}
	if slices.Contains(ops, "put assets/index-1.css") {
		t.Errorf("the unchanged stylesheet was written again: %q", ops)
	}
}

func TestOldAssetsLeaveWithTheLastSnapshotListingThem(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	ctx := context.Background()
	f.publish(f.sitePublisher(s, 2, siteBuild("app-1.js")))
	f.publish(f.sitePublisher(s, 2, siteBuild("app-2.js")))
	// The first snapshot is still kept: a page loaded from its build still finds its script.
	if _, err := s.Get(ctx, "assets/app-1.js"); err != nil {
		t.Fatalf("the old build's script went while a kept snapshot lists it: %v", err)
	}
	f.publish(f.sitePublisher(s, 2, siteBuild("app-2.js")))
	if _, err := s.Get(ctx, "assets/app-1.js"); !errors.Is(err, ErrNotFound) {
		t.Errorf("the old build's script survived its last snapshot: %v", err)
	}
	for _, key := range []string{"index.html", "favicon.svg", "assets/app-2.js", "assets/index-1.css"} {
		if _, err := s.Get(ctx, key); err != nil {
			t.Errorf("%s was pruned: %v", key, err)
		}
	}
	assertNoOrphans(t, s)
}

func TestNoBuildKeepsThePublishedSite(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	ctx := context.Background()
	f.publish(f.sitePublisher(s, 1, siteBuild("app-1.js")))
	s.take()

	// A binary without the public build (nil), and one whose dist-public/ holds only .gitkeep.
	for _, site := range []fstest.MapFS{nil, {".gitkeep": {}}} {
		res := f.publish(f.sitePublisher(s, 1, site))
		if res.Site != 4 {
			t.Errorf("site %v: the snapshot lists %d site files, want the 4 already published", site, res.Site)
		}
		for _, op := range s.take() {
			if strings.HasPrefix(op, "put assets/") || op == "put index.html" || strings.HasPrefix(op, "delete assets/") || op == "delete index.html" {
				t.Errorf("site %v: %q", site, op)
			}
		}
	}
	if _, err := s.Get(ctx, "assets/app-1.js"); err != nil {
		t.Errorf("the published site's script was pruned: %v", err)
	}
	assertNoOrphans(t, s)
}

func TestSiteMayNotTakeTheSnapshotsNames(t *testing.T) {
	for _, name := range []string{"latest.json", "snap/x/index.json", "manifests/x.json", "api/probe"} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			s := newRecorder(t)
			first := f.publish(f.publisher(s, 3))
			site := siteBuild("app-1.js")
			site[name] = &fstest.MapFile{Data: []byte("{}")}
			f.tick()
			if _, err := f.sitePublisher(s, 3, site).Publish(context.Background()); err == nil {
				t.Fatal("published a site file over the snapshot's own objects")
			}
			if ptr := readJSON[pointer](t, s, pointerKey); ptr.Snapshot != first.Snapshot {
				t.Errorf("the pointer moved to %s", ptr.Snapshot)
			}
		})
	}
}

func TestSiteContentTypes(t *testing.T) {
	for name, want := range map[string]string{
		"index.html":                  "text/html; charset=utf-8",
		"assets/x.JS":                 "text/javascript; charset=utf-8",
		"manifest.webmanifest":        "application/manifest+json",
		"assets/font.woff2":           "font/woff2",
		"robots.txt":                  "text/plain; charset=utf-8",
		"assets/something.unexpected": "application/octet-stream",
	} {
		if got := siteContentType(name); got != want {
			t.Errorf("%s: %q, want %q", name, got, want)
		}
	}
}

// A start tells whether another build made what is published, by its web UI
// and by what its files are made with.
func TestPublishedByAnotherBuild(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	ctx := context.Background()
	f.publish(f.sitePublisher(s, 3, siteBuild("app-1.js")))

	for _, c := range []struct {
		name  string
		site  fstest.MapFS
		other bool
	}{
		{"the same build", siteBuild("app-1.js"), false},
		{"a new UI", siteBuild("app-2.js"), true},
		{"a UI with a file more", func() fstest.MapFS {
			b := siteBuild("app-1.js")
			b["robots.txt"] = &fstest.MapFile{Data: []byte("")}
			return b
		}(), true},
		{"a binary without the UI", fstest.MapFS{".gitkeep": {}}, false},
	} {
		pub, err := f.sitePublisher(s, 3, c.site).Published(ctx)
		if err != nil || !pub.At.Equal(f.clock) || pub.OtherBuild != c.other {
			t.Errorf("%s: %+v %v, want OtherBuild %v", c.name, pub, err, c.other)
		}
	}

	// Files made with another schema or allowlist.
	ptr := readJSON[pointer](t, s, pointerKey)
	m := readJSON[manifest](t, s, manifestKey(ptr.Snapshot))
	m.Fingerprint = "another"
	body, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Put(ctx, manifestKey(ptr.Snapshot), body, ObjectMeta{}); err != nil {
		t.Fatal(err)
	}
	if pub, err := f.sitePublisher(s, 3, siteBuild("app-1.js")).Published(ctx); err != nil || !pub.OtherBuild {
		t.Errorf("another fingerprint: %+v %v, want OtherBuild", pub, err)
	}
}
