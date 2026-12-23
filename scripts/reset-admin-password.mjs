// Resets the owner password: generates a strong random one, stores its scrypt hash in place of
// the old one, clears every session so signed-in devices must sign in again, and prints the new
// password once. Works while the server runs (SQLite locking; login reads the hash per attempt).
// No --password flag and no prompt: argv would leak via shell history and ps. Run with:
// npm run reset-password

import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dbPath } from "../server/db.js";
import { hashPassword } from "../server/auth.js";
import { record } from "../server/store.js";

// The API's rule for the owner password (server/api.js setup and login: at least 10 characters,
// at most 200, trimmed). The generated length sits well inside both bounds.
const PASSWORD_LENGTH = 16;
// Unambiguous alphanumeric alphabet — 0/O, 1/l and I are left out so the password is easy to
// retype from a terminal. Each slot draws a random byte; bytes at or past the alphabet length
// are discarded (rejection sampling), so no character is favored.
const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generatePassword() {
  const chars = [];
  while (chars.length < PASSWORD_LENGTH) {
    for (const byte of crypto.randomBytes(PASSWORD_LENGTH * 2)) {
      if (byte < ALPHABET.length) chars.push(ALPHABET[byte]);
    }
  }
  return chars.slice(0, PASSWORD_LENGTH).join("");
}

/** Returns the process exit code: 1 when a guard refuses, 0 after a committed reset. */
async function main() {
  // Guards run before anything that would create files: db.js's open() makes the data dir and
  // the database, which a reset must never do.
  if (!fs.existsSync(dbPath)) {
    console.error(`No database at ${dbPath}. Start the server and run the first-run setup instead.`);
    return 1;
  }

  const db = new DatabaseSync(dbPath);
  try {
    // Lets BEGIN IMMEDIATE wait out a write the running server holds instead of failing at once.
    db.exec("PRAGMA busy_timeout = 5000");

    let row;
    try {
      row = db.prepare("SELECT password_hash FROM admin_auth WHERE id = 1").get();
    } catch {
      // No admin_auth table: the migrations (and with them any setup) never ran.
      row = null;
    }
    if (!row) {
      console.error(`No admin password in ${dbPath}: run the first-run setup instead.`);
      return 1;
    }

    const password = generatePassword();
    // Hashed before the transaction opens: scrypt is async and this connection is shared, the
    // same reason server/api.js's setup hashes first.
    const passwordHash = await hashPassword(password);

    db.exec("BEGIN IMMEDIATE");
    let cleared;
    try {
      db.prepare("UPDATE admin_auth SET password_hash = ?, updated_at = ? WHERE id = 1")
        .run(passwordHash, Date.now());
      // Every session goes, expired or not: purgeExpiredSessions only drops expired rows, and
      // live sessions are exactly what must be cleared. Devices sign in again with the new one.
      cleared = db.prepare("DELETE FROM sessions").run().changes;
      // The detail describes the reset only: the password appears nowhere in the database.
      record(db, "auth.password_reset", "admin_auth", 1, `${cleared} session(s) cleared`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    console.log("New admin password:");
    console.log(password);
    console.log(`${cleared} session(s) cleared. Every signed-in device must sign in again with the new password.`);
    return 0;
  } finally {
    db.close();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error("password reset failed:", error.message);
  process.exitCode = 1;
}