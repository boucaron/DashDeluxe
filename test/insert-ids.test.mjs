// Create endpoints return the id of the row they inserted: the handler uses the statement's
// result.lastInsertRowid instead of re-querying max(id) after the commit, so the returned id
// can never name another row. Each case checks the id against the row actually stored.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, createOwner, openDb, request, startApiServer } from "./support/harness.mjs";

const PASSWORD = "insert-ids-test-password";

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

describe("create endpoints return the inserted row's id", () => {
  it("POST /api/tabs returns the new tab's id", async () => {
    const response = await request(api.base, "POST", "/api/tabs", { body: { label: "New tab" }, cookie });
    assert.equal(response.status, 201);
    const row = db.prepare("SELECT label FROM tabs WHERE id = ?").get(response.json.id);
    assert.ok(row, `returned id ${response.json.id} does not match a tabs row`);
    assert.equal(row.label, "New tab");
  });

  it("POST /api/servers returns the new server's id", async () => {
    const response = await request(api.base, "POST", "/api/servers", { body: { name: "backup" }, cookie });
    assert.equal(response.status, 201);
    const row = db.prepare("SELECT name FROM servers WHERE id = ?").get(response.json.id);
    assert.ok(row, `returned id ${response.json.id} does not match a servers row`);
    assert.equal(row.name, "backup");
  });

  it("POST /api/tiles returns the new tile's id", async () => {
    const tab = await request(api.base, "POST", "/api/tabs", { body: { label: "Tile host" }, cookie });
    const response = await request(api.base, "POST", "/api/tiles", {
      body: { tab_id: tab.json.id, label: "Probe me", url: "https://probe.local/", icon: "mdi-server" },
      cookie,
    });
    assert.equal(response.status, 201);
    const row = db.prepare("SELECT label, url FROM tiles WHERE id = ?").get(response.json.id);
    assert.ok(row, `returned id ${response.json.id} does not match a tiles row`);
    assert.equal(row.label, "Probe me");
    assert.equal(row.url, "https://probe.local/");
  });

  it("sequential creates return distinct, ascending ids", async () => {
    const ids = [];
    for (const label of ["one", "two", "three", "four", "five"]) {
      const response = await request(api.base, "POST", "/api/tabs", { body: { label }, cookie });
      assert.equal(response.status, 201);
      ids.push(response.json.id);
    }
    assert.equal(new Set(ids).size, ids.length, `ids are not distinct: ${ids.join(",")}`);
    for (let i = 1; i < ids.length; i += 1) {
      assert.ok(ids[i] > ids[i - 1], `ids are not ascending: ${ids.join(",")}`);
    }
  });
});
