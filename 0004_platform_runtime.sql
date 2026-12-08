-- Platform runtime: per-server settings, bases, and per-server job state.
ALTER TABLE managed_servers ADD COLUMN adm_dir TEXT;
ALTER TABLE managed_servers ADD COLUMN public_page INTEGER NOT NULL DEFAULT 1;
ALTER TABLE managed_servers ADD COLUMN last_run INTEGER NOT NULL DEFAULT 0;
ALTER TABLE managed_servers ADD COLUMN last_error TEXT;

CREATE TABLE IF NOT EXISTS tenant_server_state (
  server_id TEXT PRIMARY KEY REFERENCES managed_servers(id) ON DELETE CASCADE,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  state_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS tenant_bases (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  server_id TEXT NOT NULL REFERENCES managed_servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  x REAL NOT NULL,
  z REAL NOT NULL,
  radius REAL NOT NULL,
  channel_id TEXT,
  owners_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_tenant_bases_server ON tenant_bases(server_id);
CREATE INDEX IF NOT EXISTS idx_tenant_bases_org ON tenant_bases(organisation_id);
