// Package publish writes the read-only API as static JSON snapshots, for a
// public copy of the site served from object storage, so that the public never
// reaches the home network (see docs/static-publish-plan.md).
//
// Each document is the live handler's own response to an anonymous request,
// made through httptest, then passed through the public-field allowlist
// (allowlist.go). Files go under snap/<id>/, and latest.json, written last,
// names the newest complete snapshot. A file whose content hasn't changed isn't
// uploaded again: the new snapshot points at the key an older one uploaded.
//
// Layout of the published site:
//
//	latest.json                      the pointer: snapshot id, generated_at, index key
//	snap/<id>/index.json             for readers: which snapshot holds each file
//	snap/<id>/v1/products.json, ...  the files first uploaded by snapshot <id>
//	manifests/<id>.json              the publisher's own record: path -> {key, sha256, source}
//	index.html, assets/..., ...      the web UI's public build (Options.Site)
//
// A reader fetches latest.json, then the index it names, then each file from
// snap/<holder>/<path>. Everything under snap/ is immutable. The index is
// kept apart from the manifest because the manifest's hashes, two per product,
// would make it about as large as products.json.
package publish

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

// SchemaVersion is the version of the published layout and documents. Bump it
// when a published document changes in a way its shape in allowlist.go doesn't
// show (what a field means, how a handler formats a value), so every
// per-product file is made again rather than kept from an older snapshot.
const SchemaVersion = 1

// DefaultKeep is how many snapshots are kept when Options.Keep is zero.
const DefaultKeep = 10

const (
	pointerKey     = "latest.json"
	manifestPrefix = "manifests/"
	snapPrefix     = "snap/"

	cacheImmutable = "public, max-age=31536000, immutable"
	cachePointer   = "public, max-age=30"
	// cacheRevalidate is for the site's files that keep their name from one
	// build to the next (index.html), so a release reaches people at once.
	cacheRevalidate = "no-cache"
	contentJSON     = "application/json"

	// siteAssets is where the UI's build puts the files it names by their
	// content, which never change once written.
	siteAssets = "assets/"

	idLayout = "20060102T150405.000Z"
)

// HistoryDays are the history windows published, one file each: the UI's
// HISTORY_RANGES.
var HistoryDays = []int{7, 30, 90, 365}

// Catalog lists the products a snapshot has a specs file for.
type Catalog interface {
	SpecsSignatures(ctx context.Context) ([]store.SpecsSignature, error)
}

// Options configure a Publisher.
type Options struct {
	// Handler serves the read API as somebody who isn't signed in sees it:
	// api.Server.Anonymous().Handler(). Publish checks that with /v1/me and
	// refuses to go on if the handler grants any permission.
	Handler http.Handler
	Catalog Catalog
	Storage Storage
	// Keep is how many snapshots to keep; DefaultKeep when zero.
	Keep int
	// LastPoll says when the poller last finished a pass, for meta.json; nil,
	// or a zero time, when unknown.
	LastPoll func() time.Time
	// Site is the web UI's public build, published at the bucket's root with
	// every snapshot. Its assets/ are immutable and uploaded once; its other
	// files are revalidated on every visit and written on every publish. When
	// Site is nil or has no index.html (a binary built without it), the site
	// already published stays as it is.
	Site fs.FS
	// Now is the clock; time.Now when nil.
	Now func() time.Time
}

// Publisher builds snapshots and publishes them to its Storage. Publish calls
// are serialized.
type Publisher struct {
	opts Options
	mu   sync.Mutex
	// manifests caches manifests read or written, by snapshot id. A manifest
	// never changes once written.
	manifests map[string]*manifest
}

// New returns a Publisher.
func New(opts Options) *Publisher {
	if opts.Keep <= 0 {
		opts.Keep = DefaultKeep
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	return &Publisher{opts: opts, manifests: map[string]*manifest{}}
}

// Result says what a publish did.
type Result struct {
	Snapshot string
	// Files is how many files the snapshot has, and Site how many the web UI
	// has; Uploaded of them were written, UploadedBytes in all, and Reused
	// point at keys an older snapshot wrote.
	Files         int
	Site          int
	Uploaded      int
	UploadedBytes int64
	Reused        int
	// Rendered is how many per-product specs files were made; the rest were
	// known unchanged from their signature and not made at all.
	Rendered int
	// Skipped are products left out because their region or slug can't be a
	// path segment.
	Skipped int
	// Pruned is how many old snapshots were removed, and Deleted how many
	// objects that took.
	Pruned  int
	Deleted int
}

type manifest struct {
	Schema      int       `json:"schema"`
	Snapshot    string    `json:"snapshot"`
	GeneratedAt time.Time `json:"generated_at"`
	// Fingerprint identifies the schema and allowlist the files were made
	// with. A per-product file is kept by its source signature only when it
	// matches.
	Fingerprint string           `json:"fingerprint"`
	Files       map[string]entry `json:"files"`
	// Site lists the web UI's files, by path, which is also their key.
	Site map[string]entry `json:"site,omitempty"`
}

type entry struct {
	Key    string `json:"key"`
	SHA256 string `json:"sha256"`
	// Source is the signature of what a per-product file was made from.
	Source string `json:"source,omitempty"`
}

type pointer struct {
	Schema      int       `json:"schema"`
	Snapshot    string    `json:"snapshot"`
	GeneratedAt time.Time `json:"generated_at"`
	Index       string    `json:"index"`
}

// index tells a reader where each file of a snapshot is: under the snapshot
// that holds it, as snap/<holder>/<path>.
type index struct {
	Schema   int    `json:"schema"`
	Snapshot string `json:"snapshot"`
	// Files lists each holding snapshot's paths, sorted.
	Files map[string][]string `json:"files"`
}

type meta struct {
	Schema      int        `json:"schema"`
	Snapshot    string     `json:"snapshot"`
	GeneratedAt time.Time  `json:"generated_at"`
	LastPoll    *time.Time `json:"last_poll"`
}

// fingerprint identifies what the files are made with.
var fingerprint = func() string {
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "schema %d\n%s\n", SchemaVersion, describeShape(specsDoc))
	return hex.EncodeToString(h.Sum(nil))
}()

func manifestKey(id string) string { return manifestPrefix + id + ".json" }

const indexPath = "index.json"

func fileKey(id, path string) string { return snapPrefix + id + "/" + path }

// Publish builds a snapshot and publishes it: the manifest, then every file
// not already stored, then the site's index.html and other files that keep
// their name, then the pointer, and last it prunes old snapshots. The
// manifest goes first so that if the publish fails part way, the next prune
// finds the snapshot and removes what it uploaded. Until the pointer is
// written, readers keep reading the previous snapshot. A new index.html is
// written only once the assets it names are.
func (p *Publisher) Publish(ctx context.Context) (Result, error) {
	p.mu.Lock()
	defer p.mu.Unlock()

	if err := p.checkAnonymous(ctx); err != nil {
		return Result{}, err
	}
	prev, err := p.current(ctx)
	if err != nil {
		return Result{}, err
	}
	now := p.opts.Now().UTC()
	id := snapshotID(now, prev)

	b := &build{p: p, id: id, prev: prev, m: &manifest{
		Schema: SchemaVersion, Snapshot: id, GeneratedAt: now, Fingerprint: fingerprint, Files: map[string]entry{},
	}}
	if err := b.run(ctx); err != nil {
		return Result{}, fmt.Errorf("building snapshot %s: %w", id, err)
	}
	res := b.res
	res.Snapshot, res.Files, res.Site = id, len(b.m.Files), len(b.m.Site)

	body, err := marshalDoc(b.m, manifestDoc)
	if err != nil {
		return res, err
	}
	if err := p.put(ctx, manifestKey(id), body, jsonMeta(cacheImmutable)); err != nil {
		return res, fmt.Errorf("writing manifest: %w", err)
	}
	p.manifests[id] = b.m
	if err := p.upload(ctx, b.uploads, &res); err != nil {
		return res, err
	}
	if err := p.upload(ctx, b.siteNamed, &res); err != nil {
		return res, err
	}

	ptr, err := marshalDoc(pointer{Schema: SchemaVersion, Snapshot: id, GeneratedAt: now, Index: fileKey(id, indexPath)}, pointerDoc)
	if err != nil {
		return res, err
	}
	if err := p.put(ctx, pointerKey, ptr, jsonMeta(cachePointer)); err != nil {
		return res, fmt.Errorf("writing %s: %w", pointerKey, err)
	}

	// The snapshot is published. A failed prune leaves old objects behind, and
	// the next publish tries again.
	if err := p.prune(ctx, id, &res); err != nil {
		slog.Warn("publish: pruning old snapshots failed", "snapshot", id, "err", err)
	}
	return res, nil
}

// uploadWorkers is how many objects are uploaded at once. The first publish
// to a bucket writes a few thousand.
const uploadWorkers = 8

// upload writes the objects, several at a time, stopping at the first failure.
func (p *Publisher) upload(ctx context.Context, uploads []upload, res *Result) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	jobs := make(chan upload)
	var (
		wg       sync.WaitGroup
		mu       sync.Mutex
		firstErr error
	)
	for range min(uploadWorkers, len(uploads)) {
		wg.Go(func() {
			for u := range jobs {
				err := p.put(ctx, u.key, u.body, u.meta)
				mu.Lock()
				if err != nil && firstErr == nil {
					firstErr = fmt.Errorf("uploading %s: %w", u.key, err)
					cancel()
				}
				if err == nil {
					res.Uploaded++
					res.UploadedBytes += int64(len(u.body))
				}
				mu.Unlock()
			}
		})
	}
feed:
	for _, u := range uploads {
		select {
		case jobs <- u:
		case <-ctx.Done():
			break feed
		}
	}
	close(jobs)
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}
	return ctx.Err()
}

func (p *Publisher) put(ctx context.Context, key string, body []byte, meta ObjectMeta) error {
	return p.opts.Storage.Put(ctx, key, body, meta)
}

func jsonMeta(cache string) ObjectMeta {
	return ObjectMeta{ContentType: contentJSON, CacheControl: cache}
}

// snapshotID names a snapshot by when it was made, in a form that sorts by
// time, always after the previous one.
func snapshotID(now time.Time, prev *manifest) string {
	id := now.Format(idLayout)
	if prev != nil && id <= prev.Snapshot {
		if t, err := time.Parse(idLayout, prev.Snapshot); err == nil {
			id = t.Add(time.Millisecond).Format(idLayout)
		}
	}
	return id
}

// checkAnonymous refuses a handler that would show an owner's view.
func (p *Publisher) checkAnonymous(ctx context.Context) error {
	code, body := p.get(ctx, "/v1/me")
	var me struct {
		Authenticated bool     `json:"authenticated"`
		Open          bool     `json:"open"`
		Permissions   []string `json:"permissions"`
	}
	if code != http.StatusOK || json.Unmarshal(body, &me) != nil {
		return fmt.Errorf("publish: can't tell who the handler serves (/v1/me answered %d)", code)
	}
	if me.Authenticated || me.Open || len(me.Permissions) > 0 {
		return errors.New("publish: the handler serves a signed-in or open view, not an anonymous one; refusing to publish")
	}
	return nil
}

// get makes a synthetic anonymous request of the handler.
func (p *Publisher) get(ctx context.Context, target string) (int, []byte) {
	req := httptest.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	rec := httptest.NewRecorder()
	p.opts.Handler.ServeHTTP(rec, req)
	return rec.Code, rec.Body.Bytes()
}

// current is the manifest of the snapshot the pointer names: what the next
// snapshot is compared with. It is nil when nothing has been published, or
// when what was can't be read, in which case everything is uploaded again.
func (p *Publisher) current(ctx context.Context) (*manifest, error) {
	b, err := p.opts.Storage.Get(ctx, pointerKey)
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading %s: %w", pointerKey, err)
	}
	var ptr pointer
	if err := json.Unmarshal(b, &ptr); err != nil || ptr.Snapshot == "" {
		slog.Warn("publish: can't read the current pointer; publishing everything again", "err", err)
		return nil, nil
	}
	m, err := p.manifest(ctx, ptr.Snapshot)
	if err != nil {
		slog.Warn("publish: can't read the current manifest; publishing everything again", "snapshot", ptr.Snapshot, "err", err)
		return nil, nil
	}
	return m, nil
}

func (p *Publisher) manifest(ctx context.Context, id string) (*manifest, error) {
	if m, ok := p.manifests[id]; ok {
		return m, nil
	}
	b, err := p.opts.Storage.Get(ctx, manifestKey(id))
	if err != nil {
		return nil, err
	}
	var m manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("reading manifest %s: %w", id, err)
	}
	if m.Files == nil {
		m.Files = map[string]entry{}
	}
	p.manifests[id] = &m
	return &m, nil
}

// prune keeps the newest Keep snapshots (always including current) and
// deletes the others. A file is deleted only if no kept manifest lists its
// key, since a manifest can point at a key an older snapshot uploaded. The
// same goes for the site's files: an old build's assets stay while a kept
// snapshot lists them, so a page loaded from that build still finds them.
// Listing touches only manifests/, not the whole bucket.
func (p *Publisher) prune(ctx context.Context, current string, res *Result) error {
	keys, err := p.opts.Storage.List(ctx, manifestPrefix)
	if err != nil {
		return err
	}
	var ids []string
	for _, k := range keys {
		if id, ok := strings.CutSuffix(strings.TrimPrefix(k, manifestPrefix), ".json"); ok && id != "" && !strings.Contains(id, "/") {
			ids = append(ids, id)
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(ids)))
	var keep, drop []string
	for i, id := range ids {
		if i < p.opts.Keep || id == current {
			keep = append(keep, id)
		} else {
			drop = append(drop, id)
		}
	}
	if len(drop) == 0 {
		return nil
	}

	kept := map[string]bool{}
	for _, id := range keep {
		m, err := p.manifest(ctx, id)
		if err != nil {
			// Without it, there's no telling which objects it still needs.
			return fmt.Errorf("reading kept manifest %s: %w", id, err)
		}
		for _, f := range m.Files {
			kept[f.Key] = true
		}
		for _, f := range m.Site {
			kept[f.Key] = true
		}
	}
	var errs []error
	deleted := map[string]bool{}
	for _, id := range drop {
		m, err := p.manifest(ctx, id)
		if err != nil {
			errs = append(errs, fmt.Errorf("reading manifest %s: %w", id, err))
			continue
		}
		ok := true
		for _, f := range slices.Concat(slices.Collect(maps.Values(m.Files)), slices.Collect(maps.Values(m.Site))) {
			if kept[f.Key] || deleted[f.Key] || !strings.HasPrefix(f.Key, snapPrefix) && !isSiteKey(f.Key) {
				continue
			}
			if err := p.opts.Storage.Delete(ctx, f.Key); err != nil {
				errs = append(errs, err)
				ok = false
				continue
			}
			deleted[f.Key] = true
			res.Deleted++
		}
		if !ok {
			continue // keep the manifest, so the next prune finds the rest
		}
		if err := p.opts.Storage.Delete(ctx, manifestKey(id)); err != nil {
			errs = append(errs, err)
			continue
		}
		delete(p.manifests, id)
		res.Deleted++
		res.Pruned++
	}
	return errors.Join(errs...)
}

// marshalDoc encodes one of the publisher's own documents through its
// allowlist, like every other file.
func marshalDoc(v any, shape Shape) ([]byte, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	out, _, err := export(b, shape)
	return out, err
}

// build makes one snapshot's files and manifest.
type build struct {
	p    *Publisher
	id   string
	prev *manifest
	m    *manifest
	// uploads are the new objects, which nothing refers to yet; siteNamed
	// are the site's files that replace an object of the same name, written
	// after them.
	uploads   []upload
	siteNamed []upload
	res       Result
}

type upload struct {
	key  string
	body []byte
	meta ObjectMeta
}

// document is one file made from one API request.
type document struct {
	path, target string
	shape        Shape
	// keepPrevious marks a document that comes from outside (Ubiquiti's device
	// list): when it can't be had, the previous snapshot's copy stays, or the
	// file is left out, rather than the publish failing.
	keepPrevious bool
}

func documents() []document {
	docs := []document{
		{path: "v1/products.json", target: "/v1/products", shape: productsDoc},
		{path: "v1/derived.json", target: "/v1/derived", shape: derivedDoc},
		{path: "v1/specs/gaps.json", target: "/v1/specs/gaps", shape: gapsDoc},
		{path: "v1/status.json", target: "/v1/status", shape: statusDoc},
		{path: "v1/unifi-devices.json", target: "/v1/unifi-devices", shape: devicesDoc, keepPrevious: true},
	}
	for _, d := range HistoryDays {
		docs = append(docs, document{path: fmt.Sprintf("v1/history-%d.json", d), target: fmt.Sprintf("/v1/history?days=%d", d), shape: historyDoc})
	}
	return docs
}

// safeSegment is what a region or slug must look like to be a path segment
// as it is, the same in an object key and a URL.
var safeSegment = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._~-]*$`)

func specsPath(region, slug string) string {
	return "v1/products/" + region + "/" + slug + "/specs.json"
}

func (b *build) run(ctx context.Context) error {
	for _, d := range documents() {
		code, body := b.p.get(ctx, d.target)
		if code != http.StatusOK {
			if !d.keepPrevious {
				return fmt.Errorf("%s answered %d", d.target, code)
			}
			if pe, ok := b.prevEntry(d.path); ok {
				slog.Warn("publish: keeping the previous copy", "path", d.path, "status", code)
				b.m.Files[d.path] = pe
				b.res.Reused++
			} else {
				slog.Warn("publish: leaving out a file that can't be had", "path", d.path, "status", code)
			}
			continue
		}
		if err := b.add(d.path, body, d.shape, ""); err != nil {
			return err
		}
	}

	if err := b.specs(ctx); err != nil {
		return err
	}

	var lastPoll *time.Time
	if b.p.opts.LastPoll != nil {
		if t := b.p.opts.LastPoll(); !t.IsZero() {
			t = t.UTC()
			lastPoll = &t
		}
	}
	m, err := json.Marshal(meta{Schema: SchemaVersion, Snapshot: b.id, GeneratedAt: b.m.GeneratedAt, LastPoll: lastPoll})
	if err != nil {
		return err
	}
	if err := b.add("v1/meta.json", m, metaDoc, ""); err != nil {
		return err
	}
	if err := b.index(); err != nil {
		return err
	}
	return b.site()
}

// site lists the web UI's files. An asset whose content the previous
// snapshot already lists isn't uploaded again. The files that keep their name
// from build to build (index.html) are written every time: they are few and
// small, and the previous manifest can't promise what the bucket holds under
// a name an interrupted publish may have overwritten.
func (b *build) site() error {
	site := map[string]entry{}
	built, err := walkSite(b.p.opts.Site, func(name string, body []byte) error {
		e := entry{Key: name, SHA256: sha256Hex(body)}
		site[name] = e
		u := upload{key: name, body: body, meta: ObjectMeta{ContentType: siteContentType(name), CacheControl: cacheRevalidate}}
		if !strings.HasPrefix(name, siteAssets) {
			b.siteNamed = append(b.siteNamed, u)
			return nil
		}
		if b.prev != nil && b.prev.Site[name].SHA256 == e.SHA256 {
			b.res.Reused++
			return nil
		}
		u.meta.CacheControl = cacheImmutable
		b.uploads = append(b.uploads, u)
		return nil
	})
	if err != nil {
		return err
	}
	if !built {
		b.keepSite()
		return nil
	}
	b.m.Site = site
	return nil
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// walkSite calls fn with each of the web UI's files, by path, which is also
// its key. It reports false, calling nothing, when site holds no build: it is
// nil or has no index.html.
func walkSite(site fs.FS, fn func(name string, body []byte) error) (bool, error) {
	if site == nil {
		return false, nil
	}
	if _, err := fs.Stat(site, "index.html"); err != nil {
		return false, nil
	}
	return true, fs.WalkDir(site, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if name != "." && strings.HasPrefix(d.Name(), ".") {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil // .gitkeep
		}
		if d.IsDir() {
			return nil
		}
		if !isSiteKey(name) {
			return fmt.Errorf("the site's %s would clash with the snapshot's own objects", name)
		}
		body, err := fs.ReadFile(site, name)
		if err != nil {
			return err
		}
		return fn(name, body)
	})
}

// keepSite lists the previous snapshot's site as this one's, when there's no
// new build to publish, so pruning doesn't take its assets away.
func (b *build) keepSite() {
	if b.prev != nil && len(b.prev.Site) > 0 {
		b.m.Site = maps.Clone(b.prev.Site)
	}
}

// isSiteKey says whether a site file may be published under its own path:
// not where the snapshot's own objects or the subscriber service are.
func isSiteKey(key string) bool {
	if checkKey(key) != nil || key == pointerKey {
		return false
	}
	for _, reserved := range []string{snapPrefix, manifestPrefix, "api/"} {
		if strings.HasPrefix(key, reserved) {
			return false
		}
	}
	return true
}

// siteTypes are the content types of the files a UI build has. They are
// listed here rather than taken from the mime package, which reads the
// host's own tables.
var siteTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".json":        contentJSON,
	".map":         contentJSON,
	".webmanifest": "application/manifest+json",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".webp":        "image/webp",
	".ico":         "image/x-icon",
	".woff2":       "font/woff2",
	".woff":        "font/woff",
	".txt":         "text/plain; charset=utf-8",
	".xml":         "application/xml",
}

func siteContentType(name string) string {
	if t, ok := siteTypes[strings.ToLower(path.Ext(name))]; ok {
		return t
	}
	return "application/octet-stream"
}

// index adds the readers' index of every file listed so far. It is always
// written under this snapshot, since it lists this snapshot's meta.json.
func (b *build) index() error {
	idx := index{Schema: SchemaVersion, Snapshot: b.id, Files: map[string][]string{}}
	for path, e := range b.m.Files {
		holder, ok := strings.CutSuffix(strings.TrimPrefix(e.Key, snapPrefix), "/"+path)
		if !ok || holder == "" || strings.Contains(holder, "/") {
			return fmt.Errorf("%s is listed at %s, which isn't snap/<id>/%s", path, e.Key, path)
		}
		idx.Files[holder] = append(idx.Files[holder], path)
	}
	for _, paths := range idx.Files {
		sort.Strings(paths)
	}
	out, err := marshalDoc(idx, indexDoc)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(out)
	key := fileKey(b.id, indexPath)
	b.m.Files[indexPath] = entry{Key: key, SHA256: hex.EncodeToString(sum[:])}
	b.uploads = append(b.uploads, upload{key: key, body: out, meta: jsonMeta(cacheImmutable)})
	return nil
}

// specs makes a file per product. One whose signature is what the previous
// snapshot's file was made from isn't requested at all.
func (b *build) specs(ctx context.Context) error {
	sigs, err := b.p.opts.Catalog.SpecsSignatures(ctx)
	if err != nil {
		return fmt.Errorf("listing products: %w", err)
	}
	sameRules := b.prev != nil && b.prev.Fingerprint == fingerprint
	for _, s := range sigs {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !safeSegment.MatchString(s.Region) || !safeSegment.MatchString(s.Slug) {
			slog.Warn("publish: leaving out a product whose region or slug can't be a path", "region", s.Region, "slug", s.Slug)
			b.res.Skipped++
			continue
		}
		path := specsPath(s.Region, s.Slug)
		if _, dup := b.m.Files[path]; dup {
			continue
		}
		if pe, ok := b.prevEntry(path); ok && sameRules && pe.Source == s.Signature {
			b.m.Files[path] = pe
			b.res.Reused++
			continue
		}
		code, body := b.p.get(ctx, "/v1/products/"+url.PathEscape(s.Region)+"/"+url.PathEscape(s.Slug)+"/specs")
		if code == http.StatusNotFound {
			continue // gone since it was listed
		}
		if code != http.StatusOK {
			return fmt.Errorf("specs of %s/%s answered %d", s.Region, s.Slug, code)
		}
		b.res.Rendered++
		if err := b.add(path, body, specsDoc, s.Signature); err != nil {
			return err
		}
	}
	return nil
}

func (b *build) prevEntry(path string) (entry, bool) {
	if b.prev == nil {
		return entry{}, false
	}
	e, ok := b.prev.Files[path]
	return e, ok
}

// add exports a document and lists it, to be uploaded under this snapshot's
// prefix unless the previous snapshot has the same content under a key of its
// own.
func (b *build) add(path string, body []byte, shape Shape, source string) error {
	out, _, err := export(body, shape)
	if err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	sum := sha256.Sum256(out)
	e := entry{Key: fileKey(b.id, path), SHA256: hex.EncodeToString(sum[:]), Source: source}
	if pe, ok := b.prevEntry(path); ok && pe.SHA256 == e.SHA256 {
		e.Key = pe.Key
		b.m.Files[path] = e
		b.res.Reused++
		return nil
	}
	b.m.Files[path] = e
	b.uploads = append(b.uploads, upload{key: e.Key, body: out, meta: jsonMeta(cacheImmutable)})
	return nil
}
