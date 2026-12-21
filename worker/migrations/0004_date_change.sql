-- A subscription can ask to be alerted when the store sets or moves a variant's
-- restock date, or the launch date of one up for pre-order. Off for every
-- subscription made before, as for a new one unless it asks.
ALTER TABLE subscriptions ADD COLUMN date_change INTEGER NOT NULL DEFAULT 0;
