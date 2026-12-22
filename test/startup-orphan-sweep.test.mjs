// Files left in the uploads folder that no icon_assets row references — a crash between writing
// an uploaded icon and committing its row leaves exactly these — are removed by the startup
// sweep. The sweep function is called directly: server/index.js runs it once after open()
// (migrations included) and before the server listens, and the harness's temp data dir is what
// the server modules resolve uploadsDir from.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it, mock } from "node:test";
import { cleanupDataDir, openDb, tempDataDir } from "./support/harness.mjs";

// server/db.js reads DASHDELUXE_DATA_DIR when it is evaluated, and the harness sets that
// variable before its own imports; api.js (which resolves uploadsDir through db.js) is imported
// only after the harness has run, the same way setup-localhost.test.mjs loads api.js.
const { sweepOrphanUploads } = await import("../server/api.js");

after(() => cleanupDataDir());

/** Inserts an icon_assets row the way uploadIcon's commit does. */
function seedAsset(db, filename) {
  db.prepare("INSERT INTO icon_assets (filename, mime_type, byte_size, created_at) VALUES (?, 'image/png', 16, ?)")
    .run(filename, Date.now());
}

describe("startup orphan sweep", () => {
  it("removes the file no row references, keeps the referenced ones, and logs the removal", () => {
    const db = openDb();
    try {
      seedAsset(db, "icon-referenced.png");
      const uploads = path.join(tempDataDir, "uploads");
      const referenced = path.join(uploads, "icon-referenced.png");
      const orphan = path.join(uploads, "icon-orphan.png");
      fs.writeFileSync(referenced, Buffer.alloc(16));
      fs.writeFileSync(orphan, Buffer.alloc(16));

      const logged = mock.method(console, "log", () => {});
      try {
        sweepOrphanUploads(db);
      } finally {
        mock.reset();
      }

      assert.equal(fs.existsSync(referenced), true, "a referenced file must survive the sweep");
      assert.equal(fs.existsSync(orphan), false, "the orphaned file must be removed");
      const messages = logged.mock.calls.map((call) => call.arguments.join(" "));
      assert.ok(messages.some((message) => message.includes(orphan)),
        `no log mentioning the removed orphan: ${JSON.stringify(messages)}`);
    } finally {
      db.close();
    }
  });

  it("leaves the folder untouched, and silent, when every file is referenced", () => {
    const db = openDb();
    try {
      seedAsset(db, "icon-kept.png");
      const kept = path.join(tempDataDir, "uploads", "icon-kept.png");
      fs.writeFileSync(kept, Buffer.alloc(16));

      const logged = mock.method(console, "log", () => {});
      try {
        sweepOrphanUploads(db);
      } finally {
        mock.reset();
      }

      assert.equal(fs.existsSync(kept), true);
      assert.equal(logged.mock.calls.length, 0, "nothing removed means nothing logged");
    } finally {
      db.close();
    }
  });
});
