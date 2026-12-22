// Probe rules: any HTTP answer is up whatever its status code, an answer slower than the tile's
// threshold is degraded, a timeout or an unreachable target is down, and the row records the
// threshold that produced it (NULL when nothing was measured).

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { once } from "node:events";
import { PROBE_DEFAULTS } from "../shared/probe-limits.js";
import { startProbes } from "../server/probe.js";
import { cleanupDataDir, openDb } from "./support/harness.mjs";

let db;
let target;

before(async () => {
  db = openDb();
  // The seeded example tiles point at other machines (localhost:8080, example.com, a LAN address);
  // only the tiles this file creates are probed, so every pass stays local and fast.
  db.exec("DELETE FROM tiles");
  target = await startTarget();
});

after(async () => {
  await target.close();
  db.close();
  cleanupDataDir();
});

/** A local HTTP target whose answer is set per case: setStatus/setDelay before a pass runs. */
async function startTarget() {
  let status = 200;
  let delayMs = 0;
  const server = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(status, { "content-type": "text/plain" });
      res.end("ok");
    }, delayMs);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    setStatus(next) { status = next; },
    setDelay(ms) { delayMs = ms; },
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

/** Runs one probe pass over the given tiles and returns their tile_status rows, keyed by label. */
async function runPass(tiles, { timeoutMs = PROBE_DEFAULTS.timeout_ms } = {}) {
  setProbeSetting("probe_timeout_ms", timeoutMs);
  // A short gap keeps a multi-tile pass quick; a long interval stops the loop arming another pass.
  setProbeSetting("probe_gap_ms", 5);
  setProbeSetting("probe_interval_s", 3_600);

  const tabId = db.prepare("SELECT id FROM tabs ORDER BY id LIMIT 1").get().id;
  const insert = db.prepare(
    "INSERT INTO tiles (tab_id, label, icon, url, degraded_ms, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1, 1)",
  );
  const ids = tiles.map((tile) => Number(insert.run(tabId, tile.label, "mdi-server", tile.url, tile.degradedMs ?? null).lastInsertRowid));

  const probes = startProbes(db); // fires its first pass immediately
  try {
    await waitForRows(ids);
  } finally {
    // stop() resolves once no check is still writing, so the rows read below are final.
    await probes.stop();
  }

  const byId = new Map(ids.map((id, index) => [id, tiles[index].label]));
  const rows = new Map(
    db.prepare(`SELECT tile_id, state, probe, status_code, latency_ms, degraded_ms, detail
                FROM tile_status WHERE tile_id IN (${ids.join(",")})`).all()
      .map((row) => [byId.get(Number(row.tile_id)), {
        state: row.state, probe: row.probe, status_code: row.status_code,
        latency_ms: row.latency_ms, degraded_ms: row.degraded_ms, detail: row.detail,
      }]),
  );

  // A pass checks every link tile in the database, so these tiles are dropped once read: the next
  // case then probes only its own tile and no earlier delay is replayed.
  db.prepare(`DELETE FROM tiles WHERE id IN (${ids.join(",")})`).run();
  return rows;
}

/** Waits until every tile has a status row, so no test depends on how long a pass takes. */
async function waitForRows(ids) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const placeholders = ids.map(() => "?").join(",");
    const found = db.prepare(`SELECT count(*) AS c FROM tile_status WHERE tile_id IN (${placeholders})`).get(...ids).c;
    if (found === ids.length) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("probe pass did not write a row for every tile within the deadline");
}

/** A URL on a port nothing listens on: the connection is refused, which is "unreachable". */
async function unreachableOrigin() {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

describe("probe rules", () => {
  it("marks any HTTP answer up, whatever the status code", async () => {
    // A high threshold keeps the "up" verdict away from timer noise: only slowness could flip it.
    for (const status of [200, 401, 404, 500]) {
      target.setStatus(status);
      const pass = await runPass([{ label: `status ${status}`, url: `${target.origin}/`, degradedMs: 60_000 }]);
      const row = pass.get(`status ${status}`);
      assert.equal(row.state, "up", `status ${status} did not read as up`);
      assert.equal(row.status_code, status);
      assert.ok(Number.isInteger(row.latency_ms) && row.latency_ms >= 0, `latency for status ${status}`);
      assert.equal(row.probe, "host");
    }
  });

  it("records the threshold that produced the row, inheriting the default when the tile has none", async () => {
    target.setStatus(200);
    target.setDelay(0);
    const pass = await runPass([
      { label: "explicit threshold", url: `${target.origin}/`, degradedMs: 1_000 },
      { label: "default threshold", url: `${target.origin}/`, degradedMs: null },
    ]);

    assert.equal(pass.get("explicit threshold").degraded_ms, 1_000);
    // NULL on the tile means the loop used PROBE_DEFAULTS.degraded_ms and wrote that down.
    assert.equal(pass.get("default threshold").degraded_ms, PROBE_DEFAULTS.degraded_ms);
    assert.equal(pass.get("default threshold").state, "up");
  });

  it("marks an answer slower than the tile's threshold degraded", async () => {
    target.setStatus(200);
    // The target holds the response for 250 ms, so no timer noise can make it look faster.
    target.setDelay(250);
    const pass = await runPass([{ label: "slow target", url: `${target.origin}/`, degradedMs: 50 }]);

    const row = pass.get("slow target");
    assert.equal(row.state, "degraded");
    assert.equal(row.status_code, 200);
    assert.equal(row.degraded_ms, 50);
    assert.ok(row.latency_ms >= 250, `latency ${row.latency_ms} should include the delay`);
  });

  it("marks a target that answers after the timeout down", async () => {
    target.setStatus(200);
    target.setDelay(400);
    // The pass gives up long before the answer arrives.
    const pass = await runPass([{ label: "slow past timeout", url: `${target.origin}/`, degradedMs: 50 }], { timeoutMs: 100 });

    const row = pass.get("slow past timeout");
    assert.equal(row.state, "down");
    assert.equal(row.status_code, null);
    assert.equal(row.latency_ms, null);
    // Nothing was measured, so no threshold is recorded with it.
    assert.equal(row.degraded_ms, null);
    assert.ok(typeof row.detail === "string" && row.detail.length > 0, "a timeout should say why");
  });

  it("marks a huge-body target up without buffering the whole body", async () => {
    // A target that streams 64 MB, one 64 KB chunk per tick: far too much to wait for, and far
    // too much to buffer whole if the probe ever read the body to its end.
    const chunk = Buffer.alloc(64 * 1_024, 0x61);
    const totalChunks = 1_024; // 64 MB at 64 KB per chunk
    let sentChunks = 0;
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      const timer = setInterval(() => {
        if (sentChunks >= totalChunks || res.destroyed || res.writableEnded) {
          clearInterval(timer);
          return;
        }
        res.write(chunk);
        sentChunks += 1;
      }, 1);
      res.on("close", () => clearInterval(timer));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${server.address().port}/`;
    try {
      const started = Date.now();
      const pass = await runPass([{ label: "huge body", url, degradedMs: 60_000 }]);
      const row = pass.get("huge body");
      const elapsed = Date.now() - started;
      assert.equal(row.state, "up");
      assert.equal(row.status_code, 200);
      assert.ok(Number.isInteger(row.latency_ms) && row.latency_ms >= 0);
      // The check answers off the headers/first bytes: streaming 64 MB at this pace takes tens
      // of seconds, so a fast finish proves the body was not read to its end.
      assert.ok(elapsed < 5_000, `probe took ${elapsed} ms against a streamed 64 MB body`);
      assert.ok(sentChunks < totalChunks, "the probe drained the whole body instead of cancelling it");
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("marks an unreachable target down and says where the check ran from", async () => {
    const pass = await runPass([{ label: "unreachable", url: `${await unreachableOrigin()}/`, degradedMs: null }]);

    const row = pass.get("unreachable");
    assert.equal(row.state, "down");
    assert.equal(row.status_code, null);
    assert.equal(row.latency_ms, null);
    assert.equal(row.degraded_ms, null);
    assert.match(row.detail, /unreachable from dashboard host/);
  });
});
