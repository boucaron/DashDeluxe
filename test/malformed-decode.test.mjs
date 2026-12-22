// Malformed percent-encoding in request-derived input (cookie values, :id path params) must be
// treated as the non-error case it is — an absent session or an unmatched route — not a URIError
// that escapes as a 500 with the internal message.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, openDb, request, startApiServer } from "./support/harness.mjs";

let db;
let api;

before(async () => {
  db = openDb();
  api = await startApiServer(db);
});

after(async () => {
  await api.close();
  db.close();
  cleanupDataDir();
});

describe("malformed percent-encoding", () => {
  it("treats a malformed dd_session cookie as no session (401, not 500)", async () => {
    const response = await request(api.base, "GET", "/api/audit", { cookie: "dd_session=%zz" });
    assert.equal(response.status, 401);
    assert.match(response.json.error, /authentication required/);
  });

  it("reports an unauthenticated session state for a malformed cookie", async () => {
    const response = await request(api.base, "GET", "/api/session", { cookie: "dd_session=%zz" });
    assert.equal(response.status, 200);
    assert.equal(response.json.authenticated, false);
  });

  it("matches no route for a malformed :id path param (404, not 500)", async () => {
    const response = await request(api.base, "DELETE", "/api/tabs/%zz");
    assert.equal(response.status, 404);
    assert.match(response.json.error, /unknown API route/);
  });
});
