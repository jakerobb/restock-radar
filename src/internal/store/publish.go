package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
)

// SpecsSignature identifies everything one product's specs response
// (GET /v1/products/{region}/{slug}/specs) is made from, so a publisher can
// tell the response hasn't changed without making it.
type SpecsSignature struct {
	Region string
	Slug   string
	// Signature changes whenever the product's title or category, its stored
	// specification (products.specs_hash), any of its overrides, or what is
	// derived from them changes. Overrides are compared by content, not only by
	// updated_at, which has one-second resolution.
	Signature string
}

// SpecsSignatures lists every product with the signature of its specs
// response, by region and slug.
func (s *Store) SpecsSignatures(ctx context.Context) ([]SpecsSignature, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT p.region, p.slug, p.id, p.title, p.category, p.specs_hash,
			COALESCE(d.version, 0), COALESCE(d.derived_at, ''),
			COALESCE((
				SELECT group_concat(json_array(o.id, o.action, o.section, o.group_label, o.label, o.kind, o.value, o.note,
					o.source_url, o.reason, o.published_value, o.created_at, o.updated_at, o.created_by, o.updated_by), ',' ORDER BY o.id)
				FROM spec_overrides o WHERE o.region = p.region AND o.slug = p.slug), '')
		FROM products p
		LEFT JOIN product_derived d ON d.region = p.region AND d.product_id = p.id
		ORDER BY p.region, p.slug, p.id`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []SpecsSignature
	for rows.Next() {
		var region, slug, id, title, category, specsHash, derivedAt, overrides string
		var version int
		if err := rows.Scan(&region, &slug, &id, &title, &category, &specsHash, &version, &derivedAt, &overrides); err != nil {
			return nil, err
		}
		h := sha256.New()
		for _, f := range []any{region, slug, id, title, category, specsHash, version, derivedAt, overrides} {
			_, _ = fmt.Fprintf(h, "%q\n", fmt.Sprint(f))
		}
		out = append(out, SpecsSignature{Region: region, Slug: slug, Signature: hex.EncodeToString(h.Sum(nil))})
	}
	return out, rows.Err()
}
