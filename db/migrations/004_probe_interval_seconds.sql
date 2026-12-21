-- The pass interval moves from milliseconds to seconds: it is a coarse cadence setting, and
-- seconds read plainly in the admin panel and in this database. A stored millisecond row is
-- converted (rounded to whole seconds, at least 1) under the new key, and the old key is
-- removed so no stale value survives beside the new unit. The runner wraps this file in one
-- transaction; the trailing PRAGMA user_version lands with it or not at all.

INSERT INTO settings (key, value, updated_at)
SELECT 'probe_interval_s', MAX(1, CAST(ROUND(CAST(value AS REAL) / 1000.0) AS INTEGER)), updated_at
  FROM settings
 WHERE key = 'probe_interval_ms';

DELETE FROM settings WHERE key = 'probe_interval_ms';

PRAGMA user_version = 4;