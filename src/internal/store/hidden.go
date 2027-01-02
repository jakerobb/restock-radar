package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/jakerobb/restock-radar/internal/unistore"
)

// Products a region sells that none of its category pages list, because their
// category has no page there at all. Nothing but the product's own page says it
// exists, so the poller asks for the pages worth trying, a few at a time (see
// its searchHidden). The store also takes products off those pages on purpose,
// with a tag (unistore.UnlistedTag); nearly all are discontinued, and we leave
// them alone.

// hiddenMigration keeps what the search has tried. In hidden_checks, linked is
// whether the region's home page links to the product, checked_at when its page
// was last asked for (empty for never), and seen_at when the page was first
// found to have a product we left alone. A region has a baseline once every page worth trying has been asked for. The index is for
// HiddenDue, which looks up thousands of slugs.
const hiddenMigration = `CREATE TABLE hidden_checks (
	region     TEXT NOT NULL,
	slug       TEXT NOT NULL,
	linked     INTEGER NOT NULL DEFAULT 0,
	checked_at TEXT NOT NULL DEFAULT '',
	seen_at    TEXT NOT NULL DEFAULT '',
	PRIMARY KEY (region, slug)
);
CREATE TABLE hidden_baselines (
	region TEXT PRIMARY KEY,
	at     TEXT NOT NULL
);
CREATE INDEX products_slug ON products (region, slug);`

// unlistedMigration forgets the hidden products tracked while the search still
// took those the store keeps off a region's category pages on purpose: their
// state and events, but not their variants' numbers, which are never reused. One
// somebody has an alert for in that region stays. Products the search left alone
// are due another look, since being sold out is no longer a reason to.
// unistore.UnlistedTag is spelled out because a migration mustn't change.
const unlistedMigration = `CREATE TEMP TABLE unlisted AS
	SELECT p.region, p.id FROM products p JOIN items i ON i.region = p.region AND i.product_id = p.id
	WHERE i.source = 'hidden' AND instr(p.tags, '"exclude-from-store-grid:' || p.region || '"') > 0
		AND NOT EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.product = p.id AND s.region = p.region)
		AND NOT EXISTS (SELECT 1 FROM push_plan_lines l WHERE l.product = p.id AND l.region = p.region);
DELETE FROM events WHERE (region, product_id) IN (SELECT region, id FROM unlisted);
DELETE FROM variants WHERE (region, product_id) IN (SELECT region, id FROM unlisted);
DELETE FROM items WHERE (region, product_id) IN (SELECT region, id FROM unlisted);
DELETE FROM products WHERE (region, id) IN (SELECT region, id FROM unlisted);
DROP TABLE unlisted;
UPDATE hidden_checks SET checked_at = '' WHERE seen_at <> '';`

// HiddenCandidate is a product a region may sell without listing it.
type HiddenCandidate struct {
	Region, Slug string
	// Linked is whether the region's home page links to it.
	Linked bool
	// Checked is whether its page has been asked for before, and Seen whether
	// that found a product.
	Checked, Seen bool
}

// SetHomeLinks makes slugs the products region's home page links to. One it
// didn't link to before is due a check, whenever its last one was.
func (s *Store) SetHomeLinks(ctx context.Context, region string, slugs []string) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			UPDATE hidden_checks SET linked = 0
			WHERE region = ? AND linked = 1 AND slug NOT IN (SELECT value FROM json_each(?))`, region, jsonArray(slugs)); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO hidden_checks (region, slug, linked) SELECT ?, value, 1 FROM json_each(?) WHERE true
			ON CONFLICT (region, slug) DO UPDATE SET linked = 1, checked_at = '' WHERE linked = 0`, region, jsonArray(slugs))
		return err
	})
}

// HiddenDue lists the products to look for in regions: those a home page links
// to and those the store has in any other region, less those we have a record of
// in the region already and those tagged as unlisted there, that haven't been
// checked since olderThan. A product carries the same tags in every region, so
// those needn't be asked for; one only a home page tells us of must be, to see
// its tags. Those never checked come first, linked ones before the rest, then the stalest.
func (s *Store) HiddenDue(ctx context.Context, regions []string, olderThan time.Time) ([]HiddenCandidate, error) {
	rows, err := s.db.QueryContext(ctx, `
		WITH regions AS (SELECT value AS region FROM json_each(?)),
		wanted AS (
			SELECT r.region, p.slug FROM regions r CROSS JOIN (SELECT DISTINCT slug, tags FROM products WHERE dropped_at = '') p
			WHERE instr(p.tags, '"' || ? || r.region || '"') = 0
			UNION
			SELECT region, slug FROM hidden_checks WHERE linked = 1 AND region IN (SELECT region FROM regions)
		)
		SELECT w.region, w.slug, COALESCE(h.linked, 0), COALESCE(h.checked_at, '') <> '', COALESCE(h.seen_at, '') <> ''
		FROM wanted w
		LEFT JOIN hidden_checks h ON h.region = w.region AND h.slug = w.slug
		WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.region = w.region AND p.slug = w.slug)
			AND COALESCE(h.checked_at, '') < ?
		ORDER BY COALESCE(h.checked_at, '') <> '', COALESCE(h.linked, 0) DESC, h.checked_at, w.slug, w.region`,
		jsonArray(regions), unistore.UnlistedTag, ts(olderThan))
	if err != nil {
		return nil, fmt.Errorf("listing products to look for: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []HiddenCandidate
	for rows.Next() {
		var c HiddenCandidate
		if err := rows.Scan(&c.Region, &c.Slug, &c.Linked, &c.Checked, &c.Seen); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// RecordHiddenCheck records that a product's page was asked for, and whether it
// had a product.
func (s *Store) RecordHiddenCheck(ctx context.Context, region, slug string, seen bool, now time.Time) error {
	seenAt := ""
	if seen {
		seenAt = ts(now)
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO hidden_checks (region, slug, checked_at, seen_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (region, slug) DO UPDATE SET checked_at = excluded.checked_at,
			seen_at = CASE WHEN hidden_checks.seen_at = '' THEN excluded.seen_at ELSE hidden_checks.seen_at END`,
		region, slug, ts(now), seenAt)
	return err
}

// HiddenBaselined reports whether everything worth trying in the region has
// been looked for once, so that what turns up since is new to the store.
func (s *Store) HiddenBaselined(ctx context.Context, region string) (bool, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM hidden_baselines WHERE region = ?`, region).Scan(&n)
	return n > 0, err
}

// SetHiddenBaseline records that the region has been looked through once.
func (s *Store) SetHiddenBaseline(ctx context.Context, region string, now time.Time) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO hidden_baselines (region, at) VALUES (?, ?) ON CONFLICT DO NOTHING`, region, ts(now))
	return err
}

// MarkListed records that a category page in region lists the products ids, so
// any that were hidden needn't be read one by one any more.
func (s *Store) MarkListed(ctx context.Context, region string, ids []string) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE items SET source = ? WHERE region = ? AND source = ? AND product_id IN (SELECT value FROM json_each(?))`,
		SourceDiscovered, region, SourceHidden, jsonArray(ids))
	return err
}
