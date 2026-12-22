// Icon upload and delete: the mime gate (415), the magic-byte gate against the declared type
// (415), the 512 KiB size cap (413), the empty-upload refusal, the fallback_icon
// reassignment flow (409 without a fallback, 200 with one), and an orphaned file still
// answering 200 when the delete cannot remove it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { cleanupDataDir, createOwner, openDb, request, startApiServer, tempDataDir } from "./support/harness.mjs";

const PASSWORD = "icon-test-password";
const UPLOAD_LIMIT = 524_288; // mirrors server/api.js's UPLOAD_LIMIT and the icon_assets CHECK

let db;
let api;
let cookie;

// The leading bytes each accepted format must start with, mirroring the signatures in server/api.js.
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const WEBP_SIG = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]);

/** `total` bytes of `kind` starting with that format's signature: signature first, filler after. */
function imageBytes(kind, total) {
  const sig = { png: PNG_SIG, jpeg: JPEG_SIG, webp: WEBP_SIG }[kind];
  assert.ok(total >= sig.length);
  return Buffer.concat([sig, Buffer.alloc(total - sig.length, 1)]);
}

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

/** Posts raw bytes to /api/icons with the given Content-Type header (undefined omits it). */
async function upload(mime, bytes) {
  const headers = { cookie };
  if (mime !== undefined) headers["content-type"] = mime;
  const response = await fetch(`${api.base}/api/icons`, { method: "POST", headers, body: bytes });
  return { status: response.status, json: await response.json() };
}

/** The number of rows in icon_assets, and the filenames present in the uploads folder. */
function assetState() {
  return {
    rows: db.prepare("SELECT id, filename, mime_type, byte_size FROM icon_assets ORDER BY id").all(),
    files: fs.existsSync(path.join(tempDataDir, "uploads"))
      ? fs.readdirSync(path.join(tempDataDir, "uploads")).sort()
      : [],
  };
}

async function createTab(label) {
  const response = await request(api.base, "POST", "/api/tabs", { body: { label }, cookie });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json.id;
}

async function createTile(tabId, extra = {}) {
  const response = await request(api.base, "POST", "/api/tiles", {
    body: { tab_id: tabId, label: "Tile", url: "http://127.0.0.1:9/", icon: "mdi-server", ...extra },
    cookie,
  });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json.id;
}

/** The tile as /api/state reports it. */
async function stateTile(id) {
  const response = await request(api.base, "GET", "/api/state");
  assert.equal(response.status, 200);
  return response.json.tiles.find((tile) => tile.id === id);
}

describe("icon upload", () => {
  it("refuses unsupported mime types with 415, svg named explicitly", async () => {
    const before = assetState();
    const refused = [
      ["image/svg+xml", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")],
      ["image/gif", Buffer.from([0x47, 0x49, 0x46, 0x38])],
      ["text/plain", Buffer.from("not an image")],
      [undefined, Buffer.from("no content type at all")],
    ];
    for (const [mime, bytes] of refused) {
      const response = await upload(mime, bytes);
      assert.equal(response.status, 415, `${mime ?? "<none>"} was accepted`);
    }
    // The svg refusal says why: the bundled font set has no glyph for an uploaded svg.
    const svg = await upload("image/svg+xml", Buffer.from("<svg/>"));
    assert.match(svg.json.error, /svg/);
    // Nothing reached the table or the uploads folder.
    assert.deepEqual(assetState(), before);
  });

  it("rejects bytes that do not match the declared type with 415", async () => {
    const before = assetState();
    // Every pairing of one format's bytes with another format's declared type is refused.
    const mismatched = [
      ["image/png", JPEG_SIG],
      ["image/jpeg", PNG_SIG],
      ["image/webp", JPEG_SIG],
      ["image/png", Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBP")],
    ];
    for (const [mime, bytes] of mismatched) {
      const response = await upload(mime, bytes);
      assert.equal(response.status, 415, `${mime} accepted wrong bytes`);
      assert.match(response.json.error, /does not match/);
    }
    assert.deepEqual(assetState(), before);
  });

  it("accepts png, jpeg and webp, normalizing the header before the lookup", async () => {
    const png = await upload("image/png", imageBytes("png", 64));
    assert.equal(png.status, 201, JSON.stringify(png.json));
    assert.match(png.json.filename, /^icon-[0-9a-f-]+\.png$/);
    assert.equal(png.json.url, `/icons/${png.json.filename}`);

    // A parameter after the mime is ignored, and the header is case-insensitive.
    const jpeg = await upload("IMAGE/JPEG; charset=binary", imageBytes("jpeg", 32));
    assert.equal(jpeg.status, 201, JSON.stringify(jpeg.json));
    assert.match(jpeg.json.filename, /^icon-[0-9a-f-]+\.jpg$/);

    const webp = await upload(" image/webp ", imageBytes("webp", 16));
    assert.equal(webp.status, 201, JSON.stringify(webp.json));
    assert.match(webp.json.filename, /^icon-[0-9a-f-]+\.webp$/);

    // The bytes landed on disk and the row records mime and size.
    const state = assetState();
    assert.equal(state.rows.length, 3);
    assert.deepEqual(state.rows.map((row) => row.mime_type), ["image/png", "image/jpeg", "image/webp"]);
    assert.deepEqual(state.rows.map((row) => row.byte_size), [64, 32, 16]);
    assert.deepEqual(state.files, state.rows.map((row) => row.filename).sort());
    for (const row of state.rows) {
      assert.ok(fs.existsSync(path.join(tempDataDir, "uploads", row.filename)), `${row.filename} missing on disk`);
    }
  });

  it("caps uploads at 512 KiB and refuses an empty body", async () => {
    // Exactly at the cap is stored; the CHECK allows byte_size <= 524288.
    const atCap = await upload("image/png", imageBytes("png", UPLOAD_LIMIT));
    assert.equal(atCap.status, 201, JSON.stringify(atCap.json));
    assert.equal(db.prepare("SELECT byte_size AS s FROM icon_assets WHERE id = ?").get(atCap.json.id).s, UPLOAD_LIMIT);

    // One byte over the cap is refused before the body is read, so no file or row exists.
    const before = assetState();
    const over = await upload("image/png", Buffer.alloc(UPLOAD_LIMIT + 1, 5));
    assert.equal(over.status, 413);
    assert.match(over.json.error, /too large/);
    assert.deepEqual(assetState(), before);

    // A valid mime with no bytes is a 400, not a stored empty asset.
    const empty = await upload("image/png", new Uint8Array(0));
    assert.equal(empty.status, 400);
    assert.match(empty.json.error, /empty/);
    assert.deepEqual(assetState(), before);
  });

  it("requires a session", async () => {
    const anonymous = await fetch(`${api.base}/api/icons`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: imageBytes("png", 16),
    });
    assert.equal(anonymous.status, 401);
  });

  it("lists uploads with their in-use count and URL", async () => {
    const tabId = await createTab("Icon users");
    const tileId = await createTile(tabId);
    const uploaded = await upload("image/png", imageBytes("png", 48));
    assert.equal(uploaded.status, 201);

    // Point the tile at the upload: one field replaces the other.
    const switched = await request(api.base, "PATCH", `/api/tiles/${tileId}`, {
      body: { icon_asset_id: uploaded.json.id },
      cookie,
    });
    assert.equal(switched.status, 200);

    const listed = await request(api.base, "GET", "/api/icons", { cookie });
    assert.equal(listed.status, 200);
    const entry = listed.json.entries.find((row) => row.id === uploaded.json.id);
    assert.ok(entry, "the upload is missing from the list");
    assert.equal(entry.in_use_by, 1);
    assert.equal(entry.url, `/icons/${uploaded.json.filename}`);

    const tile = await stateTile(tileId);
    assert.equal(tile.icon_asset_id, uploaded.json.id);
    assert.equal(tile.icon_url, `/icons/${uploaded.json.filename}`);
  });
});

describe("icon delete", () => {
  it("refuses to delete an in-use icon without a fallback (409), naming the tile count", async () => {
    const tabId = await createTab("Fallback needed");
    const first = await createTile(tabId);
    const second = await createTile(tabId);
    const uploaded = await upload("image/png", imageBytes("png", 24));
    assert.equal(uploaded.status, 201);
    for (const tileId of [first, second]) {
      const switched = await request(api.base, "PATCH", `/api/tiles/${tileId}`, {
        body: { icon_asset_id: uploaded.json.id },
        cookie,
      });
      assert.equal(switched.status, 200);
    }

    const refused = await request(api.base, "DELETE", `/api/icons/${uploaded.json.id}`, { cookie });
    assert.equal(refused.status, 409);
    assert.match(refused.json.error, /2 tile\(s\) use this image/);
    assert.match(refused.json.error, /fallback_icon/);
    // The asset and both tiles are untouched by the refused call.
    assert.ok(db.prepare("SELECT id FROM icon_assets WHERE id = ?").get(uploaded.json.id));
    assert.equal((await stateTile(first)).icon_asset_id, uploaded.json.id);

    // A fallback the bundled set has no glyph for is refused with 400.
    const bogus = await request(api.base, "DELETE", `/api/icons/${uploaded.json.id}?fallback_icon=mdi-does-not-exist`, { cookie });
    assert.equal(bogus.status, 400);
    assert.match(bogus.json.error, /unknown icon/);
  });

  it("reassigns every using tile to the fallback, trims it, and removes the file", async () => {
    const tabId = await createTab("Fallback applied");
    const tileIds = [await createTile(tabId), await createTile(tabId)];
    const uploaded = await upload("image/png", imageBytes("png", 20));
    assert.equal(uploaded.status, 201);
    for (const tileId of tileIds) {
      const switched = await request(api.base, "PATCH", `/api/tiles/${tileId}`, {
        body: { icon_asset_id: uploaded.json.id },
        cookie,
      });
      assert.equal(switched.status, 200);
    }
    const filePath = path.join(tempDataDir, "uploads", uploaded.json.filename);

    // Whitespace around the fallback name is trimmed, as every other string field is.
    const deleted = await request(api.base, "DELETE", `/api/icons/${uploaded.json.id}?fallback_icon=%20mdi-server%20`, { cookie });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
    assert.equal(deleted.json.reassigned_tiles, 2);

    for (const tileId of tileIds) {
      const tile = await stateTile(tileId);
      assert.equal(tile.icon, "mdi-server");
      assert.equal(tile.icon_asset_id, null);
      assert.equal(tile.icon_url, null);
    }
    // The row, the list entry and the file are all gone.
    assert.equal(db.prepare("SELECT count(*) AS c FROM icon_assets WHERE id = ?").get(uploaded.json.id).c, 0);
    assert.equal(fs.existsSync(filePath), false);
    const listed = await request(api.base, "GET", "/api/icons", { cookie });
    assert.equal(listed.json.entries.some((row) => row.id === uploaded.json.id), false);
  });

  it("deletes an unused icon outright and 404s for an unknown id", async () => {
    const uploaded = await upload("image/png", imageBytes("png", 12));
    assert.equal(uploaded.status, 201);

    // No tiles use it: a fallback is neither needed nor applied.
    const deleted = await request(api.base, "DELETE", `/api/icons/${uploaded.json.id}?fallback_icon=mdi-server`, { cookie });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.reassigned_tiles, 0);
    assert.equal(fs.existsSync(path.join(tempDataDir, "uploads", uploaded.json.filename)), false);

    const missing = await request(api.base, "DELETE", "/api/icons/999999", { cookie });
    assert.equal(missing.status, 404);
    assert.match(missing.json.error, /icon not found/);
  });

  it("answers 200 and logs the orphaned path when the file cannot be removed", async () => {
    const uploaded = await upload("image/png", imageBytes("png", 16));
    assert.equal(uploaded.status, 201);
    const filePath = path.join(tempDataDir, "uploads", uploaded.json.filename);

    // The API server runs in this process, so mocking fs.rmSync covers the delete handler.
    mock.method(fs, "rmSync", () => { throw Object.assign(new Error("permission denied"), { code: "EPERM" }); });
    const logged = mock.method(console, "error", () => {});
    let response;
    try {
      response = await request(api.base, "DELETE", `/api/icons/${uploaded.json.id}`, { cookie });
    } finally {
      mock.reset();
    }

    // The row delete is committed before the file removal, so the client still gets 200.
    assert.equal(response.status, 200, JSON.stringify(response.json));
    assert.equal(response.json.reassigned_tiles, 0);
    assert.equal(db.prepare("SELECT count(*) AS c FROM icon_assets WHERE id = ?").get(uploaded.json.id).c, 0);
    // The file stays behind and the path is logged, instead of a 500.
    assert.ok(fs.existsSync(filePath), "the orphaned file should still be on disk");
    const messages = logged.mock.calls.map((call) => call.arguments.join(" "));
    assert.ok(messages.some((message) => message.includes(filePath)),
      `no log mentioning the orphaned path: ${JSON.stringify(messages)}`);
  });
});
