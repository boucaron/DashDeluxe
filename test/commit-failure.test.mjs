// Commit failures must not look like success: when COMMIT itself fails (a disk-full or I/O
// error at the worst moment), the transaction rolls back and the client must not see the 200
// or 201 the handler sends after a successful commit. The harness hands the connection
// straight to handleApi, so a proxy around it that throws on exec("COMMIT") while a switch is
// on stands in for the failing commit; every other statement passes through to the real
// connection, and the rollback that follows runs for real.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  cleanupDataDir,
  createOwner,
  migrationFiles,
  openDb,
  openSchemaAt,
  request,
  startApiServer,
} from "./support/harness.mjs";

const PASSWORD = "commit-failure-password";

// The switch the proxy reads: while true, exec("COMMIT") throws instead of committing.
const control = { failCommit: false };

let db;
let api;
let cookie;
let setupDb;
let setupApi;

/** Wraps a connection so exec("COMMIT") throws while control.failCommit is on. */
function failingOnCommit(target) {
  return new Proxy(target, {
    get(t, prop) {
      if (prop === "exec") {
        return (sql) => {
          if (control.failCommit && sql === "COMMIT") throw new Error("disk I/O error");
          return t.exec(sql);
        };
      }
      const value = Reflect.get(t, prop, t);
      return typeof value === "function" ? value.bind(t) : value;
    },
  });
}

before(async () => {
  db = openDb();
  // The seed ships example tabs; ranks are easier to reason about on a clean slate.
  db.exec("DELETE FROM tiles");
  db.exec("DELETE FROM tabs");
  api = await startApiServer(failingOnCommit(db));
  cookie = await createOwner(api.base, PASSWORD);

  // setup only runs before an owner exists, so it gets its own fresh database file at the
  // newest schema; its server routes through the same commit-failure switch.
  const latest = Number(migrationFiles.at(-1).split("_")[0]);
  setupDb = openSchemaAt(latest, "commit-failure");
  setupApi = await startApiServer(failingOnCommit(setupDb));
});

after(async () => {
  await api.close();
  await setupApi.close();
  db.close();
  setupDb.close();
  cleanupDataDir();
});

async function createTab(label) {
  const response = await request(api.base, "POST", "/api/tabs", { body: { label }, cookie });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json.id;
}

async function createTile(tabId, label) {
  const response = await request(api.base, "POST", "/api/tiles", {
    body: { tab_id: tabId, label, url: "http://127.0.0.1:9/", icon: "mdi-server" },
    cookie,
  });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json.id;
}

describe("commit failure", () => {
  it("DELETE /api/audit rolls back and reports no success when COMMIT fails", async () => {
    // createOwner already audited itself; the log is not empty.
    const listed = await request(api.base, "GET", "/api/audit", { cookie });
    assert.ok(listed.json.entries.length > 0);

    control.failCommit = true;
    let failed;
    try {
      failed = await request(api.base, "DELETE", "/api/audit", { cookie });
    } finally {
      control.failCommit = false;
    }
    assert.notEqual(failed.status, 200, "a rolled-back wipe must not report success");
    assert.equal(failed.status, 500);

    // The rollback kept every entry.
    const still = await request(api.base, "GET", "/api/audit", { cookie });
    assert.deepEqual(still.json.entries.map((entry) => entry.id), listed.json.entries.map((entry) => entry.id));

    // The connection is healthy: the same call now commits.
    const cleared = await request(api.base, "DELETE", "/api/audit", { cookie });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.removed, still.json.entries.length);
  });

  it("POST /api/tabs/:id/rank rolls back and reports no success when COMMIT fails", async () => {
    const a = await createTab("Rank A");
    const b = await createTab("Rank B");

    control.failCommit = true;
    let failed;
    try {
      failed = await request(api.base, "POST", `/api/tabs/${a}/rank`, { body: { rank: 1 }, cookie });
    } finally {
      control.failCommit = false;
    }
    assert.notEqual(failed.status, 200, "a rolled-back move must not report success");
    assert.equal(failed.status, 500);

    // Ranks unchanged: a still 0, b still 1.
    const state = await request(api.base, "GET", "/api/state");
    const tabs = state.json.tabs.filter((tab) => tab.id === a || tab.id === b);
    assert.deepEqual(tabs.map((tab) => [tab.id, tab.rank]), [[a, 0], [b, 1]]);

    // The retry commits.
    const moved = await request(api.base, "POST", `/api/tabs/${a}/rank`, { body: { rank: 1 }, cookie });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.rank, 1);
  });

  it("POST /api/tiles/:id/rank rolls back and reports no success when COMMIT fails", async () => {
    const tabId = await createTab("Tile rank commit");
    const a = await createTile(tabId, "A");
    const b = await createTile(tabId, "B");
    const c = await createTile(tabId, "C");

    control.failCommit = true;
    let failed;
    try {
      failed = await request(api.base, "POST", `/api/tiles/${c}/rank`, { body: { rank: 0 }, cookie });
    } finally {
      control.failCommit = false;
    }
    assert.notEqual(failed.status, 200, "a rolled-back move must not report success");
    assert.equal(failed.status, 500);

    // Ranks unchanged: a 0, b 1, c 2.
    const state = await request(api.base, "GET", "/api/state");
    const tiles = state.json.tiles.filter((tile) => tile.tab_id === tabId);
    assert.deepEqual(tiles.map((tile) => [tile.id, tile.rank]), [[a, 0], [b, 1], [c, 2]]);

    // The retry commits.
    const moved = await request(api.base, "POST", `/api/tiles/${c}/rank`, { body: { rank: 0 }, cookie });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.rank, 0);
  });

  it("POST /api/setup rolls back and sets no session cookie when COMMIT fails", async () => {
    control.failCommit = true;
    let failed;
    try {
      failed = await request(setupApi.base, "POST", "/api/setup", { body: { password: PASSWORD } });
    } finally {
      control.failCommit = false;
    }
    assert.notEqual(failed.status, 201, "a rolled-back setup must not report success");
    assert.equal(failed.status, 500);
    assert.deepEqual(failed.setCookies, [], "no session cookie may be set for a rolled-back setup");

    // No owner was created: the retry commits and hands out a session.
    const ok = await request(setupApi.base, "POST", "/api/setup", { body: { password: PASSWORD } });
    assert.equal(ok.status, 201);
    assert.ok(ok.setCookies.some((header) => header.startsWith("dd_session=")));
  });
});
