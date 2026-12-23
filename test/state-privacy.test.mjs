// /api/state is public (no owner session): it must carry the tiles, tabs and servers the
// dashboard renders, the probe switch that tells it whether to show statuses at all, but not
// tile_status.detail — probe error text that can name internal hosts. The status row itself stays
// readable via state, status_code, latency_ms, checked_at.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, openDb, request, startApiServer } from "./support/harness.mjs";

// The tile URL below is intentionally public; this detail names a different internal host, so a
// leak can only come from the detail field itself.
const SECRET_DETAIL = "unreachable from dashboard host: getaddrinfo ENOTFOUND db01.corp.internal";

let db;
let api;

before(async () => {
  db = openDb();
  api = await startApiServer(db);
  // A tab and a tile straight into the database (no owner needed for a public-endpoint check),
  // plus a status row whose detail carries the text that must not reach the wire.
  const tabId = Number(db.prepare("INSERT INTO tabs (label, rank, created_at, updated_at) VALUES ('Private', 0, 1, 1)").run().lastInsertRowid);
  const tileId = Number(db.prepare(
    "INSERT INTO tiles (tab_id, label, action_kind, url, icon, rank, created_at, updated_at) VALUES (?, 'Files', 'link', 'http://filesrv.internal/', 'mdi-folder', 0, 1, 1)",
  ).run(tabId).lastInsertRowid);
  db.prepare(
    `INSERT INTO tile_status (tile_id, state, probe, status_code, latency_ms, degraded_ms, detail, checked_at)
     VALUES (?, 'down', 'host', NULL, NULL, NULL, ?, 2)`,
  ).run(tileId, SECRET_DETAIL);
});

after(async () => {
  await api.close();
  db.close();
  cleanupDataDir();
});

describe("public /api/state", () => {
  it("answers without any session cookie", async () => {
    const response = await request(api.base, "GET", "/api/state");
    assert.equal(response.status, 200);
  });

  it("publishes the probe switch without a session", async () => {
    // The dashboard reads the switch from the public payload: the probe-settings endpoint that
    // also reports it needs an owner session, which a dashboard visitor does not have.
    const response = await request(api.base, "GET", "/api/state");
    assert.equal(response.json.probe_enabled, true, "a never-written probe_enabled key reads as enabled");
  });

  it("omits the probe detail while keeping the public status fields", async () => {
    const response = await request(api.base, "GET", "/api/state");
    const tile = response.json.tiles.find((row) => row.label === "Files");
    assert.ok(tile, "the seeded tile is missing from /api/state");
    assert.equal(tile.state, "down");
    assert.equal("detail" in tile, false, "probe detail must not be published");
    // The detail text must not appear anywhere in the payload, not even nested elsewhere.
    assert.equal(response.json.detail, undefined);
    assert.ok(!JSON.stringify(response.json).includes("db01.corp.internal"), "internal text leaked");
    assert.ok(!JSON.stringify(response.json).includes(SECRET_DETAIL), "probe detail leaked");
  });
});
