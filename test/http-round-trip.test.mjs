// Round trip through the real entry point: server/index.js on an OS-assigned port against a temp
// data dir, signed in as the owner, a tab and a tile created over HTTP, read back from /api/state,
// then removed again.

import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, openDb, request } from "./support/harness.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const PASSWORD = "round-trip-password";

let server;
let base;

before(async () => {
  // The temp data dir comes from the harness, which sets DASHDELUXE_DATA_DIR before server/db.js is
  // evaluated; the child inherits it, so nothing here touches data/ in the checkout.
  const seedless = openDb();
  // The seeded example tiles point at other machines, and the child probes every link tile on its
  // first pass. Clearing them keeps that pass empty and the test free of network waits.
  seedless.exec("DELETE FROM tiles");
  seedless.close();

  server = await startServer();
  base = server.base;
});

after(async () => {
  if (server) await stopServer(server);
  cleanupDataDir();
});

/** Spawns server/index.js with PORT=0 and resolves once it has printed the port the OS chose. */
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
      resolve({ child, base: `http://127.0.0.1:${match[1]}` });
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.once("exit", (code) => {
      clearTimeout(giveUp);
      reject(new Error(`server exited with code ${code}:\n${output}`));
    });
  });
}

/** SIGTERM reaches the graceful shutdown in index.js: probes stop, then the server and database close. */
function stopServer({ child }) {
  return new Promise((resolve) => {
    const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

describe("http round trip", () => {
  it("reports a fresh database as needing setup", async () => {
    const response = await request(base, "GET", "/api/state");
    assert.equal(response.status, 200);
    assert.equal(response.json.needs_setup, true);
    assert.equal(response.json.authenticated, false);
    assert.equal(response.json.app_name, "DashDeluxe");
    assert.deepEqual(response.json.tiles, []);
  });

  it("signs the owner in, creates a tab and tile, reads them back, then cleans up", async () => {
    const setup = await request(base, "POST", "/api/setup", { body: { password: PASSWORD } });
    assert.equal(setup.status, 201);
    const sessionCookie = setup.setCookies.map((header) => header.split(";")[0]).find((pair) => pair.startsWith("dd_session="));
    assert.ok(sessionCookie, "setup did not sign the owner in");

    // A second sign-in proves the stored hash can be checked against a fresh login.
    const logout = await request(base, "POST", "/api/logout", { cookie: sessionCookie });
    assert.equal(logout.status, 200);
    const login = await request(base, "POST", "/api/login", { body: { password: PASSWORD } });
    assert.equal(login.status, 200);
    const cookie = login.setCookies.map((header) => header.split(";")[0]).find((pair) => pair.startsWith("dd_session="));

    const session = await request(base, "GET", "/api/session", { cookie });
    assert.deepEqual(session.json, { authenticated: true });

    const tab = await request(base, "POST", "/api/tabs", { body: { label: "Round trip" }, cookie });
    assert.equal(tab.status, 201);
    const tile = await request(base, "POST", "/api/tiles", {
      body: {
        tab_id: tab.json.id,
        label: "Local service",
        url: "http://127.0.0.1:9/",
        icon: "mdi-server",
        degraded_ms: 250,
      },
      cookie,
    });
    assert.equal(tile.status, 201);

    // Reading the same thing back out of the state endpoint.
    const state = await request(base, "GET", "/api/state");
    assert.equal(state.json.needs_setup, false);
    const tabRow = state.json.tabs.find((row) => row.id === tab.json.id);
    assert.ok(tabRow, "the new tab is missing from /api/state");
    assert.equal(tabRow.label, "Round trip");
    const tileRow = state.json.tiles.find((row) => row.id === tile.json.id);
    assert.ok(tileRow, "the new tile is missing from /api/state");
    assert.equal(tileRow.tab_id, tab.json.id);
    assert.equal(tileRow.label, "Local service");
    assert.equal(tileRow.url, "http://127.0.0.1:9/");
    assert.equal(tileRow.degraded_ms, 250);
    // A bundled icon name renders from the font, so there is no uploaded asset URL.
    assert.equal(tileRow.icon_url, null);
    assert.equal(tileRow.state, null, "no probe has run for this tile yet");

    // Clean up: the tab and its tile are gone from the API and from the database file.
    const deletedTile = await request(base, "DELETE", `/api/tiles/${tile.json.id}`, { cookie });
    assert.equal(deletedTile.status, 200);
    const deletedTab = await request(base, "DELETE", `/api/tabs/${tab.json.id}`, { cookie });
    assert.equal(deletedTab.status, 200);

    const after = await request(base, "GET", "/api/state");
    assert.equal(after.json.tabs.some((row) => row.id === tab.json.id), false);
    assert.deepEqual(after.json.tiles.filter((row) => row.tab_id === tab.json.id), []);
  });
});
