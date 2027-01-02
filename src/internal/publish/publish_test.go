package publish

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jakerobb/restock-radar/internal/api"
	"github.com/jakerobb/restock-radar/internal/config"
	"github.com/jakerobb/restock-radar/internal/metrics"
	"github.com/jakerobb/restock-radar/internal/poller"
	"github.com/jakerobb/restock-radar/internal/specs"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/unifidevices"
	"github.com/jakerobb/restock-radar/internal/unistore"
)

// What the fixture's people wrote, none of which may be published.
const (
	actorEmail   = "alice.actor@example.com"
	actorName    = "bob-the-actor"
	sourceURL    = "https://teardown.example/ucg-fiber"
	reasonText   = "measured in a teardown"
	overrideNote = "Sentinel footnote from the override"
)

var emailRe = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)

type fakePoller struct{}

func (fakePoller) Metrics() *metrics.Metrics       { return metrics.New(time.Now()) }
func (fakePoller) LastCycle() time.Time            { return time.Time{} }
func (fakePoller) Diagnostics() poller.Diagnostics { return poller.Diagnostics{} }
func (fakePoller) Add(context.Context, string, string) (*poller.AddResult, error) {
	return nil, errors.New("not here")
}
func (fakePoller) Refresh(context.Context, string, string) (*poller.RefreshResult, error) {
	return nil, errors.New("not here")
}

type fakeDevices struct{ err error }

func (f fakeDevices) Devices(context.Context) ([]unifidevices.Device, error) {
	if f.err != nil {
		return nil, f.err
	}
	return []unifidevices.Device{{SKU: "USW-Flex-Mini", Name: "Switch Flex Mini", Type: "switch", Shortnames: []string{"USMINI"}, SysIDs: []string{"ed30"}}}, nil
}

func txt(section, id, parent, label, value string) unistore.Spec {
	return unistore.Spec{SectionID: "s-" + section, Section: section, SectionType: "Standard", FeatureID: id, ParentID: parent, Label: label, Kind: unistore.SpecText, Value: value}
}

func grp(section, id, label string) unistore.Spec {
	return unistore.Spec{SectionID: "s-" + section, Section: section, SectionType: "Standard", FeatureID: id, Label: label, Kind: unistore.SpecGroup}
}

// fixture is a store with a gateway that has specs and an override made by a
// named person, an accessory with no specs that is marked as not expected to
// have any, and a server over it in the default (open) auth mode.
type fixture struct {
	t     *testing.T
	st    *store.Store
	srv   *api.Server
	clock time.Time
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	price := func(a int64) *unistore.Money { return &unistore.Money{Amount: a, Currency: "USD"} }
	for _, p := range []*unistore.Product{
		{
			ID: "p-gw", Slug: "ucg-fiber", Name: "UCG-Fiber", Title: "Cloud Gateway Fiber", Category: "cloud-gateways-compact", Detailed: true,
			Tags: []string{"feature:10g"},
			Variants: []unistore.Variant{
				{ID: "v1", SKU: "UCG-Fiber", Title: "US", Status: "Available", Price: price(27900)},
				{ID: "v2", SKU: "UCG-Fiber-B", Title: "Black <&>", Status: "SoldOut", Price: price(29900), RegularPrice: price(31900), RestockETA: "Q1"},
			},
			Specs: []unistore.Spec{
				txt("Overview", "f-ids", "", "IDS/IPS Throughput", "5 Gbps"),
				grp("Overview", "g-ports", "Port Layout"),
				txt("Overview", "f-p25", "g-ports", "2.5 GbE RJ45", "4\n(2.5G/1G/100M/10M)"),
				txt("Overview", "f-p10", "g-ports", "10 GbE RJ45", "1\n(10G/2.5G/1G)"),
				txt("Overview", "f-budget", "", "PoE Budget", "30W"),
				txt("Overview", "f-dims", "", "Dimensions", "212.6 x 127.6 x 30 mm"),
			},
		},
		{
			ID: "p-acc", Slug: "plain-cover", Name: "Cover", Title: "Cover", Category: "accessories", Detailed: true,
			Variants: []unistore.Variant{{ID: "v3", SKU: "COVER", Title: "US", Status: "Available", Price: price(1000)}},
		},
	} {
		if _, err := st.Apply(ctx, "us", p, now); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.UpsertOverride(ctx, specs.Override{
		Region: "us", Slug: "ucg-fiber", Action: specs.ActionSet, Section: "Overview", Label: "PoE Budget", Value: "40W",
		Note: overrideNote, SourceURL: sourceURL, Reason: reasonText + " by " + actorEmail, UpdatedBy: actorEmail,
	}, now); err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpsertOverride(ctx, specs.Override{
		Region: "us", Slug: "ucg-fiber", Action: specs.ActionSet, Section: "Overview", Label: "Fan", Value: "None",
		Reason: reasonText, UpdatedBy: actorName,
	}, now); err != nil {
		t.Fatal(err)
	}
	if _, err := st.MarkSpecsNotExpected(ctx, "plain-cover", "a cover has no specs", actorName, now); err != nil {
		t.Fatal(err)
	}

	cfg := &config.Config{Regions: []config.Region{{ID: "us", BaseURL: "https://store.example", Path: "us/en"}}}
	srv := api.New(st, fakePoller{}, cfg)
	srv.SetDevices(fakeDevices{})
	return &fixture{t: t, st: st, srv: srv, clock: now.Add(time.Hour)}
}

func (f *fixture) now() time.Time { return f.clock }

// tick moves the clock on, so each publish gets its own snapshot id.
func (f *fixture) tick() { f.clock = f.clock.Add(time.Minute) }

func (f *fixture) publisher(s Storage, keep int) *Publisher {
	return New(Options{Handler: f.srv.Anonymous().Handler(), Catalog: f.st, Storage: s, Keep: keep, Now: f.now})
}

func (f *fixture) publish(p *Publisher) Result {
	f.t.Helper()
	f.tick()
	res, err := p.Publish(context.Background())
	if err != nil {
		f.t.Fatal(err)
	}
	return res
}

// recorder logs every write and delete made to a Storage.
type recorder struct {
	Storage
	mu  sync.Mutex
	ops []string
	// failPut, when set, fails a Put of a key it matches.
	failPut func(key string) bool
}

func (r *recorder) Put(ctx context.Context, key string, body []byte, m ObjectMeta) error {
	if r.failPut != nil && r.failPut(key) {
		return errors.New("injected failure")
	}
	r.mu.Lock()
	r.ops = append(r.ops, "put "+key)
	r.mu.Unlock()
	return r.Storage.Put(ctx, key, body, m)
}

func (r *recorder) Delete(ctx context.Context, key string) error {
	r.mu.Lock()
	r.ops = append(r.ops, "delete "+key)
	r.mu.Unlock()
	return r.Storage.Delete(ctx, key)
}

func (r *recorder) take() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	ops := r.ops
	r.ops = nil
	return ops
}

func newRecorder(t *testing.T) *recorder {
	t.Helper()
	fs, err := NewFileStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return &recorder{Storage: fs}
}

func readJSON[T any](t *testing.T, s Storage, key string) T {
	t.Helper()
	b, err := s.Get(context.Background(), key)
	if err != nil {
		t.Fatal(err)
	}
	var v T
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatalf("%s: %v", key, err)
	}
	return v
}

// published reads the snapshot latest.json names as a reader would, through
// its index: path -> file content. It checks the index agrees with the
// publisher's manifest.
func published(t *testing.T, s Storage) (pointer, manifest, map[string][]byte) {
	t.Helper()
	ptr := readJSON[pointer](t, s, pointerKey)
	if ptr.Index != "snap/"+ptr.Snapshot+"/index.json" {
		t.Fatalf("pointer %+v", ptr)
	}
	idx := readJSON[index](t, s, ptr.Index)
	m := readJSON[manifest](t, s, manifestKey(ptr.Snapshot))
	if idx.Snapshot != ptr.Snapshot || m.Snapshot != ptr.Snapshot {
		t.Fatalf("pointer %s, index %s, manifest %s", ptr.Snapshot, idx.Snapshot, m.Snapshot)
	}
	files := map[string][]byte{}
	for holder, paths := range idx.Files {
		for _, path := range paths {
			key := "snap/" + holder + "/" + path
			if m.Files[path].Key != key {
				t.Errorf("the index puts %s at %s, the manifest at %s", path, key, m.Files[path].Key)
			}
			b, err := s.Get(context.Background(), key)
			if err != nil {
				t.Fatalf("%s (%s): %v", path, key, err)
			}
			files[path] = b
		}
	}
	if len(files) != len(m.Files)-1 { // all but the index itself
		t.Errorf("the index lists %d files, the manifest %d besides the index", len(files), len(m.Files)-1)
	}
	return ptr, m, files
}

func live(t *testing.T, h http.Handler, target string) []byte {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("%s: %d %s", target, rec.Code, rec.Body)
	}
	return rec.Body.Bytes()
}

func decode(t *testing.T, b []byte) any {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

// privateFields are what the allowlist leaves out of each document an
// anonymous visitor is shown, by the export's path notation.
var privateFields = map[string][]string{
	"specs":          {"overrides[].note", "overrides[].reason", "overrides[].source_url"},
	"v1/status.json": {"watches"},
}

func TestSnapshotMatchesLiveAPI(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	res := f.publish(f.publisher(s, 3))

	ptr, m, files := published(t, s)
	if ptr.Snapshot != res.Snapshot || m.Snapshot != res.Snapshot {
		t.Fatalf("pointer %+v, manifest %s, result %s", ptr, m.Snapshot, res.Snapshot)
	}

	h := f.srv.Anonymous().Handler()
	want := map[string]string{} // path -> live target
	for _, d := range documents() {
		want[d.path] = d.target
	}
	want["v1/products/us/ucg-fiber/specs.json"] = "/v1/products/us/ucg-fiber/specs"
	want["v1/products/us/plain-cover/specs.json"] = "/v1/products/us/plain-cover/specs"
	for _, p := range []string{"v1/products.json", "v1/derived.json", "v1/specs/gaps.json", "v1/status.json", "v1/unifi-devices.json",
		"v1/history-7.json", "v1/history-30.json", "v1/history-90.json", "v1/history-365.json"} {
		if _, ok := want[p]; !ok {
			t.Errorf("documents() doesn't publish %s", p)
		}
	}
	for _, path := range slices.Sorted(maps.Keys(m.Files)) {
		if path == "v1/meta.json" || path == indexPath {
			continue
		}
		target, ok := want[path]
		if !ok {
			t.Errorf("unexpected file %s", path)
			continue
		}
		got, liveBody := files[path], live(t, h, target)
		switch {
		case strings.HasSuffix(path, "/specs.json"):
			// Equal to the live response less the private fields; byte for byte when it has none to lose.
			lv := decode(t, liveBody)
			if strip(lv, privateFields["specs"]) == 0 && !bytes.Equal(got, liveBody) {
				t.Errorf("%s differs from the live response:\n got %s\nwant %s", path, got, liveBody)
			}
			if gv := decode(t, got); !reflect.DeepEqual(gv, lv) {
				t.Errorf("%s differs from the live response less private fields:\n got %s\nlive %s", path, got, liveBody)
			}
		case path == "v1/status.json":
			// now is when the response was made.
			gv, lv := decode(t, got).(map[string]any), decode(t, liveBody).(map[string]any)
			delete(gv, "now")
			delete(lv, "now")
			strip(lv, privateFields[path])
			if !reflect.DeepEqual(gv, lv) {
				t.Errorf("%s differs from the live response:\n got %s\nwant %s", path, got, liveBody)
			}
		default:
			if !bytes.Equal(got, liveBody) {
				t.Errorf("%s differs from the live response:\n got %s\nwant %s", path, got, liveBody)
			}
		}
		delete(want, path)
	}
	for path := range want {
		t.Errorf("snapshot has no %s", path)
	}

	var mt meta
	if err := json.Unmarshal(files["v1/meta.json"], &mt); err != nil {
		t.Fatal(err)
	}
	if mt.Schema != SchemaVersion || mt.Snapshot != res.Snapshot || !mt.GeneratedAt.Equal(f.clock) || mt.LastPoll != nil {
		t.Errorf("meta.json = %s", files["v1/meta.json"])
	}
	// The overridden entry keeps the published value beside its own.
	if !strings.Contains(string(files["v1/products/us/ucg-fiber/specs.json"]), `"value":"40W","note":"`+overrideNote+`","origin":"override","published_value":"30W"`) {
		t.Errorf("the effective entry lost its values: %s", files["v1/products/us/ucg-fiber/specs.json"])
	}
}

// strip removes the listed paths from a decoded document and says how many it removed.
func strip(v any, paths []string) int {
	n := 0
	for _, p := range paths {
		n += stripPath(v, strings.Split(p, "."))
	}
	return n
}

func stripPath(v any, parts []string) int {
	if len(parts) == 0 {
		return 0
	}
	key, isList := strings.CutSuffix(parts[0], "[]")
	obj, ok := v.(map[string]any)
	if !ok {
		return 0
	}
	if len(parts) == 1 && !isList {
		if _, ok := obj[key]; ok {
			delete(obj, key)
			return 1
		}
		return 0
	}
	n := 0
	if isList {
		list, _ := obj[key].([]any)
		for _, el := range list {
			n += stripPath(el, parts[1:])
		}
	} else {
		n += stripPath(obj[key], parts[1:])
	}
	return n
}

func TestUnchangedDataUploadsNothing(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	p := f.publisher(s, 3)
	first := f.publish(p)
	if first.Uploaded != first.Files || first.Reused != 0 || first.Rendered != 2 {
		t.Fatalf("first publish: %+v", first)
	}
	s.take()

	second := f.publish(p)
	id := second.Snapshot
	// Only what is new every time: status.json (its "now"), meta.json, the index, the manifest and the pointer.
	wantOps := []string{"put manifests/" + id + ".json", "put snap/" + id + "/v1/meta.json", "put snap/" + id + "/v1/status.json", "put snap/" + id + "/index.json", "put latest.json"}
	if ops := s.take(); !sameSet(ops, wantOps) {
		t.Errorf("second publish wrote %q, want %q", ops, wantOps)
	}
	if second.Rendered != 0 || second.Uploaded != 3 || second.Reused != second.Files-3 {
		t.Errorf("second publish: %+v", second)
	}
	_, m, _ := published(t, s)
	if got := m.Files["v1/products.json"].Key; !strings.HasPrefix(got, "snap/"+first.Snapshot+"/") {
		t.Errorf("products.json is listed under %s, want the first snapshot's key", got)
	}

	// An override changes one product: only its specs (and what is derived) are made again.
	if _, err := f.st.UpsertOverride(context.Background(), specs.Override{
		Region: "us", Slug: "ucg-fiber", Action: specs.ActionSet, Section: "Overview", Label: "Fan", Value: "Quiet", UpdatedBy: actorName,
	}, f.clock); err != nil {
		t.Fatal(err)
	}
	third := f.publish(p)
	if third.Rendered != 1 {
		t.Errorf("third publish made %d product specs, want 1", third.Rendered)
	}
	ops := s.take()
	if !slices.Contains(ops, "put snap/"+third.Snapshot+"/v1/products/us/ucg-fiber/specs.json") ||
		slices.Contains(ops, "put snap/"+third.Snapshot+"/v1/products/us/plain-cover/specs.json") ||
		slices.Contains(ops, "put snap/"+third.Snapshot+"/v1/products.json") {
		t.Errorf("third publish wrote %q", ops)
	}
}

func sameSet(a, b []string) bool {
	a, b = slices.Clone(a), slices.Clone(b)
	slices.Sort(a)
	slices.Sort(b)
	return slices.Equal(a, b)
}

func TestPointerWrittenLast(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	p := f.publisher(s, 1)
	f.publish(p)
	f.publish(p)
	s.take()
	res := f.publish(p)
	ops := s.take()

	last := slices.Index(ops, "put latest.json")
	if last < 0 || ops[0] != "put manifests/"+res.Snapshot+".json" {
		t.Fatalf("ops %q", ops)
	}
	for i, op := range ops {
		switch {
		case i < last && !strings.HasPrefix(op, "put "):
			t.Errorf("%q before the pointer", op)
		case i > last && !strings.HasPrefix(op, "delete "):
			t.Errorf("%q after the pointer", op)
		}
	}
	if res.Pruned != 1 || !slices.ContainsFunc(ops[last+1:], func(op string) bool { return strings.HasPrefix(op, "delete "+manifestPrefix) }) {
		t.Errorf("expected the previous snapshot pruned after the pointer: %+v, ops %q", res, ops)
	}
}

func TestFailedPublishKeepsOldPointerAndIsPrunedLater(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	p := f.publisher(s, 1)
	first := f.publish(p)

	s.failPut = func(key string) bool { return strings.HasSuffix(key, "/v1/status.json") }
	f.tick()
	if _, err := p.Publish(context.Background()); err == nil {
		t.Fatal("publish with a failing upload succeeded")
	}
	if ptr := readJSON[pointer](t, s, pointerKey); ptr.Snapshot != first.Snapshot {
		t.Fatalf("pointer moved to %s after a failed publish", ptr.Snapshot)
	}
	s.failPut = nil

	f.publish(p)
	assertNoOrphans(t, s)
	keys, _ := s.List(context.Background(), manifestPrefix)
	if len(keys) != 1 {
		t.Errorf("manifests left: %q", keys)
	}
}

func TestPruneKeepsObjectsSharedWithAKeptManifest(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	p := f.publisher(s, 2)
	a := f.publish(p)
	b := f.publish(p)
	c := f.publish(p)
	if c.Pruned != 1 {
		t.Fatalf("pruned %d snapshots, want 1", c.Pruned)
	}
	ctx := context.Background()

	keys, _ := s.List(ctx, manifestPrefix)
	if want := []string{manifestKey(b.Snapshot), manifestKey(c.Snapshot)}; !slices.Equal(keys, want) {
		t.Errorf("manifests %q, want %q", keys, want)
	}
	// products.json was uploaded by a and is still what b and c list.
	if _, err := s.Get(ctx, "snap/"+a.Snapshot+"/v1/products.json"); err != nil {
		t.Errorf("a shared object was pruned: %v", err)
	}
	// a's own status.json and meta.json were replaced by b's.
	for _, k := range []string{"snap/" + a.Snapshot + "/v1/status.json", "snap/" + a.Snapshot + "/v1/meta.json"} {
		if _, err := s.Get(ctx, k); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s survived pruning: %v", k, err)
		}
	}
	assertNoOrphans(t, s)
}

// assertNoOrphans checks every object is listed by a manifest (or is a
// manifest, or the pointer), and every listed key exists.
func assertNoOrphans(t *testing.T, s Storage) {
	t.Helper()
	ctx := context.Background()
	all, err := s.List(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	listed := map[string]bool{pointerKey: true}
	ms, _ := s.List(ctx, manifestPrefix)
	for _, k := range ms {
		listed[k] = true
		m := readJSON[manifest](t, s, k)
		for path, e := range m.Files {
			listed[e.Key] = true
			if _, err := s.Get(ctx, e.Key); err != nil {
				t.Errorf("%s lists %s at %s, which is missing: %v", k, path, e.Key, err)
			}
		}
		for path, e := range m.Site {
			listed[e.Key] = true
			if _, err := s.Get(ctx, e.Key); err != nil {
				t.Errorf("%s lists the site's %s, which is missing: %v", k, path, err)
			}
		}
	}
	for _, k := range all {
		if !listed[k] {
			t.Errorf("orphan object %s", k)
		}
	}
}

func TestRefusesAnOwnersView(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	// The fixture's server is in open mode: everybody is an administrator.
	p := New(Options{Handler: f.srv.Handler(), Catalog: f.st, Storage: s, Now: f.now})
	if _, err := p.Publish(context.Background()); err == nil || !strings.Contains(err.Error(), "anonymous") {
		t.Fatalf("published an owner's view: %v", err)
	}
	if ops := s.take(); len(ops) != 0 {
		t.Errorf("wrote %q", ops)
	}
}

func TestDeviceListFailureKeepsPreviousCopy(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	p := f.publisher(s, 3)
	first := f.publish(p)

	f.srv.SetDevices(fakeDevices{err: errors.New("down")})
	f.publish(p)
	_, m, _ := published(t, s)
	if got := m.Files["v1/unifi-devices.json"].Key; got != "snap/"+first.Snapshot+"/v1/unifi-devices.json" {
		t.Errorf("unifi-devices.json is %q, want the previous copy", got)
	}

	// With nothing earlier to keep, the file is left out.
	s2 := newRecorder(t)
	f.publish(f.publisher(s2, 3))
	if _, m, _ := published(t, s2); m.Files["v1/unifi-devices.json"].Key != "" {
		t.Errorf("unifi-devices.json published from a failed request")
	}
}

// TestNothingPrivateIsPublished is the leak test: no published object holds an
// email address, an actor's name, an override's source or reason, or any key
// outside the allowlist.
func TestNothingPrivateIsPublished(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	f.publish(f.publisher(s, 3))
	ctx := context.Background()

	ptr := readJSON[pointer](t, s, pointerKey)
	m := readJSON[manifest](t, s, manifestKey(ptr.Snapshot))
	shapes := map[string]Shape{pointerKey: pointerDoc, manifestKey(ptr.Snapshot): manifestDoc}
	for path, e := range m.Files {
		shapes[e.Key] = shapeFor(t, path)
	}

	keys, err := s.List(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range keys {
		b, err := s.Get(ctx, k)
		if err != nil {
			t.Fatal(err)
		}
		for _, secret := range []string{"@example.com", actorName, sourceURL, "teardown", reasonText, `"created_by"`, `"updated_by"`, `"source_url"`, `"reason":"` + reasonText} {
			if bytes.Contains(b, []byte(secret)) {
				t.Errorf("%s contains %q", k, secret)
			}
		}
		if emailRe.Match(b) {
			t.Errorf("%s contains an email address: %s", k, emailRe.Find(b))
		}
		sh, ok := shapes[k]
		if !ok {
			t.Errorf("%s isn't the pointer, a manifest or a listed file", k)
			continue
		}
		for _, extra := range keysOutside(decode(t, b), sh, "") {
			t.Errorf("%s has %s, which isn't on the allowlist", k, extra)
		}
	}
}

func shapeFor(t *testing.T, path string) Shape {
	t.Helper()
	switch path {
	case "v1/meta.json":
		return metaDoc
	case indexPath:
		return indexDoc
	}
	if strings.HasPrefix(path, "v1/products/") && strings.HasSuffix(path, "/specs.json") {
		return specsDoc
	}
	for _, d := range documents() {
		if d.path == path {
			return d.shape
		}
	}
	t.Fatalf("no shape for %s", path)
	return nil
}

// keysOutside walks a decoded document and lists the keys its shape doesn't.
func keysOutside(v any, s Shape, at string) []string {
	var out []string
	switch sh := s.(type) {
	case Object:
		obj, _ := v.(map[string]any)
		for k, sub := range obj {
			child, ok := sh[k]
			if !ok {
				out = append(out, join(at, k))
				continue
			}
			out = append(out, keysOutside(sub, child, join(at, k))...)
		}
	case Dict:
		obj, _ := v.(map[string]any)
		for _, sub := range obj {
			out = append(out, keysOutside(sub, sh.Of, at+"{}")...)
		}
	case List:
		list, _ := v.([]any)
		for _, el := range list {
			out = append(out, keysOutside(el, sh.Of, at+"[]")...)
		}
	}
	return out
}

// TestEveryFieldIsPublicOrPrivate makes adding a field to a published handler
// a decision: the allowlist leaves out exactly the fields named private, so a
// new field fails here until it is listed in allowlist.go (public) or in
// privateFields (left out).
func TestEveryFieldIsPublicOrPrivate(t *testing.T) {
	f := newFixture(t)
	check := func(h http.Handler, extra map[string][]string) {
		t.Helper()
		docs := documents()
		docs = append(docs, document{path: "specs", target: "/v1/products/us/ucg-fiber/specs", shape: specsDoc})
		for _, d := range docs {
			_, dropped, err := export(live(t, h, d.target), d.shape)
			if err != nil {
				t.Fatalf("%s: %v", d.target, err)
			}
			want := append(slices.Clone(privateFields[d.path]), extra[d.path]...)
			slices.Sort(want)
			if !slices.Equal(dropped, want) {
				t.Errorf("%s: the allowlist left out %q, want %q", d.target, dropped, want)
			}
		}
	}
	check(f.srv.Anonymous().Handler(), nil)
	// An owner's view also names who made each change; the allowlist leaves that out too.
	check(f.srv.Handler(), map[string][]string{
		"specs":              {"overrides[].created_by", "overrides[].updated_by"},
		"v1/specs/gaps.json": {"not_expected[].created_by"},
	})
}

func TestPublished(t *testing.T) {
	f := newFixture(t)
	s := newRecorder(t)
	p := f.publisher(s, 3)
	if pub, err := p.Published(context.Background()); err != nil || pub != (Published{}) {
		t.Fatalf("before any publish: %+v %v", pub, err)
	}
	f.publish(p)
	if pub, err := p.Published(context.Background()); err != nil || !pub.At.Equal(f.clock) || pub.OtherBuild {
		t.Errorf("after a publish: %+v %v, want made at %v by this build", pub, err, f.clock)
	}
}

// TestVariantDetailsArePublic holds the parts of a variant that are only
// sometimes there to the allowlist by their types' fields.
// TestEveryFieldIsPublicOrPrivate sees only the fields the fixture's data has,
// so it doesn't notice one that is left out when empty.
func TestVariantDetailsArePublic(t *testing.T) {
	for key, v := range map[string]any{
		"restocks":        store.Restock{},
		"price_drops":     store.PriceChange{},
		"price_increases": store.PriceChange{},
		"preorder":        unistore.PreOrder{},
		"available_from":  unistore.Availability{},
	} {
		shape := variantShape[key]
		if l, ok := shape.(List); ok {
			shape = l.Of
		}
		var got []string
		for _, f := range reflect.VisibleFields(reflect.TypeOf(v)) {
			if name, _, _ := strings.Cut(f.Tag.Get("json"), ","); name != "" && name != "-" {
				got = append(got, name)
			}
		}
		slices.Sort(got)
		if want := slices.Sorted(maps.Keys(shape.(Object))); !slices.Equal(got, want) {
			t.Errorf("%s has the fields %q, the allowlist %q", key, got, want)
		}
	}
}
