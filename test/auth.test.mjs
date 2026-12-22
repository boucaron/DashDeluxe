// Auth: the first-run setup hashes the password, sessions store only a token hash, wrong passwords
// are rejected, unauthenticated calls to admin routes get 401, and an expired session is refused.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, describe, it } from "node:test";
import { verifyPassword } from "../server/auth.js";
import { cleanupDataDir, createOwner, openDb, request, sessionCookie, startApiServer } from "./support/harness.mjs";

const PASSWORD = "owner-test-password";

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

/** The token itself out of a `dd_session=...` cookie value. */
function bearer(cookie) {
  return cookie.slice("dd_session=".length);
}

/** The stored SHA-256 hex digest of a bearer token, matching auth.js' hashToken. */
function tokenHash(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

describe("auth", () => {
  it("stores a scrypt hash on setup, never the password", async () => {
    const row = db.prepare("SELECT password_hash FROM admin_auth WHERE id = 1").get();
    assert.notEqual(row.password_hash, PASSWORD);
    assert.match(row.password_hash, /^scrypt:16384:8:1:[0-9a-f]+:[0-9a-f]+$/);
    assert.equal(await verifyPassword(PASSWORD, row.password_hash), true);
    assert.equal(await verifyPassword("some other password", row.password_hash), false);
  });

  it("stores the session token only as its hash", () => {
    const token = bearer(cookie);
    const stored = db.prepare("SELECT token_hash FROM sessions WHERE token_hash = ?").get(tokenHash(token));
    assert.ok(stored, "no row keyed by the token's hash");
    assert.equal(stored.token_hash.length, 64);
    // The raw token appears nowhere in the table.
    assert.equal(db.prepare("SELECT count(*) AS c FROM sessions WHERE token_hash = ?").get(token).c, 0);
  });

  it("rejects a wrong password and creates no session", async () => {
    const sessionsBefore = db.prepare("SELECT count(*) AS c FROM sessions").get().c;
    const response = await request(api.base, "POST", "/api/login", { body: { password: "wrong password" } });
    assert.equal(response.status, 401);
    assert.match(response.json.error, /invalid password/);
    assert.equal(sessionCookie(response.setCookies), null);
    assert.equal(db.prepare("SELECT count(*) AS c FROM sessions").get().c, sessionsBefore);
  });

  it("answers 401 to authenticated-only routes without a session", async () => {
    const adminCalls = [
      ["GET", "/api/audit"],
      ["GET", "/api/probe-settings"],
      ["POST", "/api/tabs"],
      ["PATCH", "/api/settings"],
      ["DELETE", "/api/tiles/1"],
    ];
    for (const [method, pathname] of adminCalls) {
      // Auth is checked before the handler runs, so an empty call is enough to prove the 401.
      const anonymous = await request(api.base, method, pathname, { cookie: "dd_session=nope" });
      assert.equal(anonymous.status, 401, `${method} ${pathname}`);
      assert.match(anonymous.json.error, /authentication required/);
    }

    // The same route with the owner's cookie gets through.
    const allowed = await request(api.base, "GET", "/api/audit", { cookie });
    assert.equal(allowed.status, 200);
    assert.ok(Array.isArray(allowed.json.entries));
  });

  it("refuses a session past its expiry and drops its row", async () => {
    const login = await request(api.base, "POST", "/api/login", { body: { password: PASSWORD } });
    assert.equal(login.status, 200);
    const fresh = sessionCookie(login.setCookies);
    assert.ok(fresh);

    const expiredHash = tokenHash(bearer(fresh));
    // Time advances by moving the stored expiry into the past; nothing sleeps.
    assert.equal(db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
      .run(Date.now() - 60_000, expiredHash).changes, 1);

    const expired = await request(api.base, "GET", "/api/audit", { cookie: fresh });
    assert.equal(expired.status, 401);
    assert.match(expired.json.error, /authentication required/);
    // sessionFor deletes the expired row rather than leaving it to be purged later.
    assert.equal(db.prepare("SELECT count(*) AS c FROM sessions WHERE token_hash = ?").get(expiredHash).c, 0);

    // The owner's original session is untouched by all that.
    const stillValid = await request(api.base, "GET", "/api/audit", { cookie });
    assert.equal(stillValid.status, 200);
  });
});
