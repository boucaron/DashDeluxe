// Sessions expired before the last shutdown are purged once at startup, before the server listens.
// The server is spawned for real, as shutdown.test.mjs does; the child inherits the harness's
// temp DASHDELUXE_DATA_DIR, so it opens the same database the test seeded.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, describe, it } from "node:test";
import { cleanupDataDir, openDb } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");

after(() => cleanupDataDir());

/** Spawns server/index.js with PORT=0 and resolves once it has printed the port the OS chose. */
function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server/index.js"], {
      cwd: repoRoot,
      env: { ...process.env, PORT: "0", HOST: "127.0.0.1" },
    });
    let output = "";
    const giveUp = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`server did not start:\n${output}`));
    }, 15_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (!/listening on http:\/\/127\.0\.0\.1:\d+/.test(output)) return;
      clearTimeout(giveUp);
      resolve({ child });
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
  });
}

/** Opens the harness database with a second connection (the spawned server holds one too; SQLite
 *  allows concurrent readers) and returns the count for the given query. */
function countSessions(where) {
  const db = openDb();
  try {
    return db.prepare(where).get().c;
  } finally {
    db.close();
  }
}

describe("startup session purge", () => {
  it("removes rows that expired while the server was not running", async () => {
    // Seed one expired and one live session into the database the child will open.
    // token_hash carries a CHECK length(token_hash) = 64: sha256 hex is 64 chars.
    const expiredHash = "e".repeat(64);
    const liveHash = "a".repeat(64);
    const db = openDb();
    db.prepare("INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)")
      .run(expiredHash, Date.now() - 120_000, Date.now() - 60_000);
    db.prepare("INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)")
      .run(liveHash, Date.now(), Date.now() + 600_000);
    db.close();

    const { child } = await startServer();
    try {
      // The purge runs before listen, so by the time the port line appears the row is gone.
      assert.equal(countSessions(`SELECT count(*) AS c FROM sessions WHERE token_hash = '${expiredHash}'`), 0);
      assert.equal(countSessions(`SELECT count(*) AS c FROM sessions WHERE token_hash = '${liveHash}'`), 1);
    } finally {
      child.kill("SIGINT");
      await new Promise((resolve) => child.once("exit", resolve));
    }
  });
});
