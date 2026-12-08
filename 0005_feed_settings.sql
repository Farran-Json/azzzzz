-- Per-organisation feed behaviour. Channels and on/off live in discord_channel_routes (0003);
-- this adds HOW each feed posts. No row = defaults (killfeed/hitfeed immediate, online refresh 1 min).
CREATE TABLE IF NOT EXISTS feed_settings (
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  feature TEXT NOT NULL CHECK (feature IN ('killfeed','hitfeed','online')),
  mode TEXT NOT NULL DEFAULT 'immediate' CHECK (mode IN ('immediate','grouped')),
  interval_minutes INTEGER NOT NULL DEFAULT 1 CHECK (interval_minutes BETWEEN 1 AND 60),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (organisation_id, feature)
);
