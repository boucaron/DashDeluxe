-- tiles.degraded_ms must hold whole milliseconds, but its INTEGER affinity does not enforce that:
-- SQLite stores a fractional value as REAL, and 1.5 satisfies ">= 1 AND <= 3600000", so such a row
-- could be stored (verified on 3.55). Only the API refused it before this file. A CHECK *can* state
-- integer-ness through typeof(), but SQLite cannot change a CHECK in place, so the table is rebuilt
-- the way migration 002 rebuilds tile_status: new definition, copy the rows, drop, rename. The
-- runner wraps this file in one transaction and the PRAGMA user_version at the end lands with it or
-- not at all.
--
-- tile_status references tiles ON DELETE CASCADE, and DROP TABLE on a parent performs an implicit
-- DELETE that cascades, so its rows would be lost by the rebuild. They are staged in a plain table
-- below — no primary key and no foreign key of its own, so the parent's drop cannot touch them — and
-- put back afterwards. tile_status itself is not rebuilt; its definition does not change.

CREATE TABLE tile_status_staged (
  tile_id INTEGER, state TEXT, probe TEXT, status_code INTEGER,
  latency_ms INTEGER, detail TEXT, checked_at INTEGER, degraded_ms INTEGER
);

INSERT INTO tile_status_staged (tile_id, state, probe, status_code, latency_ms, detail, checked_at, degraded_ms)
SELECT tile_id, state, probe, status_code, latency_ms, detail, checked_at, degraded_ms FROM tile_status;

-- The column order matches the table as migration 003 left it, with degraded_ms last where the
-- ALTER TABLE put it, so a positional reader of SELECT * sees the same shape. Every constraint,
-- default and foreign key is carried over unchanged except the tightened degraded_ms rule.
CREATE TABLE tiles_v2 (
  id             INTEGER PRIMARY KEY,
  tab_id         INTEGER NOT NULL REFERENCES tabs (id) ON DELETE CASCADE,
  server_id      INTEGER          REFERENCES servers (id) ON DELETE SET NULL,
  label          TEXT    NOT NULL CHECK (label <> ''),
  action_kind    TEXT    NOT NULL DEFAULT 'link' CHECK (action_kind IN ('link')),
  url            TEXT,
  icon           TEXT    CHECK (icon IS NULL OR icon <> ''),
  icon_asset_id  INTEGER REFERENCES icon_assets (id) ON DELETE SET NULL,
  rank           INTEGER NOT NULL CHECK (rank >= 0),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  -- typeof() is what makes the rule integer: a REAL column value keeps its type under INTEGER
  -- affinity, so ">= 1" alone let 1.5 through while typeof() = 'integer' does not. An integral real
  -- (400.0) is stored as an integer by SQLite's own conversion, so it passes; text that reads as a
  -- number converts under the affinity too.
  degraded_ms    INTEGER CHECK (
                    degraded_ms IS NULL
                 OR (typeof(degraded_ms) = 'integer' AND degraded_ms >= 1 AND degraded_ms <= 3600000)
                   ),
  CHECK (action_kind <> 'link' OR (url IS NOT NULL AND url <> '')),
  CHECK (
       (icon IS NOT NULL AND icon_asset_id IS NULL)
    OR (icon IS NULL     AND icon_asset_id IS NOT NULL)
  )
);

INSERT INTO tiles_v2 (id, tab_id, server_id, label, action_kind, url, icon, icon_asset_id, rank, created_at, updated_at, degraded_ms)
SELECT id, tab_id, server_id, label, action_kind, url, icon, icon_asset_id, rank, created_at, updated_at,
       -- A stored fractional threshold is rounded to whole milliseconds; ROUND halves away from
       -- zero, so the result does not depend on the writer. Every REAL that migration 003 let in
       -- already satisfied its range, and rounding one stays inside it (the largest such value is
       -- under 3600000, and rounding up reaches at most 3600000), so no threshold is invented.
       -- Anything stored with another type is left as it is and the CHECK refuses it loudly.
       CASE WHEN typeof(degraded_ms) = 'real' THEN CAST(ROUND(degraded_ms) AS INTEGER)
            ELSE degraded_ms END
FROM tiles;

DROP TABLE tiles;
ALTER TABLE tiles_v2 RENAME TO tiles;

-- DROP TABLE took both indexes with it, so they are recreated on the rebuilt table.
CREATE INDEX idx_tiles_tab_rank ON tiles (tab_id, rank);
CREATE INDEX idx_tiles_server   ON tiles (server_id);

INSERT INTO tile_status (tile_id, state, probe, status_code, latency_ms, detail, checked_at, degraded_ms)
SELECT tile_id, state, probe, status_code, latency_ms, detail, checked_at, degraded_ms FROM tile_status_staged;

DROP TABLE tile_status_staged;

PRAGMA user_version = 5;
