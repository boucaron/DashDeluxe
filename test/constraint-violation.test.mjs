// SQLite constraint violations must answer 400 with the specific collision text, not 500.
// Regression: the guard matched error.errstr.startsWith("CONSTRAINT"), but node:sqlite's errstr
// is always the generic "constraint failed", so duplicates fell through to the 500 path.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, createOwner, openDb, request, startApiServer } from "./support/harness.mjs";

const PASSWORD = "constraint-test-password";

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

describe("constraint violations", () => {
  it("answers 400 with the collision text when a duplicate server name is created", async () => {
    const id = await createServer("Proxmox");

    const duplicate = await request(api.base, "POST", "/api/servers", { body: { name: "Proxmox" }, cookie });
    assert.equal(duplicate.status, 400, `duplicate create answered ${duplicate.status}: ${JSON.stringify(duplicate.json)}`);
    // The client sees which constraint collided, not a generic internal error.
    assert.match(duplicate.json.error, /UNIQUE constraint failed: servers\.name/);

    // The refused write did not reach the table.
    assert.equal(db.prepare("SELECT count(*) AS c FROM servers WHERE name = 'Proxmox'").get().c, 1);
    assert.ok(id > 0);
  });

  it("answers 400 with the collision text when a server is renamed onto an existing name", async () => {
    const first = await createServer("Alpha");
    await createServer("Beta");

    const clash = await request(api.base, "PATCH", `/api/servers/${first}`, { body: { name: "Beta" }, cookie });
    assert.equal(clash.status, 400, `rename onto an existing name answered ${clash.status}: ${JSON.stringify(clash.json)}`);
    assert.match(clash.json.error, /UNIQUE constraint failed: servers\.name/);

    // Both rows keep their names (the table may hold other seeded servers).
    assert.equal(db.prepare("SELECT name FROM servers WHERE id = ?").get(first).name, "Alpha");
    assert.equal(db.prepare("SELECT count(*) AS c FROM servers WHERE name = 'Beta'").get().c, 1);
  });
});
