// Migrations: version tracking on an empty database, re-opening without re-applying, the
// tiles.degraded_ms CHECK range and its integer rule, the rebuild migration 005 performs above
// version 4, and tile_status' cascade with its tile.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, migrationFiles, migrationsDir, openDb, openSchemaAt } from "./support/harness.mjs";

// Taken from the migration files, so adding 006 does not break this expectation.
const latestVersion = Math.max(
  ...migrationFiles.map((file) => Number(file.split("_")[0])),
);

// The column cap, read from migration 003 so the test does not keep a second copy of it.
const thresholdCap = Number(fs.readFileSync(path.join(migrationsDir, "003_tile_degraded_ms.sql"), "utf8")
  .match(/degraded_ms <= (\d+)/)[1]);

let db;

/** Applies one migration file to a connection, each in its own transaction the way server/db.js'
 *  runner does: a file that fails leaves the database exactly as it was, user_version included. */
function applyMigration(target, file) {
  const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
  target.exec("BEGIN IMMEDIATE");
  try {
    target.exec(sql);
    target.exec("COMMIT");
  } catch (error) {
    target.exec("ROLLBACK");
    throw error;
  }
}

// This test process gets a fresh temp data dir, so the first open sees an empty database file.
before(() => {
  db = openDb();
});

after(() => {
  db.close();
  cleanupDataDir();
});

describe("migrations", () => {
  it(`applies every migration to an empty database and reaches user_version ${latestVersion}`, () => {
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, latestVersion);

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => row.name)
      .sort();
    assert.deepEqual(tables, [
      "admin_auth", "audit_log", "icon_assets", "servers", "sessions",
      "settings", "tabs", "tile_status", "tiles",
    ]);

    // Seed data lands with migration 001: the UI is never empty on a first run.
    assert.equal(db.prepare("SELECT count(*) AS c FROM tabs").get().c, 2);
    assert.equal(db.prepare("SELECT count(*) AS c FROM admin_auth").get().c, 0);
    assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'app_name'").get().value, "DashDeluxe");
  });

  it("does not re-apply migrations when the same file is opened again", () => {
    const reopened = openDb();
    try {
      assert.equal(reopened.prepare("PRAGMA user_version").get().user_version, latestVersion);
      // Migration 004 converts a milliseconds interval row into seconds; re-running it must not
      // touch the seeded settings or duplicate rows.
      assert.equal(reopened.prepare("SELECT count(*) AS c FROM settings").get().c, 2);
      assert.equal(reopened.prepare("SELECT count(*) AS c FROM tabs").get().c, 2);
      assert.equal(reopened.prepare("SELECT count(*) AS c FROM tiles").get().c, 3);
      assert.deepEqual(
        reopened.prepare("PRAGMA table_info(tile_status)").all().map((row) => row.name),
        ["tile_id", "state", "probe", "status_code", "latency_ms", "detail", "checked_at", "degraded_ms"],
      );
    } finally {
      reopened.close();
    }
  });

  it("rejects thresholds below 1 or above the cap, and accepts NULL and a valid value", () => {
    assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
    const insert = db.prepare(
      "INSERT INTO tiles (tab_id, label, icon, url, degraded_ms, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1, 1)",
    );

    for (const value of [0, -5, thresholdCap + 1]) {
      assert.throws(() => insert.run(1, "Tile", "mdi-server", "http://localhost/", value), /degraded_ms/, `accepted ${value}`);
    }

    const seededTiles = db.prepare("SELECT count(*) AS c FROM tiles").get().c;
    insert.run(1, "Default threshold", "mdi-server", "http://localhost/", null);
    insert.run(1, "Custom threshold", "mdi-server", "http://localhost/", 400);
    // node:sqlite hands back null-prototype rows, so read the fields into plain objects.
    const rows = db.prepare("SELECT label, degraded_ms FROM tiles WHERE label IN ('Default threshold', 'Custom threshold')")
      .all()
      .map((row) => ({ label: row.label, degraded_ms: row.degraded_ms }));
    assert.deepEqual(rows, [{ label: "Default threshold", degraded_ms: null }, { label: "Custom threshold", degraded_ms: 400 }]);
    assert.equal(db.prepare("SELECT count(*) AS c FROM tiles").get().c, seededTiles + 2);

    // Migration 005 closed the affinity gap: INTEGER affinity keeps a fractional value as REAL and
    // 1.5 satisfies ">= 1", so the CHECK now also demands typeof() = 'integer'.
    assert.throws(() => insert.run(1, "Fractional threshold", "mdi-server", "http://localhost/", 1.5), /degraded_ms/);
    assert.throws(() => db.prepare("UPDATE tiles SET degraded_ms = ? WHERE label = 'Custom threshold'").run(900.25), /degraded_ms/);

    // An integral value stored as a float is fine: SQLite converts it to an integer itself.
    db.prepare("UPDATE tiles SET degraded_ms = ? WHERE label = 'Custom threshold'").run(400.0);
    assert.equal(db.prepare("SELECT typeof(degraded_ms) AS t FROM tiles WHERE label = 'Custom threshold'").get().t, "integer");
  });

  it("rebuilds tiles above version 4 and keeps every row, index and foreign key", () => {
    const legacy = openSchemaAt(4, "integer-threshold");
    try {
      assert.equal(legacy.prepare("PRAGMA user_version").get().user_version, 4);
      // Rows the rebuilt CHECK would refuse: two fractional thresholds beside a whole one and a NULL.
      const write = legacy.prepare(
        "INSERT INTO tiles (tab_id, label, icon, url, rank, created_at, updated_at, degraded_ms) VALUES (1, ?, 'mdi-server', ?, ?, 7, 8, ?)",
      );
      write.run("Fractional", "http://localhost/a", 0, 1.5);
      write.run("Half up", "http://localhost/b", 1, 250.5);
      write.run("Whole", "http://localhost/c", 2, 400);
      write.run("Inherited", "http://localhost/d", 3, null);
      legacy.exec(
        `INSERT INTO tile_status (tile_id, state, probe, status_code, latency_ms, degraded_ms, detail, checked_at)
         VALUES ((SELECT id FROM tiles WHERE label = 'Fractional'), 'degraded', 'host', 200, 900, 400, NULL, 9),
                ((SELECT id FROM tiles WHERE label = 'Inherited'),  'up',       'host', 200, 12,  NULL, NULL, 10)`,
      );

      applyMigration(legacy, "005_tile_degraded_ms_integer.sql");

      assert.equal(legacy.prepare("PRAGMA user_version").get().user_version, 5);
      // The four rows written above, plus the three migration 001 seeds: nothing was lost or duplicated.
      assert.equal(legacy.prepare("SELECT count(*) AS c FROM tiles").get().c, 7);
      const tiles = legacy.prepare(
        `SELECT label, rank, url, created_at, updated_at, degraded_ms, typeof(degraded_ms) AS stored
           FROM tiles WHERE label IN ('Fractional', 'Half up', 'Whole', 'Inherited') ORDER BY rank`,
      ).all().map((row) => ({ ...row }));
      assert.deepEqual(tiles, [
        { label: "Fractional", rank: 0, url: "http://localhost/a", created_at: 7, updated_at: 8, degraded_ms: 2, stored: "integer" },
        { label: "Half up", rank: 1, url: "http://localhost/b", created_at: 7, updated_at: 8, degraded_ms: 251, stored: "integer" },
        { label: "Whole", rank: 2, url: "http://localhost/c", created_at: 7, updated_at: 8, degraded_ms: 400, stored: "integer" },
        { label: "Inherited", rank: 3, url: "http://localhost/d", created_at: 7, updated_at: 8, degraded_ms: null, stored: "null" },
      ]);

      // Dropping the parent table cascades into tile_status, so these two rows only survive because
      // the migration stages them first. Read through the join, so a row attached to the wrong tile fails.
      assert.deepEqual(
        legacy.prepare(
          `SELECT t.label, s.state, s.probe, s.status_code, s.latency_ms, s.degraded_ms, s.checked_at
             FROM tile_status s JOIN tiles t ON t.id = s.tile_id ORDER BY s.tile_id`,
        ).all().map((row) => ({ ...row })),
        [
          { label: "Fractional", state: "degraded", probe: "host", status_code: 200, latency_ms: 900, degraded_ms: 400, checked_at: 9 },
          { label: "Inherited", state: "up", probe: "host", status_code: 200, latency_ms: 12, degraded_ms: null, checked_at: 10 },
        ],
      );

      // Shape carried over: column order and names, both indexes, every foreign key and its action.
      assert.deepEqual(
        legacy.prepare("PRAGMA table_info(tiles)").all().map((row) => row.name),
        ["id", "tab_id", "server_id", "label", "action_kind", "url", "icon", "icon_asset_id", "rank", "created_at", "updated_at", "degraded_ms"],
      );
      assert.deepEqual(
        legacy.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tiles' ORDER BY name").all()
          .map((row) => row.name),
        ["idx_tiles_server", "idx_tiles_tab_rank"],
      );
      assert.deepEqual(
        legacy.prepare("PRAGMA foreign_key_list(tiles)").all()
          .map((row) => `${row.table}.${row.to} ON DELETE ${row.on_delete}`),
        ["icon_assets.id ON DELETE SET NULL", "servers.id ON DELETE SET NULL", "tabs.id ON DELETE CASCADE"],
      );
      assert.deepEqual(
        legacy.prepare("PRAGMA foreign_key_list(tile_status)").all()
          .map((row) => `${row.table}.${row.to} ON DELETE ${row.on_delete}`),
        ["tiles.id ON DELETE CASCADE"],
      );
      // No leftovers of the staging table, and nothing orphaned.
      assert.equal(legacy.prepare("SELECT count(*) AS c FROM sqlite_master WHERE name = 'tile_status_staged'").get().c, 0);
      assert.deepEqual(legacy.prepare("PRAGMA foreign_key_check").all(), []);

      // The rebuilt table refuses what the old one let through, and still takes a valid value.
      assert.throws(() => legacy.prepare("UPDATE tiles SET degraded_ms = ? WHERE label = 'Whole'").run(1.5), /degraded_ms/);
      legacy.prepare("UPDATE tiles SET degraded_ms = NULL WHERE label = 'Whole'").run();
      assert.equal(legacy.prepare("SELECT degraded_ms AS d FROM tiles WHERE label = 'Whole'").get().d, null);
    } finally {
      legacy.close();
    }
  });

  it("keeps both foreign key behaviours working after the rebuild", () => {
    const legacy = openSchemaAt(4, "cascade-after-rebuild");
    try {
      applyMigration(legacy, "005_tile_degraded_ms_integer.sql");

      // ON DELETE CASCADE from tiles to tile_status.
      const tileId = legacy.prepare("SELECT id FROM tiles WHERE label = 'Example: docs'").get().id;
      legacy.prepare("INSERT INTO tile_status (tile_id, state, checked_at) VALUES (?, 'up', 1)").run(tileId);
      assert.equal(legacy.prepare("SELECT count(*) AS c FROM tile_status WHERE tile_id = ?").get(tileId).c, 1);

      legacy.prepare("DELETE FROM tiles WHERE id = ?").run(tileId);
      assert.equal(legacy.prepare("SELECT count(*) AS c FROM tile_status WHERE tile_id = ?").get(tileId).c, 0);

      // ON DELETE SET NULL from tiles to servers.
      const serverId = legacy.prepare("SELECT id FROM servers ORDER BY id LIMIT 1 OFFSET 1").get().id;
      const withServer = legacy.prepare("SELECT id FROM tiles WHERE server_id = ? ORDER BY id LIMIT 1").get(serverId);
      assert.ok(withServer, "no seeded tile points at a server");
      legacy.prepare("DELETE FROM servers WHERE id = ?").run(serverId);
      assert.equal(legacy.prepare("SELECT server_id AS s FROM tiles WHERE id = ?").get(withServer.id).s, null);

      // And the rebuilt table still orders through its recreated index: tab 1 keeps only the tile
      // that was not deleted above, in its seeded rank order.
      assert.deepEqual(
        legacy.prepare("SELECT label FROM tiles WHERE tab_id = 1 ORDER BY rank, id").all().map((row) => row.label),
        ["Example: local dashboard"],
      );
    } finally {
      legacy.close();
    }
  });

  it("deletes tile_status rows with their tile", () => {
    const tileId = db.prepare("SELECT id FROM tiles WHERE label = 'Custom threshold'").get().id;
    db.prepare(
      `INSERT INTO tile_status (tile_id, state, status_code, latency_ms, degraded_ms, checked_at)
       VALUES (?, 'degraded', 200, 900, 400, 1)`,
    ).run(tileId);
    assert.equal(db.prepare("SELECT count(*) AS c FROM tile_status").get().c, 1);

    db.prepare("DELETE FROM tiles WHERE id = ?").run(tileId);
    assert.equal(db.prepare("SELECT count(*) AS c FROM tile_status WHERE tile_id = ?").get(tileId).c, 0);
  });
});
