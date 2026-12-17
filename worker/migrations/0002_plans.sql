-- Plan watches: a subscriber's alerts for a whole plan. See README.md.

-- key is the device's own id for the plan, so the device can find the watch
-- for a plan it has, and one per plan. lines is a JSON array of
-- { product, sku, region, qty }: what is still to buy, owned units left out.
CREATE TABLE plans (
  id TEXT PRIMARY KEY,
  sid TEXT NOT NULL REFERENCES subscribers (sid) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  lines TEXT NOT NULL,
  buyable INTEGER NOT NULL,
  line_back INTEGER NOT NULL,
  line_price_drop INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (sid, key)
) STRICT;

-- The feed's kinds are checked, so the table is made again with 'plan' among
-- them. Its sequence is carried over as it was, not from the highest seq
-- left: the home server's position may be past rows maintenance deleted, and
-- a seq it has seen must never be handed out again. The triggers that write
-- to it are made again after, since renaming a table checks every trigger.
DROP TRIGGER targets_insert;
DROP TRIGGER targets_update;
DROP TRIGGER targets_delete;
DROP TRIGGER subscriptions_insert;
DROP TRIGGER subscriptions_update;
DROP TRIGGER subscriptions_delete;
CREATE TABLE changes_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('target', 'subscription', 'plan')),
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
