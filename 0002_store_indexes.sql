-- Revision token supports optimistic read-modify-write compatibility.
ALTER TABLE az_kv ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_az_kv_store_updated ON az_kv(store, updated_at);
