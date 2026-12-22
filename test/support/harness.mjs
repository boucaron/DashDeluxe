// Test support: a throwaway data dir per test process, the API served on an OS-assigned port, and
// small HTTP helpers. Nothing here reads or writes data/ in the checkout, and no port is fixed.

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";

// server/db.js reads DASHDELUXE_DATA_DIR once when it is evaluated, and ESM evaluates a module's
// imports before the importing file's body runs. So the variable is set here, before the imports.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dashdeluxe-test-"));
process.env.DASHDELUXE_DATA_DIR = dataDir;

/** The temp data dir the harness created: server modules resolve paths under it (uploads, db files). */
export const tempDataDir = dataDir;

const { open } = await import("../../server/db.js");
const { handleApi } = await import("../../server/api.js");

/** Opens the temp database: pragmas applied and every migration run, as a first start would. */
export function openDb() {
  return open();
}

/** The folder of numbered migration files, and their names oldest first as the runner reads them. */
export const migrationsDir = path.resolve(import.meta.dirname, "..", "..", "db", "migrations");
export const migrationFiles = fs.readdirSync(migrationsDir).filter((file) => file.endsWith(".sql")).sort();

/** Opens a database in the temp data dir at schema `version`: every migration numbered up to and
 *  including it applied, none above. Rows can then be written that later migrations would refuse,
 *  and one more migration applied to them. cleanupDataDir() removes the file along with the rest. */
export function openSchemaAt(version, name) {
  const db = new DatabaseSync(path.join(dataDir, `schema-${name}-${version}.db`));
  // The same pragma order as server/db.js: foreign keys on before any transaction.
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of migrationFiles) {
    if (Number(file.split("_")[0]) > version) continue;
    db.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
  }
  return db;
}

/** Removes the temp data dir (database, WAL sidecars, uploads). Register it in an after hook. */
export function cleanupDataDir() {
  fs.rmSync(dataDir, { recursive: true, force: true });
}

/** Serves handleApi on 127.0.0.1 with an OS-assigned port. Returns the base URL and a close(). */
export async function startApiServer(db) {
  // handleApi re-arms the probe loop after a probe-settings save; this server runs no loop.
  const probes = { applySettings() {} };
  const server = http.createServer((req, res) => {
    // handleApi takes the request URL the caller parsed, as server/index.js does. The parse sits
    // inside the async wrapper so a target that cannot be parsed rejects into the same 500 path
    // as any other handler failure, the way it did when handleApi parsed it itself.
    void (async () => {
      const url = new URL(req.url, "http://internal");
      await handleApi(req, res, url, db, probes);
    })().catch((error) => {
      console.error("api handler failed:", error);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Creates the owner password through /api/setup (possible only on a first run) and returns its session cookie. */
export async function createOwner(base, password = "test-owner-password") {
  const response = await request(base, "POST", "/api/setup", { body: { password } });
  assert.equal(response.status, 201, `setup failed: ${response.status} ${JSON.stringify(response.json)}`);
  return sessionCookie(response.setCookies);
}

/** Sends one request and returns its status, parsed JSON body and raw set-cookie headers. */
export async function request(base, method, pathname, { body, cookie } = {}) {
  const headers = {};
  if (cookie !== undefined) headers.cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${base}${pathname}`, { method, headers, body: payload });
  return {
    status: response.status,
    json: await response.json(),
    setCookies: response.headers.getSetCookie(),
  };
}

/** The dd_session value out of a response's set-cookie headers, or null when none was set. */
export function sessionCookie(setCookies) {
  for (const header of setCookies) {
    const [pair] = header.split(";");
    if (pair.startsWith("dd_session=")) return pair;
  }
  return null;
}
