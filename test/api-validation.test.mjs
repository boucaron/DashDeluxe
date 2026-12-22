// API validation: the per-tile threshold field, tab_id moves with dense renumbering, tab deletes
// cascading their tiles, audit clearing, and unknown routes.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, createOwner, openDb, request, startApiServer } from "./support/harness.mjs";

const PASSWORD = "api-test-password";
const CAP = 3_600_000;

let db;
let api;
let cookie;

before(async () => {
  db = openDb();
  api = await startApiServer(db);
  cookie = await createOwner(api.base, PASSWORD);
});

after(async () => {
  await api.close();
  db.close();
  cleanupDataDir();
});

/** Creates a tab through the API and returns its id. */
async function createTab(label) {
  const response = await request(api.base, "POST", "/api/tabs", { body: { label }, cookie });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json.id;
}

/** Creates a tile through the API and returns its id. */
async function createTile(tabId, extra = {}) {
  const response = await request(api.base, "POST", "/api/tiles", {
    body: { tab_id: tabId, label: "Tile", url: "http://127.0.0.1:9/", icon: "mdi-server", ...extra },
    cookie,
  });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json.id;
}

/** The tiles as /api/state reports them, keyed by id. */
async function stateTiles() {
  const response = await request(api.base, "GET", "/api/state");
  assert.equal(response.status, 200);
  return new Map(response.json.tiles.map((tile) => [tile.id, tile]));
}

describe("api validation", () => {
  it("accepts a valid degraded_ms on create and null for the default", async () => {
    const tabId = await createTab("Thresholds");
    const custom = await createTile(tabId, { degraded_ms: 250 });
    const inherited = await createTile(tabId, { degraded_ms: null });
    const omitted = await createTile(tabId);

    const tiles = await stateTiles();
    assert.equal(tiles.get(custom).degraded_ms, 250);
    assert.equal(tiles.get(inherited).degraded_ms, null);
    // Nothing sent means inherit the default, so the column stays NULL.
    assert.equal(tiles.get(omitted).degraded_ms, null);

    // An update that omits the field keeps the stored value; null switches back to the default.
    const kept = await request(api.base, "PATCH", `/api/tiles/${custom}`, { body: { label: "Renamed" }, cookie });
    assert.equal(kept.status, 200);
    assert.equal((await stateTiles()).get(custom).degraded_ms, 250);
    const cleared = await request(api.base, "PATCH", `/api/tiles/${custom}`, { body: { degraded_ms: null }, cookie });
    assert.equal(cleared.status, 200);
    assert.equal((await stateTiles()).get(custom).degraded_ms, null);
  });

  it("rejects out-of-range thresholds on create and update, naming the field", async () => {
    const tabId = await createTab("Bad thresholds");
    const tileId = await createTile(tabId);

    for (const value of [0, -5, 1.5, CAP + 1]) {
      const created = await request(api.base, "POST", "/api/tiles", {
        body: { tab_id: tabId, label: "Bad", url: "http://127.0.0.1:9/", icon: "mdi-server", degraded_ms: value },
        cookie,
      });
      assert.equal(created.status, 400, `create accepted ${value}`);
      assert.match(created.json.error, /degraded_ms/, `create error does not name the field for ${value}`);

      const updated = await request(api.base, "PATCH", `/api/tiles/${tileId}`, { body: { degraded_ms: value }, cookie });
      assert.equal(updated.status, 400, `update accepted ${value}`);
      assert.match(updated.json.error, /degraded_ms/, `update error does not name the field for ${value}`);
    }

    // The over-the-cap message carries the bound itself.
    const capped = await request(api.base, "PATCH", `/api/tiles/${tileId}`, { body: { degraded_ms: CAP + 1 }, cookie });
    assert.ok(capped.json.error.includes(String(CAP)), `the cap is not in the message: ${capped.json.error}`);
    // None of the rejected writes reached the row.
    assert.equal((await stateTiles()).get(tileId).degraded_ms, null);
    assert.equal(db.prepare("SELECT count(*) AS c FROM tiles WHERE label = 'Bad'").get().c, 0);
  });

  it("refuses a fractional threshold over HTTP, and the column refuses one on its own", async () => {
    const tabId = await createTab("Fractions");
    const tileId = await createTile(tabId);

    // Over HTTP: create and update both answer 400 naming the field, and neither write lands.
    const created = await request(api.base, "POST", "/api/tiles", {
      body: { tab_id: tabId, label: "Fractional", url: "http://127.0.0.1:9/", icon: "mdi-server", degraded_ms: 1.5 },
      cookie,
    });
    assert.equal(created.status, 400);
    assert.match(created.json.error, /degraded_ms/);

    const updated = await request(api.base, "PATCH", `/api/tiles/${tileId}`, { body: { degraded_ms: 250.7 }, cookie });
    assert.equal(updated.status, 400);
    assert.match(updated.json.error, /degraded_ms/);

    // Neither refused write reached the row or the table.
    assert.equal((await stateTiles()).get(tileId).degraded_ms, null);
    assert.equal(db.prepare("SELECT count(*) AS c FROM tiles WHERE label = 'Fractional'").get().c, 0);

    // Not only the API: since migration 005 the column's CHECK rejects a fractional value too, so a
    // writer that skips checkDegradedMs cannot store one either.
    assert.throws(
      () => db.prepare("INSERT INTO tiles (tab_id, label, icon, url, rank, created_at, updated_at, degraded_ms) VALUES (?, 'Skipped', 'mdi-server', ?, 0, 1, 1, ?)")
        .run(tabId, "http://127.0.0.1:9/", 1.5),
      /degraded_ms/,
    );

    // A whole threshold still reads back as a number the SPA can use.
    const whole = await createTile(tabId, { degraded_ms: 300 });
    assert.equal((await stateTiles()).get(whole).degraded_ms, 300);
    assert.equal(db.prepare("SELECT typeof(degraded_ms) AS t FROM tiles WHERE id = ?").get(whole).t, "integer");
  });

  it("accepts http and https urls and rejects everything else on create and update", async () => {
    const tabId = await createTab("Urls");
    // Both allowed schemes, in either case, are accepted through the API.
    const http = await createTile(tabId, { url: "http://127.0.0.1:9/" });
    const https = await createTile(tabId, { url: "HTTPS://Proxmox.Local:8006/" });
    assert.equal((await stateTiles()).get(http).url, "http://127.0.0.1:9/");
    assert.equal((await stateTiles()).get(https).url, "HTTPS://Proxmox.Local:8006/");

    // javascript: and data: urls would reach window.open unfiltered, so both create and
    // update refuse them with 400, and neither write lands.
    for (const bad of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "//127.0.0.1:9/relative", "/relative", "ftp://127.0.0.1/"]) {
      const created = await request(api.base, "POST", "/api/tiles", {
        body: { tab_id: tabId, label: "Bad url", url: bad, icon: "mdi-server" },
        cookie,
      });
      assert.equal(created.status, 400, `create accepted ${bad}`);
      assert.match(created.json.error, /url/, `create error does not name the field for ${bad}`);

      const updated = await request(api.base, "PATCH", `/api/tiles/${http}`, { body: { url: bad }, cookie });
      assert.equal(updated.status, 400, `update accepted ${bad}`);
      assert.match(updated.json.error, /url/, `update error does not name the field for ${bad}`);
    }
    // The refused writes did not reach the row or the table.
    assert.equal((await stateTiles()).get(http).url, "http://127.0.0.1:9/");
    assert.equal(db.prepare("SELECT count(*) AS c FROM tiles WHERE label = 'Bad url'").get().c, 0);
  });

  it("moves a tile to another tab and renumbers the tab it leaves densely", async () => {
    const from = await createTab("Moving from");
    const to = await createTab("Moving to");
    const first = await createTile(from);
    const second = await createTile(from);
    const third = await createTile(from);
    const occupying = await createTile(to);

    const moved = await request(api.base, "PATCH", `/api/tiles/${first}`, { body: { tab_id: to }, cookie });
    assert.equal(moved.status, 200);

    let tiles = await stateTiles();
    assert.equal(tiles.get(first).tab_id, to);
    // The tile lands at the end of the target tab: after the tile already there.
    assert.equal(tiles.get(first).rank, tiles.get(occupying).rank + 1);
    // The tab it left is dense again: 0 and 1, no gap where the moved tile was.
    assert.deepEqual(
      [second, third].map((id) => tiles.get(id).rank),
      [0, 1],
    );

    // Sending the tile's own tab is an ordinary edit and keeps its rank.
    const stayed = await request(api.base, "PATCH", `/api/tiles/${first}`, { body: { tab_id: to }, cookie });
    assert.equal(stayed.status, 200);
    assert.equal((await stateTiles()).get(first).rank, tiles.get(first).rank);

    // An unknown destination is refused.
    const missing = await request(api.base, "PATCH", `/api/tiles/${first}`, { body: { tab_id: 999_999 }, cookie });
    assert.equal(missing.status, 404);
  });

  it("deleting a tab takes its tiles with it", async () => {
    const tabId = await createTab("Doomed");
    const tileId = await createTile(tabId);
    assert.ok((await stateTiles()).has(tileId));

    const deleted = await request(api.base, "DELETE", `/api/tabs/${tabId}`, { cookie });
    assert.equal(deleted.status, 200);
    assert.equal((await stateTiles()).has(tileId), false);
    // The cascade runs in SQLite, so the rows are gone from the table too.
    assert.equal(db.prepare("SELECT count(*) AS c FROM tiles WHERE tab_id = ?").get(tabId).c, 0);

    const missing = await request(api.base, "DELETE", `/api/tabs/${tabId}`, { cookie });
    assert.equal(missing.status, 404);
  });

  it("clears the audit log only with a session, and empties it", async () => {
    // The calls above have written audit rows; confirm there is something to remove.
    const listed = await request(api.base, "GET", "/api/audit", { cookie });
    assert.ok(listed.json.entries.length > 0);

    const anonymous = await request(api.base, "DELETE", "/api/audit", { cookie: "dd_session=nope" });
    assert.equal(anonymous.status, 401);
    // Nothing was removed by the refused call.
    assert.ok((await request(api.base, "GET", "/api/audit", { cookie })).json.entries.length > 0);

    const cleared = await request(api.base, "DELETE", "/api/audit", { cookie });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.removed, listed.json.entries.length);

    // The wipe logs itself, so the only row left is that one entry.
    const after = await request(api.base, "GET", "/api/audit", { cookie });
    assert.deepEqual(after.json.entries.map((entry) => entry.action), ["audit.clear"]);
  });

  it("rejects over-long strings on every capped field", async () => {
    const longName = "x".repeat(101);
    const longUrl = `https://example.invalid/${"y".repeat(2000)}`;
    const longPath = `/${"z".repeat(200)}`;
    const cases = [
      ["POST", "/api/tabs", { label: longName }, /label must be at most 100 characters/],
      ["POST", "/api/tiles", { tab_id: 1, label: longName, url: "http://127.0.0.1:9/", icon: "mdi-server" }, /label must be at most 100 characters/],
      ["POST", "/api/tiles", { tab_id: 1, label: "Tile", url: longUrl, icon: "mdi-server" }, /url must be at most 2000 characters/],
      ["POST", "/api/servers", { name: longName }, /name must be at most 100 characters/],
      ["PATCH", "/api/settings", { app_name: longName }, /app_name must be at most 100 characters/],
      ["PATCH", "/api/settings", { admin_path: longPath }, /admin_path must be at most 200 characters/],
    ];
    for (const [method, path, body, pattern] of cases) {
      const response = await request(api.base, method, path, { body, cookie });
      assert.equal(response.status, 400, `${method} ${path} accepted an over-long string`);
      assert.match(response.json.error, pattern);
    }
  });

  it("answers 404 for an unknown API route", async () => {
    const unknown = await request(api.base, "GET", "/api/nope");
    assert.equal(unknown.status, 404);
    assert.match(unknown.json.error, /unknown API route/);

    // A known path with the wrong number of segments is not a route either.
    const deep = await request(api.base, "GET", "/api/tabs/1/rank/extra");
    assert.equal(deep.status, 404);
  });
});
