-- DashDeluxe initial schema and seed data. Wrapped in a transaction by the runner;
-- PRAGMA user_version is transactional, so it lands with the schema or not at all.

CREATE TABLE tabs (
  id         INTEGER PRIMARY KEY,
  label      TEXT    NOT NULL CHECK (label <> ''),
  rank       INTEGER NOT NULL CHECK (rank >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_tabs_rank ON tabs (rank);

CREATE TABLE servers (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (name <> '')
);

CREATE TABLE icon_assets (
  id         INTEGER PRIMARY KEY,
  filename   TEXT    NOT NULL UNIQUE,
  mime_type  TEXT    NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
  byte_size  INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 524288),
  created_at INTEGER NOT NULL
);

-- Table constraints follow every column definition: SQLite rejects a CHECK placed
-- between columns, so the two rules below sit after the last column.
CREATE TABLE tiles (
  id             INTEGER PRIMARY KEY,
  tab_id         INTEGER NOT NULL REFERENCES tabs (id) ON DELETE CASCADE,
  server_id      INTEGER          REFERENCES servers (id) ON DELETE SET NULL,
  label          TEXT    NOT NULL CHECK (label <> ''),
  -- Tagged union: v1 supports only 'link'. Later kinds widen the checks below and
  -- add their own columns; existing rows keep satisfying them.
  action_kind    TEXT    NOT NULL DEFAULT 'link' CHECK (action_kind IN ('link')),
  url            TEXT,
  icon           TEXT    CHECK (icon IS NULL OR icon <> ''),
  icon_asset_id  INTEGER REFERENCES icon_assets (id) ON DELETE SET NULL,
  rank           INTEGER NOT NULL CHECK (rank >= 0),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  -- A link tile must carry a URL, written as an implication so adding a kind widens
  -- this clause instead of invalidating rows.
  CHECK (action_kind <> 'link' OR (url IS NOT NULL AND url <> '')),
  -- Exactly one icon source: a bundled-set name or an uploaded asset.
  CHECK (
       (icon IS NOT NULL AND icon_asset_id IS NULL)
    OR (icon IS NULL     AND icon_asset_id IS NOT NULL)
  )
);

CREATE INDEX idx_tiles_tab_rank ON tiles (tab_id, rank);
CREATE INDEX idx_tiles_server   ON tiles (server_id);

CREATE TABLE tile_status (
  tile_id      INTEGER PRIMARY KEY REFERENCES tiles (id) ON DELETE CASCADE,
  state        TEXT    NOT NULL CHECK (state IN ('up', 'down', 'unknown')),
  probe        TEXT    NOT NULL DEFAULT 'host' CHECK (probe IN ('host', 'agent')),
  status_code  INTEGER,
  latency_ms   INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  detail       TEXT,
  checked_at   INTEGER NOT NULL
);

CREATE TABLE admin_auth (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash TEXT NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE sessions (
  id         INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX idx_sessions_expires ON sessions (expires_at);

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE audit_log (
  id        INTEGER PRIMARY KEY,
  ts        INTEGER NOT NULL,
  action    TEXT NOT NULL CHECK (action <> ''),
  entity    TEXT,
  entity_id INTEGER,
  detail    TEXT
);

-- Seed data: the UI is never empty on first run. No password is seeded; a first-run
-- setup flow creates admin_auth with the owner's chosen password.
INSERT INTO settings (key, value, updated_at) VALUES
  ('app_name',   'DashDeluxe',    CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('admin_path', '/panel',        CAST(strftime('%s', 'now') AS INTEGER) * 1000);

INSERT INTO tabs (label, rank, created_at, updated_at) VALUES
  ('Quick access',   0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('Infrastructure', 1, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);

INSERT INTO servers (name) VALUES ('nas'), ('hypervisor');

INSERT INTO tiles (tab_id, label, icon, url, server_id, rank, created_at, updated_at) VALUES
  (1, 'Example: local dashboard', 'mdi-view-dashboard',    'http://localhost:8080',     NULL, 0, CAST(strftime('%s','now') AS INTEGER)*1000, CAST(strftime('%s','now') AS INTEGER)*1000),
  (1, 'Example: docs',            'mdi-book-open-variant', 'https://example.com/docs',  NULL, 1, CAST(strftime('%s','now') AS INTEGER)*1000, CAST(strftime('%s','now') AS INTEGER)*1000),
  (2, 'Example: hypervisor UI',   'mdi-server',            'https://192.168.1.10:8006', 2,    0, CAST(strftime('%s','now') AS INTEGER)*1000, CAST(strftime('%s','now') AS INTEGER)*1000);

PRAGMA user_version = 1;
