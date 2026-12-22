// The JSON body size cap: readJson reads at most 1 MiB, so an oversized body is a 413 whether
// the limit is known up front (declared content-length) or only while streaming (chunked).

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, createOwner, openDb, request, startApiServer } from "./support/harness.mjs";

const PASSWORD = "body-limit-password";
// server/http.js readJson default: 1024 * 1024 bytes.
const JSON_LIMIT = 1024 * 1024;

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

function tabCount() {
  return db.prepare("SELECT count(*) AS c FROM tabs").get().c;
}

describe("JSON body limit", () => {
  it("rejects a declared body over the limit with 413 before reading it", async () => {
    const before = tabCount();
    // fetch sets content-length for a string body, so the server can reject before a byte is read.
    const response = await fetch(`${api.base}/api/tabs`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ label: "a".repeat(JSON_LIMIT + 100_000) }),
    });
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { error: "request body too large" });
    assert.equal(tabCount(), before, "the rejected body must not create a tab");
  });

  it("rejects a chunked body over the limit with 413", async () => {
    const before = tabCount();
    // A stream body has no content-length: the overrun is only known while reading, and the
    // response still goes out as 413 rather than dropping the connection.
    const chunk = new Uint8Array(128 * 1024).fill(0x61); // "a"
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 12; i += 1) controller.enqueue(chunk); // 1.5 MiB total
        controller.close();
      },
    });
    const response = await fetch(`${api.base}/api/tabs`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: stream,
      duplex: "half",
    });
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { error: "request body too large" });
    assert.equal(tabCount(), before, "the rejected body must not create a tab");
  });

  it("accepts a body just under the limit", async () => {
    // The size fixture pads an unknown field the route ignores, so the per-field length caps
    // cannot interfere: the JSON wrapper adds a few bytes, and the payload stays a clear 500
    // bytes under the cap.
    const payload = JSON.stringify({ label: "Big body", pad: "a".repeat(JSON_LIMIT - 520) });
    assert.ok(payload.length < JSON_LIMIT, "the fixture itself must stay under the limit");

    const response = await fetch(`${api.base}/api/tabs`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: payload,
    });
    const text = await response.text();
    assert.equal(response.status, 201, text.slice(0, 200));
    const created = JSON.parse(text);
    assert.equal(created.id, Number(created.id));

    const deleted = await request(api.base, "DELETE", `/api/tabs/${created.id}`, { cookie });
    assert.equal(deleted.status, 200);
  });
});
