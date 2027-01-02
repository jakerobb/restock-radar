package main

import (
	"bufio"
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/jakerobb/restock-radar/internal/dbcopy"
	"github.com/jakerobb/restock-radar/internal/store"
	"github.com/jakerobb/restock-radar/internal/util"
)

const fixtureUsage = `usage: restock-radar fixture make [--regions us,uk] [--out fixture.sql] BACKUP
       restock-radar fixture load FIXTURE.sql NEW.db

make turns a copy of the database (a nightly backup) into the end-to-end
tests' fixture: a SQL script with one statement per line, in a stable order,
so a newer backup's fixture differs from the last one's only where the data
does. Only the given regions are kept (all of them with --regions ""). The
public subscribers' data (every push_ table) is left out, and the names of
whoever edited specs are replaced, so the fixture holds nothing the public site
doesn't already show. The backup itself is only read. BACKUP is a database
file, or a directory of backups (backup_dir), meaning the newest. The fixture
goes to standard output, or to --out's file.

load writes the script into a new database and opens it as the server would,
so one made by older code is migrated.
`

// fixtureActor replaces every name in the columns fixtureActors lists.
const fixtureActor = "fixture"

// fixtureTables says what make does with each table: keep its rows (less the
// regions not kept, for a table with a region column) or empty it. A table
// missing from here fails make, so a new table can't reach the fixture, which
// is public, before someone has decided whether its rows may.
var fixtureTables = map[string]bool{
	"categories":            true,
	"category_baselines":    true,
	"collection_baselines":  true,
	"events":                true,
	"fetch_skips":           true,
	"item_failures":         true,
	"hidden_baselines":      true,
	"hidden_checks":         true,
	"items":                 true,
	"linked_products":       true,
	"pinned_categories":     true,
	"poller_state":          true,
	"product_derived":       true,
	"product_metrics":       true,
	"product_poe_budget":    true,
	"product_ports":         true,
	"product_power":         true,
	"product_radios":        true,
	"product_specs":         true,
	"products":              true,
	"spec_override_history": true,
	"spec_overrides":        true,
	"specs_not_expected":    true,
	"sqlite_sequence":       true,
	"storefronts":           true,
	"unknown_statuses":      true,
	"variant_gaps":          true,
	"variant_numbers":       true,
	"variants":              true,

	// Public subscribers: their devices' push addresses and keys, what they
	// follow, their plans and their alerts.
	"push_dropped_subscriptions": false,
	"push_held":                  false,
	"push_new_products":          false,
	"push_outbox":                false,
	"push_owner_subscriptions":   false,
	"push_plan_lines":            false,
	"push_plans":                 false,
	"push_reports":               false,
	"push_state":                 false,
	"push_subscriptions":         false,
	"push_targets":               false,
}

// fixtureActors are the columns that name a person (the identity the
// authenticating proxy gave, or "open").
var fixtureActors = [][2]string{
	{"spec_overrides", "created_by"},
	{"spec_overrides", "updated_by"},
	{"specs_not_expected", "created_by"},
	{"spec_override_history", "actor"},
	{"pinned_categories", "pinned_by"},
}

// runFixture is the "fixture" subcommand. It returns the process exit code.
func runFixture(args []string, stdout, stderr io.Writer) int {
	usage := func() int { _, _ = fmt.Fprint(stderr, fixtureUsage); return 2 }
	if len(args) == 0 {
		return usage()
	}
	ctx := context.Background()
	switch args[0] {
	case "make":
		fs := flag.NewFlagSet("fixture make", flag.ContinueOnError)
		fs.SetOutput(stderr)
		fs.Usage = func() { _, _ = fmt.Fprint(stderr, fixtureUsage) }
		regionList := fs.String("regions", "us,uk", "the regions to keep, comma-separated; empty for all")
		out := fs.String("out", "", "write the fixture to this file instead of standard output")
		if err := fs.Parse(args[1:]); err != nil {
			if err == flag.ErrHelp {
				return 0
			}
			return 2
		}
		if fs.NArg() != 1 {
			return usage()
		}
		var regions []string
		for _, r := range strings.Split(*regionList, ",") {
			if r = strings.TrimSpace(r); r != "" {
				regions = append(regions, r)
			}
		}
		if err := makeFixtureTo(ctx, fs.Arg(0), regions, *out, stdout); err != nil {
			_, _ = fmt.Fprintln(stderr, "fixture make:", err)
			return 1
		}
	case "load":
		if len(args) != 3 {
			return usage()
		}
		if err := loadFixture(ctx, args[1], args[2]); err != nil {
			_, _ = fmt.Fprintln(stderr, "fixture load:", err)
			return 1
		}
	case "-h", "--help", "help":
		_, _ = fmt.Fprint(stdout, fixtureUsage)
	default:
		return usage()
	}
	return 0
}

// makeFixtureTo makes the fixture from src, a database or a directory of
// backups (the newest is used), and writes it to the file out, or to stdout
// when out is empty. A file is written whole or not at all.
func makeFixtureTo(ctx context.Context, src string, regions []string, out string, stdout io.Writer) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if info.IsDir() {
		if src, err = dbcopy.Newest(src); err != nil {
			return err
		}
	}
	if out == "" {
		return makeFixture(ctx, src, regions, stdout)
	}
	f, err := os.CreateTemp(filepath.Dir(out), ".fixture-*.sql")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(f.Name()) }()
	w := bufio.NewWriter(f)
	err = makeFixture(ctx, src, regions, w)
	if err == nil {
		err = w.Flush()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), out)
}

// makeFixture writes the fixture made from the database at src to w.
func makeFixture(ctx context.Context, src string, regions []string, w io.Writer) error {
	if _, err := os.Stat(src); err != nil {
		return err
	}
	tmpDir, err := os.MkdirTemp("", "restock-radar-fixture-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	// A private copy to scrub: VACUUM INTO reads src without writing to it.
	// immutable: a backup never changes once written, and it may be on a
	// read-only share where SQLite couldn't take a lock.
	in, err := sql.Open("sqlite", "file:"+src+"?mode=ro&immutable=1")
	if err != nil {
		return err
	}
	copyPath := filepath.Join(tmpDir, "copy.db")
	_, err = in.ExecContext(ctx, `VACUUM INTO ?`, copyPath)
	util.CloseCleanly(in)
	if err != nil {
		return fmt.Errorf("copying %s: %w", src, err)
	}

	db, err := sql.Open("sqlite", "file:"+copyPath)
	if err != nil {
		return err
	}
	defer util.CloseCleanly(db)
	db.SetMaxOpenConns(1)

	if err := scrubFixture(ctx, db, regions); err != nil {
		return err
	}
	return dumpFixture(ctx, db, filepath.Base(src), w)
}

// scrubFixture empties and trims the copy's tables as fixtureTables says, and
// replaces the names in fixtureActors.
func scrubFixture(ctx context.Context, db *sql.DB, regions []string) error {
	tables, err := queryStrings(ctx, db, `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
	if err != nil {
		return err
	}
	var unknown []string
	for _, t := range tables {
		if _, ok := fixtureTables[t]; !ok {
			unknown = append(unknown, t)
		}
	}
	if len(unknown) > 0 {
		return fmt.Errorf("tables not in fixtureTables (src/cmd/fixture.go), which says whether their rows may be published: %s",
			strings.Join(unknown, ", "))
	}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	for _, t := range tables {
		if !fixtureTables[t] {
			if _, err := tx.ExecContext(ctx, `DELETE FROM `+quoteIdent(t)); err != nil {
				return fmt.Errorf("emptying %s: %w", t, err)
			}
			continue
		}
		if len(regions) == 0 {
			continue
		}
		var hasRegion bool
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) > 0 FROM pragma_table_info(?) WHERE name = 'region'`, t).Scan(&hasRegion); err != nil {
			return err
		}
		if !hasRegion {
			continue
		}
		marks := strings.TrimSuffix(strings.Repeat("?,", len(regions)), ",")
		args := make([]any, len(regions))
		for i, r := range regions {
			args[i] = r
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM `+quoteIdent(t)+` WHERE region NOT IN (`+marks+`)`, args...); err != nil {
			return fmt.Errorf("trimming %s: %w", t, err)
		}
	}

	for _, tc := range fixtureActors {
		q := fmt.Sprintf(`UPDATE %s SET %s = ? WHERE %[2]s <> ''`, quoteIdent(tc[0]), quoteIdent(tc[1]))
		if _, err := tx.ExecContext(ctx, q, fixtureActor); err != nil {
			return fmt.Errorf("replacing %s.%s: %w", tc[0], tc[1], err)
		}
	}
	// The history keeps each override as it was, names and all.
	for _, col := range []string{"before", "after"} {
		q := fmt.Sprintf(`UPDATE spec_override_history SET %[1]s = json_set(%[1]s,
			'$.created_by', CASE WHEN json_extract(%[1]s, '$.created_by') <> '' THEN ? ELSE json_extract(%[1]s, '$.created_by') END,
			'$.updated_by', CASE WHEN json_extract(%[1]s, '$.updated_by') <> '' THEN ? ELSE json_extract(%[1]s, '$.updated_by') END)
			WHERE json_valid(%[1]s) AND (json_type(%[1]s, '$.created_by') IS NOT NULL OR json_type(%[1]s, '$.updated_by') IS NOT NULL)`, col)
		if _, err := tx.ExecContext(ctx, q, fixtureActor, fixtureActor); err != nil {
			return fmt.Errorf("replacing names in spec_override_history.%s: %w", col, err)
		}
	}
	return tx.Commit()
}

// dumpFixture writes db as a SQL script: the schema version, the tables, their
// rows (one INSERT a line, in primary key order), then the indexes.
func dumpFixture(ctx context.Context, db *sql.DB, source string, w io.Writer) error {
	var version int
	if err := db.QueryRowContext(ctx, `PRAGMA user_version`).Scan(&version); err != nil {
		return err
	}
	out := &errWriter{w: w}
	out.printf("-- The end-to-end tests' database, made by `restock-radar fixture make` from %s.\n", source)
	out.printf("-- Generated: remake it rather than editing it. See e2e/README.md.\n")
	out.printf("PRAGMA user_version = %d;\n", version)

	rows, err := db.QueryContext(ctx, `SELECT type, name, sql FROM sqlite_master
		WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\_%' ESCAPE '\'
		ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, name`)
	if err != nil {
		return err
	}
	type object struct{ typ, name, sql string }
	var objects []object
	for rows.Next() {
		var o object
		if err := rows.Scan(&o.typ, &o.name, &o.sql); err != nil {
			_ = rows.Close()
			return err
		}
		objects = append(objects, o)
	}
	if err := rows.Close(); err != nil {
		return err
	}

	var tables []string
	for _, o := range objects {
		if o.typ == "table" {
			out.printf("%s;\n", ddlLine(o.sql))
			tables = append(tables, o.name)
		}
	}
	sort.Strings(tables)
	for _, t := range tables {
		if err := dumpRows(ctx, db, t, out); err != nil {
			return fmt.Errorf("dumping %s: %w", t, err)
		}
	}
	// AUTOINCREMENT's counters, last: the inserts above have already set them
	// to the highest id, and these may be higher (rows since deleted).
	var hasSequence bool
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*) > 0 FROM sqlite_master WHERE name = 'sqlite_sequence'`).Scan(&hasSequence); err != nil {
		return err
	}
	if hasSequence {
		out.printf("DELETE FROM sqlite_sequence;\n")
		if err := dumpRows(ctx, db, "sqlite_sequence", out); err != nil {
			return fmt.Errorf("dumping sqlite_sequence: %w", err)
		}
	}
	for _, o := range objects {
		if o.typ != "table" {
			out.printf("%s;\n", ddlLine(o.sql))
		}
	}
	return out.err
}

// dumpRows writes one INSERT for each of table's rows, ordered by its primary
// key (then rowid), so the order doesn't depend on when rows were written.
func dumpRows(ctx context.Context, db *sql.DB, table string, out *errWriter) error {
	cols, err := queryStrings(ctx, db, `SELECT name FROM pragma_table_info(?) ORDER BY cid`, table)
	if err != nil {
		return err
	}
	if len(cols) == 0 {
		return nil // sqlite_sequence, when no table uses AUTOINCREMENT
	}
	pk, err := queryStrings(ctx, db, `SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk`, table)
	if err != nil {
		return err
	}
	order := make([]string, 0, len(pk)+1)
	for _, c := range pk {
		order = append(order, quoteIdent(c))
	}
	if table == "sqlite_sequence" {
		order = append(order, "name") // it has no rowid order worth keeping
	} else {
		order = append(order, "rowid")
	}
	quoted := make([]string, len(cols))
	for i, c := range cols {
		quoted[i] = "quote(" + quoteIdent(c) + ")"
	}
	// quote() gives each value as a SQL literal, as the sqlite3 shell's .dump does.
	q := fmt.Sprintf(`SELECT 'INSERT INTO %s VALUES(' || %s || ');' FROM %s ORDER BY %s`,
		strings.ReplaceAll(quoteIdent(table), "'", "''"), strings.Join(quoted, " || ',' || "),
		quoteIdent(table), strings.Join(order, ", "))
	rows, err := db.QueryContext(ctx, q)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			return err
		}
		out.printf("%s\n", oneLine(line))
	}
	return rows.Err()
}

// ddlLine puts a CREATE statement on one line.
func ddlLine(s string) string {
	return strings.TrimSpace(ddlBreaks.ReplaceAllString(s, " "))
}

var ddlBreaks = regexp.MustCompile(`[ \t]*\r?\n\s*`)

// oneLine keeps a statement on one line: a line break can only be inside a
// string literal, where it becomes the literal's concatenation with char(10).
func oneLine(s string) string {
	s = strings.ReplaceAll(s, "\r", "'||char(13)||'")
	return strings.ReplaceAll(s, "\n", "'||char(10)||'")
}

// loadFixture writes the script at src into a new database at dest, then
// opens it with the store, which migrates it to the current schema.
func loadFixture(ctx context.Context, src, dest string) error {
	script, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if _, err := os.Stat(dest); err == nil {
		return fmt.Errorf("%s already exists", dest)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	db, err := sql.Open("sqlite", "file:"+dest)
	if err != nil {
		return err
	}
	db.SetMaxOpenConns(1)
	tx, err := db.BeginTx(ctx, nil)
	if err == nil {
		if _, err = tx.ExecContext(ctx, string(script)); err != nil {
			_ = tx.Rollback()
		} else {
			err = tx.Commit()
		}
	}
	util.CloseCleanly(db)
	if err != nil {
		_ = os.Remove(dest)
		return fmt.Errorf("loading %s: %w", src, err)
	}
	st, err := store.Open(dest)
	if err != nil {
		return err
	}
	return st.Close()
}

func queryStrings(ctx context.Context, db *sql.DB, q string, args ...any) ([]string, error) {
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func quoteIdent(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }

// errWriter keeps the first write error, so a dump checks once at the end.
type errWriter struct {
	w   io.Writer
	err error
}

func (e *errWriter) printf(format string, args ...any) {
	if e.err == nil {
		_, e.err = fmt.Fprintf(e.w, format, args...)
	}
}
