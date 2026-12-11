# Index watched items by product

"Is this product watched?" is asked as
`EXISTS (SELECT 1 FROM items i WHERE i.region = p.region AND i.product_id = p.id)`, once per product, in four places:

- [`Status`](../../src/internal/store/status.go#L154), behind `GET /v1/status` (twice per product: SQLite plans the
  subquery separately for the outer `SUM`s);
- [`TechSpecsDue`](../../src/internal/store/store.go#L1295) and
  [`KnownProducts`](../../src/internal/store/store.go#L1376), each poll cycle;
- [`HotCategories`](../../src/internal/store/hot.go#L38), for the hot pass between cycles.

`items` has only its primary key, `(region, slug)`, so SQLite can narrow each lookup to the region but then scans
every item in it. With about 3,470 products and 3,470 items over 8 regions (300 to 520 items each), that is over a
million row visits for one `Status` call. `EXPLAIN QUERY PLAN` on the live database shows
`SEARCH i USING INDEX sqlite_autoindex_items_1 (region=?)`.

Measured on the live pod with `restock-radar query`, the `Status` coverage query takes about 380 ms longer than the
same query without the `watched` subquery, out of the 1.2 s that `GET /v1/status` takes. On a synthetic copy of the
same shape, adding an index on `items (region, product_id)` took the query from 87 ms to 2.5 ms, and the plan became
`SEARCH i USING COVERING INDEX items_product (region=? AND product_id=?)`.

## Fix

Add a migration to the end of [`migrations`](../../src/internal/store/store.go#L31), like the existing
`variants_product` one:

```sql
CREATE INDEX items_product ON items (region, product_id);
```

## Check

`EXPLAIN QUERY PLAN` of the `Status` query shows `items_product` used with `region=? AND product_id=?`, and
`GET /v1/status` on the live pod is about 0.4 s faster than before.
