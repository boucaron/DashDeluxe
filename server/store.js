// Settings key/value access, first-run state, and the admin audit trail.

/** Reads a setting, or null when it has never been written. */
export function getSetting(db, key) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? row.value : null;
}

/** Writes a setting and stamps it. */
export function setSetting(db, key, value) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, String(value), Date.now());
}

/** True while no owner password exists: the first run must create one. */
export function needsSetup(db) {
  return db.prepare("SELECT count(*) AS c FROM admin_auth").get().c === 0;
}

/** Appends one row to audit_log. Detail is a short human-readable summary. */
export function record(db, action, entity, entityId, detail) {
  db.prepare("INSERT INTO audit_log (ts, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?)")
    .run(Date.now(), action, entity, entityId ?? null, detail ?? null);
}
