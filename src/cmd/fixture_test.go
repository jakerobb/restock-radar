package main

import (
	"bytes"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fixtureRun(t *testing.T, args ...string) (code int, out, errOut string) {
	t.Helper()
	var o, e bytes.Buffer
	code = runFixture(args, &o, &e)
	return code, o.String(), e.String()
}

func execAll(t *testing.T, path string, stmts ...string) {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			t.Fatalf("%s: %v", s, err)
		}
	}
}

func queryOne(t *testing.T, path, q string) string {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	var s string
	if err := db.QueryRow(q).Scan(&s); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return s
}

// Every table the current schema has must be in fixtureTables, or make
// refuses: this fails when a migration adds one nobody has classified.
func TestFixtureClassifiesEveryTable(t *testing.T) {
	code, out, errOut := fixtureRun(t, "make", newDB(t))
	if code != 0 {
		t.Fatalf("make on a fresh database: code %d: %s", code, errOut)
	}
	if !strings.Contains(out, "PRAGMA user_version = ") {
		t.Errorf("no schema version in:\n%.300s", out)
	}
}

func TestFixtureRefusesUnknownTables(t *testing.T) {
	db := newDB(t)
	execAll(t, db, `CREATE TABLE subscriber_emails (email TEXT)`)
	code, _, errOut := fixtureRun(t, "make", db)
	if code != 1 || !strings.Contains(errOut, "subscriber_emails") {
		t.Errorf("code %d, stderr %q", code, errOut)
	}
}

func TestFixtureMakeAndLoad(t *testing.T) {
	src := newDB(t)
	execAll(t, src,
		`INSERT INTO categories (region, id, first_seen) VALUES ('us', 'cat-a', '2026-01-01T00:00:00Z'), ('jp', 'cat-b', '2026-01-01T00:00:00Z')`,
		`INSERT INTO categories (region, id, first_seen, notice) VALUES ('uk', 'cat-c', '2026-01-01T00:00:00Z', 'line one
line two, it''s quoted')`,
		`INSERT INTO pinned_categories (region, category, pinned_at, pinned_by) VALUES ('us', 'cat-a', '2026-01-02T00:00:00Z', 'jake'), ('uk', 'cat-c', '2026-01-02T00:00:00Z', '')`,
		`INSERT INTO push_targets (id, subscriber, endpoint, p256dh, auth) VALUES ('t1', 's1', 'https://push.example/secret', 'k', 'a')`,
	)

	code, script, errOut := fixtureRun(t, "make", src)
	if code != 0 {
		t.Fatalf("make: code %d: %s", code, errOut)
	}
	if strings.Contains(script, "push.example") || strings.Contains(script, "jake") {
		t.Errorf("private data in the fixture:\n%s", script)
	}
	if strings.Contains(script, "cat-b") {
		t.Error("jp's rows kept; only us and uk should be")
	}
	for i, line := range strings.Split(strings.TrimSuffix(script, "\n"), "\n") {
		if !strings.HasPrefix(line, "--") && !strings.HasSuffix(line, ";") {
			t.Errorf("line %d isn't one whole statement: %q", i+1, line)
		}
	}

	// The same database makes the same script.
	if _, again, _ := fixtureRun(t, "make", src); again != script {
		t.Error("two makes of one database differ")
	}

	scriptPath := filepath.Join(t.TempDir(), "fixture.sql")
	if err := os.WriteFile(scriptPath, []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "loaded.db")
	if code, _, errOut := fixtureRun(t, "load", scriptPath, dest); code != 0 {
		t.Fatalf("load: code %d: %s", code, errOut)
	}
	if got := queryOne(t, dest, `SELECT group_concat(region || ':' || id, ',') FROM (SELECT * FROM categories ORDER BY region)`); got != "uk:cat-c,us:cat-a" {
		t.Errorf("categories = %q", got)
	}
	if got := queryOne(t, dest, `SELECT notice FROM categories WHERE id = 'cat-c'`); got != "line one\nline two, it's quoted" {
		t.Errorf("notice = %q", got)
	}
	if got := queryOne(t, dest, `SELECT group_concat(pinned_by, ',') FROM (SELECT pinned_by FROM pinned_categories ORDER BY region DESC)`); got != "fixture," {
		t.Errorf("pinned_by = %q, want the name replaced and the empty one left", got)
	}
	if got := queryOne(t, dest, `SELECT COUNT(*) FROM push_targets`); got != "0" {
		t.Errorf("%s push targets loaded", got)
	}

	// load won't overwrite.
	if code, _, _ := fixtureRun(t, "load", scriptPath, dest); code != 1 {
		t.Errorf("load over an existing database: code %d", code)
	}
}

func TestFixtureAllRegions(t *testing.T) {
	src := newDB(t)
	execAll(t, src, `INSERT INTO categories (region, id, first_seen) VALUES ('jp', 'cat-b', '2026-01-01T00:00:00Z')`)
	_, script, _ := fixtureRun(t, "make", "--regions", "", src)
	if !strings.Contains(script, "cat-b") {
		t.Error(`--regions "" dropped jp`)
	}
	_, script, _ = fixtureRun(t, "make", "--regions=jp", src)
	if !strings.Contains(script, "cat-b") {
		t.Error(`--regions=jp dropped jp`)
	}
}

// A directory means its newest backup; --out writes a file instead of stdout.
func TestFixtureFromBackupDirToFile(t *testing.T) {
	dir := t.TempDir()
	older, newer := filepath.Join(dir, "restock-radar-20260101-000000.db"), filepath.Join(dir, "restock-radar-20260102-000000.db")
	for path, id := range map[string]string{older: "old-cat", newer: "new-cat"} {
		src := newDB(t)
		execAll(t, src, `INSERT INTO categories (region, id, first_seen) VALUES ('us', '`+id+`', '2026-01-01T00:00:00Z')`)
		data, err := os.ReadFile(src)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	out := filepath.Join(t.TempDir(), "fixture.sql")
	code, stdout, errOut := fixtureRun(t, "make", "--out", out, dir)
	if code != 0 || stdout != "" {
		t.Fatalf("code %d, stdout %q, stderr %q", code, stdout, errOut)
	}
	got, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(got), "new-cat") || strings.Contains(string(got), "old-cat") {
		t.Errorf("not made from the newest backup:\n%.400s", got)
	}
	if !strings.Contains(string(got), "from restock-radar-20260102-000000.db") {
		t.Errorf("header doesn't name the backup:\n%.200s", got)
	}

	if code, _, _ := fixtureRun(t, "make", t.TempDir()); code != 1 {
		t.Errorf("an empty directory: code %d", code)
	}
}
