-- AuthenticZ Cloudflare migration foundation.
-- Generic namespaced key/value storage preserves the current Netlify Blobs key model
-- while application handlers are ported and data is imported.
CREATE TABLE IF NOT EXISTS az_kv (
  store TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (store, key)
);
CREATE INDEX IF NOT EXISTS idx_az_kv_store_key ON az_kv(store, key);
CREATE TABLE IF NOT EXISTS az_migration_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  store TEXT NOT NULL,
  imported_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  details TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
