// The reset script: it generates a password that satisfies the API's rule, stores its scrypt hash
// in place of the old one, clears every session, writes one audit row, and refuses — creating
// nothing — when the database or the owner row is missing. The script is spawned for real; case 1
// inherits the harness's temp DASHDELUXE_DATA_DIR (as the other spawned tests do), case 2 points
// it at fresh directories of its own.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { hashPassword, verifyPassword } from "../server/auth.js";
import { cleanupDataDir, migrationFiles, migrationsDir, openDb, tempDataDir } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const scriptPath = path.join(repoRoot, "scripts", "reset-admin-password.mjs");
const OLD_PASSWORD = "old-owner-password";

let db;
let oldHash;

before(async () => {
  db = openDb();
  // Seed the state a set-up instance has: an owner and sessions to be cleared, live and expired.
  oldHash = await hashPassword(OLD_PASSWORD);
  db.prepare("INSERT INTO admin_auth (id, password_hash, updated_at) VALUES (1, ?, ?)")
    .run(oldHash, Date.now());
  // token_hash carries a CHECK length(token_hash) = 64, as in startup-purge.test.mjs.
  db.prepare("INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)")
    .run("a".repeat(64), Date.now(), Date.now() + 600_000);
  db.prepare("INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)")
    .run("b".repeat(64), Date.now(), Date.now() + 600_000);
  db.prepare("INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)")
    .run("c".repeat(64), Date.now() - 120_000, Date.now() - 60_000);
});

after(() => {
  db.close();
  cleanupDataDir();
});

/** Spawns the script with the given environment and returns its result synchronously. */
function runScript(env) {
  return spawnSync(process.execPath, [scriptPath], { cwd: repoRoot, env, encoding: "utf8" });
}

describe("reset-admin-password script", () => {
  it("generates a valid password, replaces the hash, clears sessions, and audits", async () => {
    const result = runScript({ ...process.env, DASHDELUXE_DATA_DIR: tempDataDir });
    assert.equal(result.status, 0, `stderr: ${result.stderr}`);

    // The script prints the password on the line after its marker; nothing else is a bare word.
    const lines = result.stdout.trimEnd().split("\n");
    assert.equal(lines[0], "New admin password:");
    const password = lines[1];

    // The app's rule (server/api.js): trimmed, non-empty, at least 10 and at most 200 characters.
    assert.ok(password.length >= 10 && password.length <= 200, `length ${password.length}`);
    assert.equal(password, password.trim());
    assert.notEqual(password, OLD_PASSWORD);
    assert.match(result.stdout, /3 session\(s\) cleared/);

    // The stored hash validates the printed password and is not the old one.
    const row = db.prepare("SELECT password_hash FROM admin_auth WHERE id = 1").get();
    assert.notEqual(row.password_hash, oldHash);
    assert.match(row.password_hash, /^scrypt:16384:8:1:[0-9a-f]+:[0-9a-f]+$/);
    assert.equal(await verifyPassword(password, row.password_hash), true);

    // Every session is gone, expired or not.
    assert.equal(db.prepare("SELECT count(*) AS c FROM sessions").get().c, 0);

    // One audit row describes the reset; the password appears in no audit detail.
    const audit = db.prepare("SELECT action, entity, entity_id, detail FROM audit_log WHERE action = 'auth.password_reset'").all();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].entity, "admin_auth");
    assert.equal(audit[0].entity_id, 1);
    assert.match(audit[0].detail, /3 session\(s\) cleared/);
    assert.ok(!audit[0].detail.includes(password));
    const leaked = db.prepare("SELECT count(*) AS c FROM audit_log WHERE detail LIKE ?").get(`%${password}%`);
    assert.equal(leaked.c, 0);
  });

  it("refuses when the database or the owner row is missing, creating nothing", () => {
    // A directory with no database at all: the script must not create the data dir or the file.
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "dashdeluxe-reset-empty-"));
    try {
      const result = runScript({ ...process.env, DASHDELUXE_DATA_DIR: emptyDir });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /first-run setup/);
      assert.equal(result.stdout, "");
      assert.deepEqual(fs.readdirSync(emptyDir), []);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }

    // A migrated database without an owner row: the state after the server's first start, before
    // the first-run setup. The script refuses and writes nothing.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dashdeluxe-reset-fresh-"));
    try {
      const fresh = new DatabaseSync(path.join(dir, "dashdeluxe.db"));
      for (const file of migrationFiles) fresh.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
      fresh.close();
      const filesBefore = fs.readdirSync(dir).sort();

      const result = runScript({ ...process.env, DASHDELUXE_DATA_DIR: dir });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /first-run setup/);
      assert.equal(result.stdout, "");
      assert.deepEqual(fs.readdirSync(dir).sort(), filesBefore);

      const after = new DatabaseSync(path.join(dir, "dashdeluxe.db"));
      assert.equal(after.prepare("SELECT count(*) AS c FROM admin_auth").get().c, 0);
      after.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});