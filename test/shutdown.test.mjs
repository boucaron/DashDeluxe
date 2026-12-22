// Shutdown robustness: SIGINT/SIGTERM must end the process even while a keep-alive connection
// holds server.close()'s callback open. Without the force-exit timer in server/index.js the
// process would hang with the database unclosed. The server is spawned for real, as
// port-validation.test.mjs does; the child inherits the harness's temp DASHDELUXE_DATA_DIR.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { after, describe, it } from "node:test";
import { cleanupDataDir, openDb } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");

after(() => cleanupDataDir());

/** Spawns server/index.js with PORT=0 and resolves once it has printed the port the OS chose.
 *  The caller owns the child: signal it, then read its exit through the returned promise.
 *  output() returns everything the child has written to stdout and stderr so far. */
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
      const match = output.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (!match) return;
      clearTimeout(giveUp);
      const exited = new Promise((resolveExit) => child.once("exit", (code) => resolveExit(code)));
      resolve({ child, port: Number(match[1]), exited, output: () => output });
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
  });
}

/** Polls until the tile has a tile_status row (the pass's check is done, the gap sleep has
 *  started), so no test depends on how long the child's first pass takes. */
async function waitForStatusRow(db, tileId, deadlineMs = 10_000) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT state FROM tile_status WHERE tile_id = ?").get(tileId);
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`tile ${tileId} got no status row within ${deadlineMs} ms`);
}

describe("shutdown", () => {
  it("exits cleanly with no open connections, before the force timer", async () => {
    const { child, exited } = await startServer();
    const started = Date.now();
    child.kill("SIGINT");
    const code = await exited;
    const elapsed = Date.now() - started;
    // The force-exit timer fires at 2s: exiting well before it proves the normal
    // server.close() callback path ran (and closed the database) on its own.
    assert.equal(code, 0, `server exited with code ${code}`);
    assert.ok(elapsed < 1_500, `shutdown took ${elapsed} ms; the close callback should not need the force timer`);
  });

  it("exits even while a keep-alive connection holds server.close() open", async () => {
    const { child, port, exited } = await startServer();
    // A socket that connects and sends nothing: server.close()'s callback never fires while it
    // lives, which is exactly the hang the force-exit timer exists to break.
    const socket = net.connect(port, "127.0.0.1");
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    const started = Date.now();
    child.kill("SIGINT");
    const code = await exited;
    const elapsed = Date.now() - started;
    socket.destroy();
    // Without the timer this test would hang until the 15s give-up killed the child.
    assert.equal(code, 0, `server exited with code ${code}`);
    assert.ok(elapsed < 6_000, `shutdown took ${elapsed} ms; the force-exit timer should have ended it`);
  });

  it("ignores a second signal arriving while shutdown is in progress", async () => {
    const { child, port, exited, output } = await startServer();
    // The keep-alive socket holds server.close()'s callback open, so shutdown is still
    // running when the second signal lands: without a re-entry guard it would call
    // db.close() a second time and crash with "database is not open".
    const socket = net.connect(port, "127.0.0.1");
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    child.kill("SIGINT");
    child.kill("SIGTERM");
    const code = await exited;
    socket.destroy();
    assert.equal(code, 0, `server exited with code ${code}; output:\n${output()}`);
    assert.ok(!output().includes("database is not open"), `double db.close() crashed:\n${output()}`);
    assert.ok(!/\n\s+at /.test(output()), `stack trace in output:\n${output()}`);
  });

  it("exits within the force timer while a probe pass is stalled between tiles", async () => {
    // A 1-hour gap keeps a started pass in flight long after its first check, so
    // probes.stop() waits ~1h and only the force-exit timer — armed before that wait in
    // server/index.js — can end shutdown. The seeded tiles point at external hosts and are
    // removed so the child's single pass is deterministic (same trick as
    // probe-resilience.test.mjs); this test runs last, so nothing after it depends on them.
    const db = openDb();
    db.exec("DELETE FROM tiles");
    db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('probe_gap_ms', '3600000', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(Date.now());
    const tabId = db.prepare("SELECT id FROM tabs ORDER BY id LIMIT 1").get().id;
    // Port 1 on loopback refuses at once: the check completes without touching the network,
    // so the pass reaches its gap sleep within milliseconds of the child starting.
    const tileId = Number(db.prepare(
      "INSERT INTO tiles (tab_id, label, icon, url, degraded_ms, rank, created_at, updated_at) VALUES (?, 'shutdown-probe', 'mdi-server', 'http://127.0.0.1:1/', NULL, 0, 1, 1)",
    ).run(tabId).lastInsertRowid);

    const { child, exited } = await startServer();
    try {
      // The status row proves the check finished and the pass is now sleeping the gap:
      // it is in flight when the signal lands.
      await waitForStatusRow(db, tileId);
      const started = Date.now();
      child.kill("SIGINT");
      const code = await exited;
      const elapsed = Date.now() - started;
      // Without the timer armed before probes.stop(), stop() waits out the 1h gap and the
      // process never exits. With it, the force timer ends shutdown at ~2s: the lower
      // bound shows the timer (not a prompt stop()) ended it, the upper bound that it was
      // prompt enough.
      assert.equal(code, 0, `server exited with code ${code}`);
      assert.ok(elapsed >= 1_900, `shutdown took ${elapsed} ms; the force timer should have ended it`);
      assert.ok(elapsed < 6_000, `shutdown took ${elapsed} ms; the force-exit timer should have ended it within seconds`);
    } finally {
      // A failed assertion above can leave the child running: kill it so the suite does not hang.
      child.kill("SIGKILL");
      db.prepare("DELETE FROM tiles WHERE id = ?").run(tileId);
      db.close();
    }
  });
});
