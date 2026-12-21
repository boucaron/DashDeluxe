-- Widen tile_status.state to include 'degraded': a target that answers with HTTP >= 400 is
-- reachable but unhealthy, and recording it as 'up' would paint it green beside a real 200.
-- SQLite cannot change a CHECK constraint in place, so the table is rebuilt: new definition,
-- copy the rows, drop the old table, rename. The runner wraps this file in one transaction
-- and the PRAGMA user_version at the end lands with it or not at all.

CREATE TABLE tile_status_v2 (
  tile_id      INTEGER PRIMARY KEY REFERENCES tiles (id) ON DELETE CASCADE,
  state        TEXT    NOT NULL CHECK (state IN ('up', 'degraded', 'down', 'unknown')),
  probe        TEXT    NOT NULL DEFAULT 'host' CHECK (probe IN ('host', 'agent')),
  status_code  INTEGER,
  latency_ms   INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  detail       TEXT,
  checked_at   INTEGER NOT NULL
);

INSERT INTO tile_status_v2 (tile_id, state, probe, status_code, latency_ms, detail, checked_at)
SELECT tile_id, state, probe, status_code, latency_ms, detail, checked_at FROM tile_status;

DROP TABLE tile_status;
ALTER TABLE tile_status_v2 RENAME TO tile_status;

PRAGMA user_version = 2;
