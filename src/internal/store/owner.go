package store

import (
	"context"
	"fmt"
	"strings"
)

// ownerMigration records the subscriptions the push sender keeps for the owner's watch list (see
// internal/push's KeepOwner): one per watched product and region, with the subscriber service's id for
// it. adopted marks one that was there already, made by the owner in the web app, so it is never
// removed. owner is a fingerprint of the subscriber ID they were made under, so a new ID starts afresh.
const ownerMigration = `CREATE TABLE push_owner_subscriptions (
	region       TEXT NOT NULL,
	product      TEXT NOT NULL,
	subscription TEXT NOT NULL,
	adopted      INTEGER NOT NULL DEFAULT 0,
	owner        TEXT NOT NULL,
	PRIMARY KEY (region, product)
);`

// ownerSettingsMigration records which settings the push sender made each of the owner's subscriptions with
// (see internal/push's ownerSettings), so that a change to them reaches the ones made before it. 0 is the
// first: restocks and price drops.
const ownerSettingsMigration = `ALTER TABLE push_owner_subscriptions ADD COLUMN settings INTEGER NOT NULL DEFAULT 0;`

// WatchedProduct is a product the owner asked for: on the watch list from the config or the web UI,
// not discovered, and resolved by a poll.
type WatchedProduct struct {
	Region  string
	Product string
}

// OwnerSubscription is a subscription the push sender keeps for one of the owner's watched products.
type OwnerSubscription struct {
	WatchedProduct
	// Subscription is the subscriber service's id for it.
	Subscription string
	// Adopted means the owner had made it already; it is left alone when the product goes, and its
	// settings are theirs.
	Adopted bool
	// Settings is which of the push sender's settings it was made with.
	Settings int
}

// WatchedProducts lists the products on the watch list that the owner put there (config or web UI),
// once a poll has resolved them, each region's once.
func (s *Store) WatchedProducts(ctx context.Context) ([]WatchedProduct, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT DISTINCT region, product_id FROM items
		WHERE source IN (?, ?) AND product_id IS NOT NULL AND product_id != ''
		ORDER BY region, product_id`, SourceConfig, SourceUI)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []WatchedProduct
	for rows.Next() {
		var w WatchedProduct
		if err := rows.Scan(&w.Region, &w.Product); err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

// OwnerSubscriptions lists the subscriptions kept for the owner whose ID has the given fingerprint,
// first forgetting any kept for another: those belong to an ID that is no longer configured.
func (s *Store) OwnerSubscriptions(ctx context.Context, owner string) ([]OwnerSubscription, error) {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM push_owner_subscriptions WHERE owner != ?`, owner); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT region, product, subscription, adopted, settings FROM push_owner_subscriptions ORDER BY region, product`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []OwnerSubscription
	for rows.Next() {
		var o OwnerSubscription
		if err := rows.Scan(&o.Region, &o.Product, &o.Subscription, &o.Adopted, &o.Settings); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// RecordOwnerSubscription records a subscription kept for the owner.
func (s *Store) RecordOwnerSubscription(ctx context.Context, owner string, o OwnerSubscription) error {
	if strings.TrimSpace(o.Subscription) == "" {
		return fmt.Errorf("recording the owner's subscription to %s/%s: no subscription id", o.Region, o.Product)
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO push_owner_subscriptions (region, product, subscription, adopted, settings, owner) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (region, product) DO UPDATE SET subscription = excluded.subscription, adopted = excluded.adopted,
			settings = excluded.settings, owner = excluded.owner`,
		o.Region, o.Product, o.Subscription, o.Adopted, o.Settings, owner)
	return err
}

// ForgetOwnerSubscription forgets the subscription kept for a product that is no longer watched.
func (s *Store) ForgetOwnerSubscription(ctx context.Context, p WatchedProduct) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM push_owner_subscriptions WHERE region = ? AND product = ?`, p.Region, p.Product)
	return err
}
