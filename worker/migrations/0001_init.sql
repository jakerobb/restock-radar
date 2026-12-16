-- The subscriber service's schema. See README.md for what each table is for.
-- Times are Unix seconds.

-- A subscriber is an anonymous ID. Only its SHA-256 is stored (id_hash). sid is
-- the subscriber's own key, random and stable: rotating the ID changes id_hash
-- only, and the home server, which groups alerts by subscriber, only ever sees
-- sid.
CREATE TABLE subscribers (
  sid TEXT PRIMARY KEY,
  id_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
) STRICT;

-- Where alerts go: a web push subscription. A push endpoint belongs to one
-- subscriber at a time.
CREATE TABLE targets (
  id TEXT PRIMARY KEY,
  sid TEXT NOT NULL REFERENCES subscribers (sid) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('webpush')),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX targets_sid ON targets (sid);

-- What a subscriber is alerted about: a product (every variant) or one variant
-- (by SKU), in one region or any. '' means every variant, or any region, so
-- that the UNIQUE constraint holds (NULLs would all be distinct).
CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  sid TEXT NOT NULL REFERENCES subscribers (sid) ON DELETE CASCADE,
  product TEXT NOT NULL,
  sku TEXT NOT NULL,
  region TEXT NOT NULL,
  restock INTEGER NOT NULL,
  price_drop INTEGER NOT NULL,
  price_drop_percent REAL,
  price_below INTEGER,
  sold_out INTEGER NOT NULL,
  other_status INTEGER NOT NULL,
  price_increase INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (sid, product, sku, region)
) STRICT;

-- The change feed the home server pulls. Triggers add a row for every insert,
-- update and delete of a target or subscription, cascaded deletes included, so
-- nothing can change without the feed knowing. The feed serves each changed
-- row's current state (or its deletion) under its latest seq.
CREATE TABLE changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('target', 'subscription')),
  key TEXT NOT NULL,
  at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX changes_key ON changes (kind, key);

-- Deletions are only kept for a while (see maintenance.ts). A reader whose
-- position is below floor may have missed one, so it must start again from 0.
CREATE TABLE feed_floor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seq INTEGER NOT NULL
) STRICT;
INSERT INTO feed_floor (id, seq) VALUES (1, 0);

CREATE TRIGGER targets_insert AFTER INSERT ON targets
BEGIN INSERT INTO changes (kind, key) VALUES ('target', NEW.id); END;
CREATE TRIGGER targets_update AFTER UPDATE ON targets
BEGIN INSERT INTO changes (kind, key) VALUES ('target', NEW.id); END;
CREATE TRIGGER targets_delete AFTER DELETE ON targets
BEGIN INSERT INTO changes (kind, key) VALUES ('target', OLD.id); END;

CREATE TRIGGER subscriptions_insert AFTER INSERT ON subscriptions
BEGIN INSERT INTO changes (kind, key) VALUES ('subscription', NEW.id); END;
CREATE TRIGGER subscriptions_update AFTER UPDATE ON subscriptions
BEGIN INSERT INTO changes (kind, key) VALUES ('subscription', NEW.id); END;
CREATE TRIGGER subscriptions_delete AFTER DELETE ON subscriptions
BEGIN INSERT INTO changes (kind, key) VALUES ('subscription', OLD.id); END;

-- Registrations per client IP per hour, for the rate limit. ip_key is an HMAC
-- of the address, not the address; rows go after two hours.
CREATE TABLE registrations (
  ip_key TEXT NOT NULL,
  hour INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (ip_key, hour)
) STRICT, WITHOUT ROWID;
