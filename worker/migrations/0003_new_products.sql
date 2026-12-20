-- New-product alerts: a subscriber's alert for every product the radar finds
-- new, in one region or any. One per subscriber. See README.md.

-- region is a region id, or '' for any region.
CREATE TABLE new_products (
  id TEXT PRIMARY KEY,
  sid TEXT NOT NULL UNIQUE REFERENCES subscribers (sid) ON DELETE CASCADE,
  region TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- The feed's kinds are checked, so the table is made again with 'new_products'
-- among them, as 0002_plans.sql did for 'plan': its sequence carried over as
-- it was, and its triggers made again after.
DROP TRIGGER targets_insert;
DROP TRIGGER targets_update;
DROP TRIGGER targets_delete;
DROP TRIGGER subscriptions_insert;
DROP TRIGGER subscriptions_update;
DROP TRIGGER subscriptions_delete;
DROP TRIGGER plans_insert;
DROP TRIGGER plans_update;
DROP TRIGGER plans_delete;
CREATE TABLE changes_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('target', 'subscription', 'plan', 'new_products')),
  key TEXT NOT NULL,
  at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
INSERT INTO changes_new (seq, kind, key, at) SELECT seq, kind, key, at FROM changes;
INSERT INTO sqlite_sequence (name, seq)
  SELECT 'changes_new', COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'changes'), 0)
  WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'changes_new');
UPDATE sqlite_sequence
  SET seq = MAX(seq, COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'changes'), 0))
  WHERE name = 'changes_new';
DROP TABLE changes;
ALTER TABLE changes_new RENAME TO changes;
CREATE INDEX changes_key ON changes (kind, key);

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
CREATE TRIGGER plans_insert AFTER INSERT ON plans
BEGIN INSERT INTO changes (kind, key) VALUES ('plan', NEW.id); END;
CREATE TRIGGER plans_update AFTER UPDATE ON plans
BEGIN INSERT INTO changes (kind, key) VALUES ('plan', NEW.id); END;
CREATE TRIGGER plans_delete AFTER DELETE ON plans
BEGIN INSERT INTO changes (kind, key) VALUES ('plan', OLD.id); END;

CREATE TRIGGER new_products_insert AFTER INSERT ON new_products
BEGIN INSERT INTO changes (kind, key) VALUES ('new_products', NEW.id); END;
CREATE TRIGGER new_products_update AFTER UPDATE ON new_products
BEGIN INSERT INTO changes (kind, key) VALUES ('new_products', NEW.id); END;
CREATE TRIGGER new_products_delete AFTER DELETE ON new_products
BEGIN INSERT INTO changes (kind, key) VALUES ('new_products', OLD.id); END;
