// Rank endpoints: POST /api/tabs/:id/rank and POST /api/tiles/:id/rank. Valid moves renumber
// densely and clamp out-of-range targets; non-integer ranks are 400 and unknown ids are 404.

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { cleanupDataDir, createOwner, openDb, request, startApiServer } from "./support/harness.mjs";

const PASSWORD = "rank-test-password";

let db;
let api;
let cookie;

before(async () => {
  db = openDb();
  // The seed ships two tabs with example tiles; ranks are easier to reason about on a clean slate.
  db.exec("DELETE FROM tiles");
  db.exec("DELETE FROM tabs");
  api = await startApiServer(db);
  cookie = await createOwner(api.base, PASSWORD);
});

after(async () => {
  await api.close();
  db.close();
  cleanupDataDir();
});

// Every case starts from an empty tab list, so ids are predictable and clamping has a known end.
beforeEach(() => {
  db.exec("DELETE FROM tiles");
  db.exec("DELETE FROM tabs");
});

async function createTab(label) {
  const response = await request(api.base, "POST", "/api/tabs", { body: { label }, cookie });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json.id;
}

async function createTile(tabId, label = "Tile") {
  const response = await request(api.base, "POST", "/api/tiles", {
    body: { tab_id: tabId, label, url: "http://127.0.0.1:9/", icon: "mdi-server" },
    cookie,
  });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json.id;
}

/** The tab ids in the order /api/state reports them (rank, then id). */
async function tabOrder() {
  const response = await request(api.base, "GET", "/api/state");
  assert.equal(response.status, 200);
  return response.json.tabs.map((tab) => tab.id);
}

/** The tile ids of one tab in /api/state order, with the ranks reported for each. */
async function tileOrder(tabId) {
  const response = await request(api.base, "GET", "/api/state");
  assert.equal(response.status, 200);
  return response.json.tiles
    .filter((tile) => tile.tab_id === tabId)
    .map((tile) => ({ id: tile.id, rank: tile.rank }));
}

async function rankTab(id, rank) {
  return request(api.base, "POST", `/api/tabs/${id}/rank`, { body: { rank }, cookie });
}

async function rankTile(id, rank) {
  return request(api.base, "POST", `/api/tiles/${id}/rank`, { body: { rank }, cookie });
}

describe("tab rank", () => {
  it("moves a tab and renumbers the rest densely", async () => {
    const a = await createTab("A");
    const b = await createTab("B");
    const c = await createTab("C");
    assert.deepEqual(await tabOrder(), [a, b, c]);

    // To the end: B and C keep their relative order.
    const moved = await rankTab(a, 2);
    assert.equal(moved.status, 200);
    assert.equal(moved.json.rank, 2);
    assert.deepEqual(await tabOrder(), [b, c, a]);

    // To the front from the middle: the returned rank is where it landed.
    const toFront = await rankTab(c, 0);
    assert.equal(toFront.status, 200);
    assert.equal(toFront.json.rank, 0);
    assert.deepEqual(await tabOrder(), [c, b, a]);

    // Ranks stay dense 0..n-1 with no gaps.
    const state = await request(api.base, "GET", "/api/state");
    assert.deepEqual(state.json.tabs.map((tab) => tab.rank), [0, 1, 2]);
  });

  it("clamps a rank past the end or below the start", async () => {
    const a = await createTab("Clamp A");
    const b = await createTab("Clamp B");
    const c = await createTab("Clamp C");

    // Past the end means the last position; the response reports the landed rank.
    const past = await rankTab(a, 99);
    assert.equal(past.status, 200);
    assert.equal(past.json.rank, 2);
    assert.deepEqual(await tabOrder(), [b, c, a]);

    const negative = await rankTab(a, -3);
    assert.equal(negative.status, 200);
    assert.equal(negative.json.rank, 0);
    assert.deepEqual(await tabOrder(), [a, b, c]);
  });

  it("rejects non-integer ranks before checking existence", async () => {
    const tabId = await createTab("Bad ranks");
    for (const rank of [1.5, "1", true, null, undefined, {}]) {
      const response = await rankTab(tabId, rank);
      assert.equal(response.status, 400, `rank ${JSON.stringify(rank)} was accepted`);
      assert.match(response.json.error, /rank must be an integer/);
    }
    // The same invalid rank on an unknown tab is still a 400: the rank check runs first.
    const unknown = await rankTab(999_999, "x");
    assert.equal(unknown.status, 400);
    // A well-formed rank on an unknown tab is the 404.
    const missing = await rankTab(999_999, 0);
    assert.equal(missing.status, 404);
    assert.match(missing.json.error, /tab not found/);
    // A malformed id in the path is a 400, not a route match.
    for (const segment of ["0", "-2", "abc"]) {
      const bad = await request(api.base, "POST", `/api/tabs/${segment}/rank`, { body: { rank: 0 }, cookie });
      assert.equal(bad.status, 400, `id ${segment}`);
    }
  });
});

describe("tile rank", () => {
  it("moves a tile within its tab and renumbers densely", async () => {
    const tabId = await createTab("Tile ranks");
    const a = await createTile(tabId, "A");
    const b = await createTile(tabId, "B");
    const c = await createTile(tabId, "C");

    const toFront = await rankTile(c, 0);
    assert.equal(toFront.status, 200);
    assert.equal(toFront.json.rank, 0);
    assert.deepEqual((await tileOrder(tabId)).map((row) => row.id), [c, a, b]);

    const toEnd = await rankTile(a, 5);
    assert.equal(toEnd.status, 200);
    assert.equal(toEnd.json.rank, 2); // clamped to the last position
    assert.deepEqual((await tileOrder(tabId)).map((row) => row.id), [c, b, a]);

    assert.deepEqual((await tileOrder(tabId)).map((row) => row.rank), [0, 1, 2]);
  });

  it("leaves other tabs' ranks untouched", async () => {
    const first = await createTab("Isolated first");
    const second = await createTab("Isolated second");
    const a = await createTile(first, "A");
    const b = await createTile(first, "B");
    const other = await createTile(second, "Other");
    assert.deepEqual((await tileOrder(second)).map((row) => row.id), [other]);

    await rankTile(a, 1);
    assert.deepEqual((await tileOrder(first)).map((row) => row.id), [b, a]);
    // The second tab still holds its tile at rank 0.
    const secondTiles = await tileOrder(second);
    assert.deepEqual(secondTiles.map((row) => ({ id: row.id, rank: row.rank })), [{ id: other, rank: 0 }]);
  });

  it("closes the gap a deleted tile leaves behind", async () => {
    const tabId = await createTab("Delete gap");
    const a = await createTile(tabId, "A");
    const b = await createTile(tabId, "B");
    const c = await createTile(tabId, "C");
    await rankTile(a, 2); // [b, c, a]

    const deleted = await request(api.base, "DELETE", `/api/tiles/${c}`, { cookie });
    assert.equal(deleted.status, 200);
    // Removing the middle tile renumbers the tab: b stays 0, a moves up to 1.
    assert.deepEqual((await tileOrder(tabId)).map((row) => ({ id: row.id, rank: row.rank })), [
      { id: b, rank: 0 },
      { id: a, rank: 1 },
    ]);
  });

  it("rejects non-integer ranks and unknown tiles", async () => {
    const tabId = await createTab("Bad tile ranks");
    const tileId = await createTile(tabId);
    for (const rank of [0.5, "2", null, [], undefined]) {
      const response = await rankTile(tileId, rank);
      assert.equal(response.status, 400, `rank ${JSON.stringify(rank)} was accepted`);
      assert.match(response.json.error, /rank must be an integer/);
    }
    // An integer rank on an unknown tile is the 404 (the tile's tab scopes the renumbering).
    const missing = await rankTile(999_999, 0);
    assert.equal(missing.status, 404);
    assert.match(missing.json.error, /tile not found/);
    // A malformed id in the path is a 400.
    const bad = await request(api.base, "POST", "/api/tiles/x/rank", { body: { rank: 0 }, cookie });
    assert.equal(bad.status, 400);
  });
});
