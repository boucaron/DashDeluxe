-- Per-tile degraded threshold. A tile turns amber when its probe answered slower than this
-- value; NULL means "inherit the default" (PROBE_DEFAULTS.degraded_ms in server/probe.js).
-- tile_status.degraded_ms records the threshold that produced each row, so a historical amber
-- row still explains itself after the owner retunes the tile. Both are plain column adds:
-- existing rows read NULL, nothing is rewritten.

ALTER TABLE tiles ADD COLUMN degraded_ms INTEGER
  CHECK (degraded_ms IS NULL OR (degraded_ms >= 1 AND degraded_ms <= 3600000));

ALTER TABLE tile_status ADD COLUMN degraded_ms INTEGER;

PRAGMA user_version = 3;
