package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func load(t *testing.T, yaml string) (*Config, error) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte(yaml), 0o600); err != nil {
		t.Fatal(err)
	}
	return LoadFromPath(path)
}

func TestDefaults(t *testing.T) {
	t.Setenv("NTFY_TOKEN", "secret")
	cfg, err := load(t, `
ntfy: {url: "https://ntfy.example", topic: restock, token: "${NTFY_TOKEN}"}
items:
  - slug: usw-lite-8-poe
`)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.PollInterval != 20*time.Minute || cfg.HTTPPort != 8080 || cfg.Ntfy.Token != "secret" {
		t.Errorf("unexpected defaults: %+v", cfg)
	}
	if len(cfg.Regions) != 1 || cfg.Regions[0].Path != "us/en" || cfg.Items[0].Region != "us" {
		t.Errorf("default region not applied: %+v %+v", cfg.Regions, cfg.Items)
	}
}

func TestValidationErrors(t *testing.T) {
	base := `ntfy: {url: "https://n", topic: t}` + "\n"
	cases := map[string]string{
		"bad region":     base + "items:\n  - {slug: a, region: zz}\n",
		"duplicate item": base + "items:\n  - {slug: a}\n  - {slug: a}\n",
		"bad interval":   base + "poll_interval: soon\nitems:\n  - {slug: a}\n",
		"no ntfy":        "items:\n  - {slug: a}\n",
	}
	for name, yaml := range cases {
		if _, err := load(t, yaml); err == nil {
			t.Errorf("%s: expected an error", name)
		} else if strings.TrimSpace(err.Error()) == "" {
			t.Errorf("%s: empty error", name)
		}
	}
}

func TestParseItem(t *testing.T) {
	cfg, err := load(t, `
ntfy: {url: "https://n", topic: t}
regions:
  - {id: us, path: us/en}
  - {id: gb, base_url: "https://uk.example", path: gb/en}
`)
	if err != nil {
		t.Fatal(err)
	}

	ok := []struct{ in, region, wantRegion, wantSlug string }{
		{"UCG-Fiber", "", "us", "ucg-fiber"},
		{"  ucg-fiber ", "gb", "gb", "ucg-fiber"},
		{"https://store.ui.com/us/en/category/cloud-gateways-compact/collections/cloud-gateway-fiber/products/ucg-fiber", "", "us", "ucg-fiber"},
		{"https://store.ui.com/us/en/products/UCG-Fiber?variant=x", "", "us", "ucg-fiber"},
		{"store.ui.com/us/en/products/ucg-fiber/", "", "us", "ucg-fiber"},
		{"https://uk.example/gb/en/products/foo", "us", "gb", "foo"},
		{"https://store.ui.com/us/es/products/ucg-fiber", "", "us", "ucg-fiber"},
	}
	for _, c := range ok {
		r, slug, err := cfg.ParseItem(c.in, c.region)
		if err != nil || r.ID != c.wantRegion || slug != c.wantSlug {
			t.Errorf("ParseItem(%q, %q) = %q, %q, %v; want %s, %s", c.in, c.region, r.ID, slug, err, c.wantRegion, c.wantSlug)
		}
	}

	for _, in := range []string{"", "bad slug", "https://evil.example/us/en/products/x", "https://store.ui.com/us/en/category/switching",
		"https://store.ui.com/de/en/products/x"} {
		if _, _, err := cfg.ParseItem(in, ""); err == nil {
			t.Errorf("ParseItem(%q) should fail", in)
		}
	}
	if _, _, err := cfg.ParseItem("x", "zz"); err == nil {
		t.Error("unknown region should fail")
	}
}

func TestMaxItemsAndBackupSettings(t *testing.T) {
	cfg, err := load(t, `
ntfy: {url: "https://n", topic: t}
items: [{slug: a}]
`)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MaxItems != 200 || cfg.BackupDir != "" || cfg.BackupInterval != 24*time.Hour || cfg.BackupKeep != 14 {
		t.Errorf("unexpected defaults: %+v", cfg)
	}

	cfg, err = load(t, `
ntfy: {url: "https://n", topic: t}
max_items: 5
backup_dir: /backups
backup_interval: 6h
backup_keep: 3
`)
	if err != nil || cfg.MaxItems != 5 || cfg.BackupDir != "/backups" || cfg.BackupInterval != 6*time.Hour || cfg.BackupKeep != 3 {
		t.Fatalf("explicit settings not applied: %+v %v", cfg, err)
	}

	for name, yaml := range map[string]string{
		"more items than max": "max_items: 1\nitems: [{slug: a}, {slug: b}]\n",
		"negative max":        "max_items: -1\n",
		"bad interval":        "backup_interval: daily\n",
		"negative keep":       "backup_keep: -2\n",
	} {
		if _, err := load(t, `ntfy: {url: "https://n", topic: t}`+"\n"+yaml); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

func TestAuthDefaultsToOpen(t *testing.T) {
	cfg, err := load(t, `ntfy: {url: "https://n", topic: t}`)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Auth.Mode != AuthModeOpen || cfg.Auth.Public {
		t.Errorf("auth = %+v", cfg.Auth)
	}
}

func TestAuthProxyMode(t *testing.T) {
	cfg, err := load(t, `
ntfy: {url: "https://n", topic: t}
auth:
  mode: proxy
  public: true
  trusted_proxies: ["10.244.0.0/16", "192.168.1.10", "fd00::/8"]
  roles:
    admin: [admins]
    editor: [editors, helpers]
`)
	if err != nil {
		t.Fatal(err)
	}
	a := cfg.Auth
	if len(a.TrustedPrefixes) != 3 || a.TrustedPrefixes[0].String() != "10.244.0.0/16" || a.TrustedPrefixes[1].String() != "192.168.1.10/32" {
		t.Errorf("prefixes = %v", a.TrustedPrefixes)
	}
	if a.UserHeader != "Remote-User" || a.NameHeader != "Remote-Name" || a.EmailHeader != "Remote-Email" || a.GroupsHeader != "Remote-Groups" {
		t.Errorf("header defaults: %+v", a)
	}
	if len(a.Roles["editor"]) != 2 {
		t.Errorf("roles = %v", a.Roles)
	}

	cfg, err = load(t, `
ntfy: {url: "https://n", topic: t}
auth: {mode: proxy, trusted_proxies: ["10.0.0.0/8"], user_header: X-Forwarded-User}
`)
	if err != nil || cfg.Auth.UserHeader != "X-Forwarded-User" {
		t.Errorf("custom header: %v %+v", err, cfg.Auth)
	}
}

func TestAuthValidationErrors(t *testing.T) {
	base := `ntfy: {url: "https://n", topic: t}` + "\n"
	cases := map[string]string{
		"public but open":       "auth: {public: true}",
		"unknown mode":          "auth: {mode: magic}",
		"proxy without proxies": "auth: {mode: proxy}",
		"bad network":           "auth: {mode: proxy, trusted_proxies: [\"nowhere\"]}",
		"trust everything (v4)": "auth: {mode: proxy, trusted_proxies: [\"0.0.0.0/0\"]}",
		"trust everything (v6)": "auth: {mode: proxy, trusted_proxies: [\"::/0\"]}",
		"unknown role":          "auth: {mode: proxy, trusted_proxies: [\"10.0.0.0/8\"], roles: {root: [x]}}",
		"empty group":           "auth: {mode: proxy, trusted_proxies: [\"10.0.0.0/8\"], roles: {admin: [\"\"]}}",
	}
	for name, block := range cases {
		if _, err := load(t, base+block); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestKnownRegionsFillInTheirOwnStore(t *testing.T) {
	cfg, err := load(t, `
ntfy: {url: "https://n", topic: t}
regions:
  - {id: us}
  - {id: jp}
  - {id: me}
  - {id: eu, path: eu/de}
  - {id: x, base_url: "https://x.example", path: x/en}
items:
  - {slug: a, region: jp}
`)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][2]string{
		"us": {"https://store.ui.com", "us/en"},
		"jp": {"https://jp.store.ui.com", "jp/en"},
		"me": {"https://me.store.ui.com", "me/en"},
		"eu": {"https://eu.store.ui.com", "eu/de"},
		"x":  {"https://x.example", "x/en"},
	}
	for _, r := range cfg.Regions {
		if got := [2]string{r.BaseURL, r.Path}; got != want[r.ID] {
			t.Errorf("%s = %v, want %v", r.ID, got, want[r.ID])
		}
	}
	for _, in := range []string{"https://jp.store.ui.com/jp/ja/products/unas-2", "https://jp.store.ui.com/jp/en/products/unas-2"} {
		if r, _, err := cfg.ParseItem(in, ""); err != nil || r.ID != "jp" {
			t.Errorf("%s should pick jp: %v %v", in, r, err)
		}
	}
}

func TestEveryKnownRegionIsValid(t *testing.T) {
	seen := map[string]bool{}
	for _, r := range KnownRegions {
		if seen[r.ID] || !strings.HasPrefix(r.Path, r.ID+"/") || !strings.HasPrefix(r.BaseURL, "https://") {
			t.Errorf("bad known region %+v", r)
		}
		seen[r.ID] = true
	}
	if len(KnownRegions) != 13 {
		t.Errorf("got %d known regions, want 13", len(KnownRegions))
	}
}

func TestRegionPollEvery(t *testing.T) {
	cfg, err := load(t, `
ntfy: {url: "https://n", topic: t}
regions:
  - {id: us}
  - {id: eu, poll_every: 1h}
`)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Regions[0].PollEvery != 0 || cfg.Regions[1].PollEvery != time.Hour {
		t.Errorf("poll_every not read: %+v", cfg.Regions)
	}
	for _, bad := range []string{"soon", "-1h"} {
		if _, err := load(t, "ntfy: {url: \"https://n\", topic: t}\nregions:\n  - {id: us, poll_every: "+bad+"}\n"); err == nil {
			t.Errorf("poll_every %q should be refused", bad)
		}
	}
}

func TestPublishOffByDefault(t *testing.T) {
	cfg, err := load(t, `ntfy: {url: "https://n", topic: t}`)
	if err != nil {
		t.Fatal(err)
	}
	if p := cfg.Publish; p.Enabled || p.Region != "auto" || p.KeepSnapshots != DefaultPublishKeep {
		t.Errorf("publish defaults: %+v", p)
	}
	// Disabled, a partial section is fine: it is only checked once enabled.
	if _, err := load(t, "ntfy: {url: \"https://n\", topic: t}\npublish: {bucket: b}\n"); err != nil {
		t.Errorf("disabled partial section refused: %v", err)
	}
}

func TestPublishEnabled(t *testing.T) {
	t.Setenv("R2_KEY", "key-id")
	t.Setenv("R2_SECRET", "secret")
	cfg, err := load(t, `
ntfy: {url: "https://n", topic: t}
publish:
  enabled: true
  endpoint: https://acct.r2.cloudflarestorage.com
  bucket: restock-radar
  prefix: /site/
  keep_snapshots: 4
  public_base_url: https://restock-radar.dev/
  access_key_id: ${R2_KEY}
  secret_access_key: ${R2_SECRET}
`)
	if err != nil {
		t.Fatal(err)
	}
	p := cfg.Publish
	if p.AccessKeyID != "key-id" || p.SecretAccessKey != "secret" || p.Prefix != "site/" || p.KeepSnapshots != 4 ||
		p.Region != "auto" || p.PublicBaseURL != "https://restock-radar.dev" {
		t.Errorf("publish: %+v", p)
	}
}

func TestPublishValidationErrors(t *testing.T) {
	t.Setenv("R2_SECRET", "secret")
	base := "ntfy: {url: \"https://n\", topic: t}\npublish:\n  enabled: true\n"
	good := map[string]string{
		"endpoint": "https://acct.r2.cloudflarestorage.com", "bucket": "b",
		"access_key_id": "k", "secret_access_key": "${R2_SECRET}",
	}
	for name, tc := range map[string]struct{ key, value, want string }{
		"no endpoint":     {"endpoint", "", "publish.endpoint"},
		"endpoint path":   {"endpoint", "https://acct.r2.cloudflarestorage.com/b", "publish.endpoint"},
		"endpoint scheme": {"endpoint", "acct.r2.cloudflarestorage.com", "publish.endpoint"},
		"no bucket":       {"bucket", "", "publish.bucket"},
		"no key":          {"access_key_id", "", "publish.access_key_id"},
		"unset secret":    {"secret_access_key", "${R2_UNSET}", "publish.secret_access_key"},
		"bad keep":        {"keep_snapshots", "-1", "publish.keep_snapshots"},
		"bad prefix":      {"prefix", "a/../b", "publish.prefix"},
		"bad public url":  {"public_base_url", "restock-radar.dev", "publish.public_base_url"},
	} {
		var b strings.Builder
		b.WriteString(base)
		for k, v := range good {
			if k != tc.key {
				b.WriteString("  " + k + ": " + v + "\n")
			}
		}
		if tc.value != "" {
			b.WriteString("  " + tc.key + ": " + tc.value + "\n")
		}
		if _, err := load(t, b.String()); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: error %v, want one naming %s", name, err, tc.want)
		}
	}
}

func TestPushOffByDefault(t *testing.T) {
	cfg, err := load(t, `ntfy: {url: "https://n", topic: t}`)
	if err != nil {
		t.Fatal(err)
	}
	p := cfg.Push
	if p.Enabled || p.APIURL != DefaultPushAPIURL || p.Subject != DefaultPushSubject ||
		p.SyncInterval != DefaultPushSync || p.GroupWindow != DefaultPushGroup {
		t.Errorf("push defaults: %+v", p)
	}
}

func TestPushEnabled(t *testing.T) {
	t.Setenv("PUSH_TOKEN", "tok")
	t.Setenv("VAPID_KEY", "key")
	t.Setenv("OWNER_ID", "abcdefghijklmnopqrstuvwxyz234567")
	cfg, err := load(t, `
ntfy: {url: "https://n", topic: t}
push:
  enabled: true
  api_url: https://example.dev/api/
  subject: mailto:alerts@example.dev
  token: ${PUSH_TOKEN}
  vapid_private_key: ${VAPID_KEY}
  sync_interval: 30s
  group_window: 0s
  owner_id: ${OWNER_ID}
`)
	if err != nil {
		t.Fatal(err)
	}
	p := cfg.Push
	if p.APIURL != "https://example.dev/api" || p.Token != "tok" || p.VAPIDPrivateKey != "key" ||
		p.SyncInterval != 30*time.Second || p.GroupWindow != 0 || p.Subject != "mailto:alerts@example.dev" ||
		p.OwnerID != "abcdefghijklmnopqrstuvwxyz234567" {
		t.Errorf("push: %+v", p)
	}
}

func TestPushValidationErrors(t *testing.T) {
	for name, section := range map[string]string{
		"no token":         "vapid_private_key: k",
		"no key":           "token: t",
		"unset variable":   "token: ${PUSH_UNSET_VAR}\n  vapid_private_key: k",
		"bad api_url":      "token: t\n  vapid_private_key: k\n  api_url: restock-radar.dev",
		"bad subject":      "token: t\n  vapid_private_key: k\n  subject: someone@example.com",
		"zero sync":        "token: t\n  vapid_private_key: k\n  sync_interval: 0s",
		"bad group window": "token: t\n  vapid_private_key: k\n  group_window: soon",
		"bad owner_id":     "token: t\n  vapid_private_key: k\n  owner_id: ABCDEFGHIJKLMNOPQRSTUVWXYZ",
		"short owner_id":   "token: t\n  vapid_private_key: k\n  owner_id: abc",
	} {
		if _, err := load(t, "ntfy: {url: \"https://n\", topic: t}\npush:\n  enabled: true\n  "+section+"\n"); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestOffline(t *testing.T) {
	cfg, err := load(t, "offline: true\nitems:\n  - {slug: a}\n")
	if err != nil {
		t.Fatalf("offline without ntfy refused: %v", err)
	}
	if !cfg.Offline {
		t.Error("offline not set")
	}
	for name, yaml := range map[string]string{
		"publish": "offline: true\npublish: {enabled: true, bucket: b}\n",
		"push":    "offline: true\npush: {enabled: true}\n",
	} {
		if _, err := load(t, yaml); err == nil || !strings.Contains(err.Error(), "offline") {
			t.Errorf("%s: offline with it on gave %v, want an error naming offline", name, err)
		}
	}
}
