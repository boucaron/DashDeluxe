// The servers CRUD endpoints beyond the duplicate-name clash: GET /api/servers is public and
// lists { id, name } ordered by name; PATCH renames one (name is always required); DELETE
// removes one and the tiles that referenced it keep existing with their server detached,
// because servers.id is REFERENCES ... ON DELETE SET NULL and foreign_keys is on.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, createOwner, openDb, request, startApiServer } from "./support/harness.mjs";

const PASSWORD = "servers-test-password";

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

/** Creates a server through the API and returns its id. */
async function createServer(name) {
  const response = await request(api.base, "POST", "/api/servers", { body: { name }, cookie });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json.id;
}

describe("GET /api/servers", () => {
  it("lists every server with its id and name, ordered by name, without a session", async () => {
    const created = await createServer("zeta-box");

    // The route is marked auth: false, like /api/state: no cookie is needed to read the list.
    const response = await request(api.base, "GET", "/api/servers");
    assert.equal(response.status, 200);

    const names = response.json.servers.map((server) => server.name);
    assert.ok(names.includes("zeta-box"), "the created server is missing from the list");
    // The migration 001 seed data is there too, and the list is ordered by name.
    assert.ok(names.includes("nas") && names.includes("hypervisor"), "the seeded servers are missing");
    assert.deepEqual(names, [...names].sort());

    // Each entry carries exactly the documented shape: a positive integer id and a name.
    for (const server of response.json.servers) {
      assert.deepEqual(Object.keys(server).sort(), ["id", "name"]);
      assert.ok(Number.isInteger(server.id) && server.id > 0);
    }
    assert.ok(created > 0);
  });
});

describe("PATCH /api/servers/:id", () => {
  it("renames a server and the new name is listed afterwards", async () => {
    const id = await createServer("old-name");

    const renamed = await request(api.base, "PATCH", `/api/servers/${id}`, { body: { name: "new-name" }, cookie });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
    assert.deepEqual(renamed.json, { ok: true });

    const listed = await request(api.base, "GET", "/api/servers");
    assert.ok(
      listed.json.servers.some((server) => server.id === id && server.name === "new-name"),
      "the rename did not reach the list",
    );
  });

  it("answers 404 for an unknown id", async () => {
    const missing = await request(api.base, "PATCH", "/api/servers/999999", { body: { name: "whatever" }, cookie });
    assert.equal(missing.status, 404);
    assert.match(missing.json.error, /server not found/);
  });

  it("rejects a missing, empty or over-long name and keeps the stored one", async () => {
    const id = await createServer("kept");

    // name is required on every call: unlike the other PATCH endpoints there is no partial update.
    const missing = await request(api.base, "PATCH", `/api/servers/${id}`, { body: {}, cookie });
    assert.equal(missing.status, 400);
    assert.match(missing.json.error, /name is required/);

    const blank = await request(api.base, "PATCH", `/api/servers/${id}`, { body: { name: "   " }, cookie });
    assert.equal(blank.status, 400);
    assert.match(blank.json.error, /name is required/);

    const long = await request(api.base, "PATCH", `/api/servers/${id}`, { body: { name: "x".repeat(101) }, cookie });
    assert.equal(long.status, 400);
    assert.match(long.json.error, /name must be at most 100 characters/);

    // None of the refused writes reached the row.
    const listed = await request(api.base, "GET", "/api/servers");
    assert.ok(listed.json.servers.some((server) => server.id === id && server.name === "kept"));
  });
});

describe("DELETE /api/servers/:id", () => {
  it("deletes the server and leaves its tiles behind with the reference detached", async () => {
    const tab = await request(api.base, "POST", "/api/tabs", { body: { label: "Delete host" }, cookie });
    const serverId = await createServer("doomed");
    const tile = await request(api.base, "POST", "/api/tiles", {
      body: { tab_id: tab.json.id, label: "On doomed", url: "https://doomed.local/", icon: "mdi-server", server_id: serverId },
      cookie,
    });
    assert.equal(tile.status, 201, JSON.stringify(tile.json));
    const tileId = tile.json.id;

    const deleted = await request(api.base, "DELETE", `/api/servers/${serverId}`, { cookie });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
    assert.deepEqual(deleted.json, { ok: true });

    // Gone from the public list and from the table.
    const listed = await request(api.base, "GET", "/api/servers");
    assert.equal(listed.json.servers.some((server) => server.id === serverId), false);
    assert.equal(db.prepare("SELECT count(*) AS c FROM servers WHERE id = ?").get(serverId).c, 0);

    // The tile survives: no explicit tile update runs, the ON DELETE SET NULL foreign key
    // detaches it, and /api/state reports the reference as null.
    const state = await request(api.base, "GET", "/api/state");
    const surviving = state.json.tiles.find((row) => row.id === tileId);
    assert.ok(surviving, "the tile was removed along with the server");
    assert.equal(surviving.server_id, null);
    assert.equal(surviving.server_name, null);
  });

  it("answers 404 for an unknown id", async () => {
    const missing = await request(api.base, "DELETE", "/api/servers/999999", { cookie });
    assert.equal(missing.status, 404);
    assert.match(missing.json.error, /server not found/);
  });
});
