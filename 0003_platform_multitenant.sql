-- AuthenticZ public platform: multi-tenant foundation.
-- Existing V28 key/value data is deliberately left untouched in az_kv.
-- Every customer-owned row is scoped by organisation_id; application code must
-- derive that scope from the authenticated session, never from request input.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS organisations (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','pending')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS organisation_members (
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','moderator','viewer')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (organisation_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_org_members_user ON organisation_members(user_id);

CREATE TABLE IF NOT EXISTS managed_servers (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'xbox' CHECK (platform IN ('xbox','playstation','pc')),
  provider TEXT NOT NULL DEFAULT 'nitrado',
  provider_service_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','connected','error','disabled')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (organisation_id, provider, provider_service_id)
);
CREATE INDEX IF NOT EXISTS idx_managed_servers_org ON managed_servers(organisation_id);

CREATE TABLE IF NOT EXISTS server_credentials (
  server_id TEXT PRIMARY KEY REFERENCES managed_servers(id) ON DELETE CASCADE,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  encrypted_secret TEXT NOT NULL,
  key_version TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  rotated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_server_credentials_org ON server_credentials(organisation_id);

CREATE TABLE IF NOT EXISTS discord_guild_connections (
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  connected_by_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','error')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (organisation_id, guild_id),
  UNIQUE (guild_id)
);

CREATE TABLE IF NOT EXISTS discord_channel_routes (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  feature TEXT NOT NULL CHECK (feature IN ('killfeed','hitfeed','online','heatmap','factions','bounties','trader','base_alerts','server_status','announcements')),
  channel_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (organisation_id, guild_id, feature)
);
CREATE INDEX IF NOT EXISTS idx_discord_routes_org ON discord_channel_routes(organisation_id);

CREATE TABLE IF NOT EXISTS organisation_branding (
  organisation_id TEXT PRIMARY KEY REFERENCES organisations(id) ON DELETE CASCADE,
  brand_name TEXT,
  logo_object_key TEXT,
  accent_colour TEXT NOT NULL DEFAULT '#D97706',
  background_style TEXT NOT NULL DEFAULT 'dark',
  custom_domain TEXT UNIQUE,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS platform_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organisation_id TEXT REFERENCES organisations(id) ON DELETE SET NULL,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  outcome TEXT NOT NULL DEFAULT 'success',
  metadata_json TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_audit_org_created ON platform_audit_log(organisation_id, created_at);

CREATE TABLE IF NOT EXISTS platform_jobs (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  server_id TEXT REFERENCES managed_servers(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
  run_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_jobs_due ON platform_jobs(status, run_at);
CREATE INDEX IF NOT EXISTS idx_jobs_org ON platform_jobs(organisation_id, created_at);
