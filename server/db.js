// SQLite connection for DashDeluxe: pragmas, directories, and the migration runner.

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// DASHDELUXE_DATA_DIR points the whole data folder (database and uploads) somewhere else; unset,
// this checkout's own data/ is used, as before. Tests set it to a temp dir.
const dataDir = process.env.DASHDELUXE_DATA_DIR
  ? path.resolve(process.env.DASHDELUXE_DATA_DIR)
  : path.join(root, "data");
export const uploadsDir = path.join(dataDir, "uploads");
// Exported for scripts/reset-admin-password.mjs, which guards on the file's existence before
// opening: open() would create the data dir and the database, and a reset must never do that.
export const dbPath = path.join(dataDir, "dashdeluxe.db");
const migrationsDir = path.join(root, "db", "migrations");

/** Opens the database file, applies pragmas and pending migrations, and returns the connection. */
export function open() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });

  const db = new DatabaseSync(dbPath);
  // foreign_keys is a per-connection setting and a no-op inside a transaction, so it
  // must be set here, before any transaction the migration runner opens.
  db.exec("PRAGMA foreign_keys = ON");
  // WAL is persistent in the file; it lets readers run while probes write.
  db.exec("PRAGMA journal_mode = WAL");

  migrate(db);
  return db;
}

/** Applies every migration numbered above PRAGMA user_version, each in its own transaction. */
function migrate(db) {
  const current = db.prepare("PRAGMA user_version").get().user_version;
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();

  for (const file of files) {
    const version = Number(file.split("_")[0]);
    if (!Number.isInteger(version) || version <= current) continue;

    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    db.exec("BEGIN IMMEDIATE");
    try {
      // The file ends with its own PRAGMA user_version, which is transactional.
      db.exec(sql);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw new Error(`migration ${file} failed: ${error.message}`);
    }
  }
}
