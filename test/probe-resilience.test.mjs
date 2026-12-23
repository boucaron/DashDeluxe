// Probe resilience and the enable switch: a tile deleted mid-pass makes its tile_status write
// fail (foreign key), and the pass must log that one tile and keep probing the rest instead of
// aborting silently (server/probe.js catches per-tile errors inside runOnce). The enable switch
// cases cover fire()/applySettings(): a disabled loop runs no pass and pauses, enabling resumes
// it, a pass in flight at disable time finishes and then the loop pauses, and the last-known
// tile_status rows stay for the dashboard.

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { once } from "node:events";
import { startProbes } from "../server/probe.js";
import { cleanupDataDir, openDb } from "./support/harness.mjs";

let db;
let target;

before(async () => {
  db = openDb();
  // The seeded example tiles point at other machines; only the tiles this file creates are
  // probed, so every pass stays local and fast.
  db.exec("DELETE FROM tiles");
  target = await startTarget();
});

after(async () => {
  await target.close();
  db.close();
  cleanupDataDir();
});

/** Local target: the first request answers fast, the second is delayed 300 ms, the third fast.
 *  The delay gives the test a window to delete the second tile while its check is in flight. */
async function startTarget() {
  let requests = 0;
  const server = http.createServer((_req, res) => {
    requests += 1;
    const delayMs = requests === 2 ? 300 : 0;
    setTimeout(() => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    }, delayMs);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function setProbeSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, String(value), Date.now());
}

/** Waits until the tile has a status row, so no test depends on how long a pass takes. */
async function waitForRow(tileId, deadlineMs = 10_000) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT state FROM tile_status WHERE tile_id = ?").get(tileId);
    if (row) return row;
    await sleep(5);
  }
  assert.fail(`tile ${tileId} got no status row within ${deadlineMs} ms`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("probe resilience", () => {
  it("keeps probing after a tile deleted mid-pass fails its write", async () => {
    setProbeSetting("probe_gap_ms", 5);
    setProbeSetting("probe_interval_s", 3_600);

    const tabId = db.prepare("SELECT id FROM tabs ORDER BY id LIMIT 1").get().id;
    const insert = db.prepare(
      "INSERT INTO tiles (tab_id, label, icon, url, degraded_ms, rank, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, 1, 1)",
    );
    const ids = ["a", "b", "c"].map((label, rank) =>
      Number(insert.run(tabId, `tile-${label}`, "mdi-server", target.origin, rank).lastInsertRowid));
    const [idA, idB, idC] = ids;

    const probes = startProbes(db); // fires its first pass immediately
    try {
      // Tile a is the first (fast) check: wait for its row, then delete tile b while b's
      // (delayed) check is in flight, so b's write hits the foreign key and fails.
      await waitForRow(idA);
      db.prepare("DELETE FROM tiles WHERE id = ?").run(idB);
      // The pass must have continued past b's failure and written c's row.
      await waitForRow(idC);
    } finally {
      await probes.stop();
    }

    assert.ok(db.prepare("SELECT state FROM tile_status WHERE tile_id = ?").get(idA), "tile a lost its row");
    assert.equal(
      db.prepare("SELECT state FROM tile_status WHERE tile_id = ?").get(idC)?.state ?? null,
      "up",
      "tile c was not probed after tile b failed",
    );
    assert.equal(db.prepare("SELECT count(*) AS c FROM tile_status WHERE tile_id = ?").get(idB).c, 0,
      "the deleted tile b must not have a status row");

    db.prepare("DELETE FROM tiles WHERE id IN (?, ?)").run(idA, idC);
  });
});

describe("probe enable/disable", () => {
  it("finishes an in-flight pass after a disable made mid-pass, then pauses", async () => {
    setProbeSetting("probe_gap_ms", 5);
    // A short interval so a loop that re-armed after the disable would pass again in the window.
    setProbeSetting("probe_interval_s", 0.05);
    setProbeSetting("probe_enabled", "true");

    // A target that holds its second request for 300 ms: the window to disable mid-pass. Its own
    // server, because the file-level target delays only its very second request ever.
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests += 1;
      const delayMs = requests === 2 ? 300 : 0;
      setTimeout(() => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok");
      }, delayMs);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    try {
      const tabId = db.prepare("SELECT id FROM tabs ORDER BY id LIMIT 1").get().id;
      const insert = db.prepare(
        "INSERT INTO tiles (tab_id, label, icon, url, degraded_ms, rank, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, 1, 1)",
      );
      const ids = ["a", "b"].map((label, rank) =>
        Number(insert.run(tabId, `midpass-${label}`, "mdi-server", origin, rank).lastInsertRowid));

      const probes = startProbes(db); // fires its first pass immediately
      try {
        // Tile a is the fast check: once its row exists, tile b's (delayed) check is in flight.
        await waitForRow(ids[0]);
        setProbeSetting("probe_enabled", "false");
        // The pass is in flight, so the save is ignored by the loop; the finishing pass must
        // notice the disable itself and not arm another pass.
        probes.applySettings();
        // The pass ran to completion despite the disable: b's row is written.
        await waitForRow(ids[1]);
        const done = requests;
        // Several intervals: a loop that re-armed after the disable would pass again here.
        await sleep(200);
        assert.equal(requests, done, "the loop re-armed after a disable made mid-pass");
      } finally {
        await probes.stop();
      }

      db.prepare("DELETE FROM tiles WHERE id IN (?, ?)").run(...ids);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("runs no pass while disabled, resumes on enable, and keeps the last row", async () => {
    setProbeSetting("probe_gap_ms", 5);
    // A short interval so a loop that ignored the flag would pass many times inside the wait.
    setProbeSetting("probe_interval_s", 0.05);
    setProbeSetting("probe_enabled", "false");

    const tabId = db.prepare("SELECT id FROM tabs ORDER BY id LIMIT 1").get().id;
    const id = Number(db.prepare(
      "INSERT INTO tiles (tab_id, label, icon, url, degraded_ms, rank, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 0, 1, 1)",
    ).run(tabId, "toggle-tile", "mdi-server", target.origin).lastInsertRowid);

    const probes = startProbes(db); // fires its first pass immediately
    try {
      // Disabled from the start: the immediate pass is skipped and nothing is armed. A window
      // far longer than the interval gives a loop that ignored the flag time to write a row.
      await sleep(250);
      assert.equal(db.prepare("SELECT count(*) AS c FROM tile_status WHERE tile_id = ?").get(id).c, 0,
        "a disabled loop must not run a pass");

      // Enabling re-arms through the same path a settings save uses; the pass runs.
      setProbeSetting("probe_enabled", "true");
      probes.applySettings();
      await waitForRow(id);

      // Disabling again pauses the loop; the row the last pass wrote stays for the dashboard.
      setProbeSetting("probe_enabled", "false");
      probes.applySettings();
      await sleep(150);
      assert.ok(db.prepare("SELECT state FROM tile_status WHERE tile_id = ?").get(id),
        "disabling must keep the last-known status row");
    } finally {
      await probes.stop();
    }

    db.prepare("DELETE FROM tiles WHERE id = ?").run(id);
  });
});
