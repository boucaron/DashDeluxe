// JSON API for DashDeluxe: public state, owner auth, and admin CRUD over tabs, tiles, servers and icons.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { HttpError, isLoopbackAddress, parseCookies, readBody, readJson, sendJson, setSessionCookie, clearSessionCookie } from "./http.js";
import { uploadsDir } from "./db.js";
import { createSession, destroySession, hashPassword, loginThrottled, clearLoginAttempts, purgeExpiredSessions, sessionFor, verifyPassword } from "./auth.js";
import { getSetting, needsSetup, record, setSetting } from "./store.js";
import { probeSettings } from "./probe.js";
import { PROBE_INTERVAL_MAX_S, PROBE_SETTING_FIELDS, PROBE_SETTING_MAX_MS } from "../shared/probe-limits.js";
import { ALL_ICON_NAMES } from "../icons.generated.js";

const UPLOAD_LIMIT = 524288; // matches icon_assets.byte_size CHECK
const MIME_EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
// The first bytes each accepted format must start with: a declared Content-Type is client input,
// so the bytes decide whether the file is what it claims. A signature check only, not a parser.
const SIGNATURE_CHECKS = {
  "image/png": (bytes) => bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  "image/jpeg": (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  "image/webp": (bytes) => bytes.length >= 12
    && bytes.subarray(0, 4).toString("latin1") === "RIFF"
    && bytes.subarray(8, 12).toString("latin1") === "WEBP",
};
// Built once from the generated class list so the save-time check is a Set lookup.
const BUNDLED_ICONS = new Set(ALL_ICON_NAMES);

/** Routes: `auth` marks the ones that require an owner session. */
const ROUTES = [
  { method: "GET", path: "/api/state", auth: false, handler: getState },
  { method: "POST", path: "/api/setup", auth: false, handler: setup },
  { method: "POST", path: "/api/login", auth: false, handler: login },
  { method: "POST", path: "/api/logout", auth: false, handler: logout },
  { method: "GET", path: "/api/session", auth: false, handler: sessionState },
  { method: "GET", path: "/api/audit", auth: true, handler: listAudit },
  { method: "DELETE", path: "/api/audit", auth: true, handler: clearAudit },
  { method: "GET", path: "/api/probe-settings", auth: true, handler: getProbeSettings },
  { method: "PATCH", path: "/api/probe-settings", auth: true, handler: updateProbeSettings },
  { method: "PATCH", path: "/api/settings", auth: true, handler: updateSettings },

  { method: "POST", path: "/api/tabs", auth: true, handler: createTab },
  { method: "PATCH", path: "/api/tabs/:id", auth: true, handler: updateTab },
  { method: "DELETE", path: "/api/tabs/:id", auth: true, handler: deleteTab },
  { method: "POST", path: "/api/tabs/:id/rank", auth: true, handler: setTabRank },

  { method: "POST", path: "/api/tiles", auth: true, handler: createTile },
  { method: "PATCH", path: "/api/tiles/:id", auth: true, handler: updateTile },
  { method: "DELETE", path: "/api/tiles/:id", auth: true, handler: deleteTile },
  { method: "POST", path: "/api/tiles/:id/rank", auth: true, handler: setTileRank },

  { method: "GET", path: "/api/servers", auth: false, handler: listServers },
  { method: "POST", path: "/api/servers", auth: true, handler: createServer },
  { method: "PATCH", path: "/api/servers/:id", auth: true, handler: updateServer },
  { method: "DELETE", path: "/api/servers/:id", auth: true, handler: deleteServer },

  { method: "GET", path: "/api/icons", auth: true, handler: listIcons },
  { method: "POST", path: "/api/icons", auth: true, handler: uploadIcon },
  { method: "DELETE", path: "/api/icons/:id", auth: true, handler: deleteIcon },
];

/** Dispatches one API request. `url` is the request URL the caller already parsed (the entry
 *  point parses req.url once per request); returns true when the path was an API route. */
export async function handleApi(req, res, url, db, probes) {
  if (!url.pathname.startsWith("/api/")) return false;

  const match = findRoute(req.method, url.pathname);
  if (!match) {
    sendJson(res, 404, { error: "unknown API route" });
    return true;
  }

  const cookie = parseCookies(req.headers.cookie).dd_session;
  const session = sessionFor(db, cookie);
  if (match.route.auth && !session) {
    sendJson(res, 401, { error: "authentication required" });
    return true;
  }

  try {
    await match.route.handler({ db, req, res, url, params: match.params, probes });
  } catch (error) {
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message });
      return true;
    }
    // Constraint violations from SQLite are expected input problems, not crashes. node:sqlite
    // throws errors whose errcode is the SQLite result code: the low byte is the primary code,
    // and SQLITE_CONSTRAINT (19) covers UNIQUE (2067), PRIMARY KEY (1555), NOT NULL (275),
    // CHECK (2579) and friends. errstr is always the generic "constraint failed"; the specific
    // text (which column collided) is in error.message.
    if (typeof error.errcode === "number" && (error.errcode & 0xff) === 19) {
      sendJson(res, 400, { error: error.message });
      return true;
    }
    console.error("api error:", error);
    sendJson(res, 500, { error: "internal error" });
  }
  return true;
}

function findRoute(method, pathname) {
  for (const route of ROUTES) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, pathname);
    if (params) return { route, params };
  }
  return null;
}

function matchPath(pattern, pathname) {
  const expected = pattern.split("/").filter(Boolean);
  const actual = pathname.split("/").filter(Boolean);
  if (expected.length !== actual.length) return null;
  const params = {};
  for (let i = 0; i < expected.length; i += 1) {
    if (expected[i].startsWith(":")) {
      try {
        params[expected[i].slice(1)] = decodeURIComponent(actual[i]);
      } catch {
        // A malformed percent-encoding matches no route, so the request gets the 404 below.
        return null;
      }
    } else if (expected[i] !== actual[i]) {
      return null;
    }
  }
  return params;
}

// --- public state and auth ---

function getState({ db, res }) {
  const tabs = db.prepare("SELECT id, label, rank FROM tabs ORDER BY rank, id").all();
  const servers = db.prepare("SELECT id, name FROM servers ORDER BY name").all();
  const tiles = db.prepare(
    `SELECT t.id, t.tab_id, t.label, t.icon, t.icon_asset_id, a.filename AS asset_filename,
            t.url, t.server_id, t.degraded_ms, s.name AS server_name, t.rank,
            st.state, st.status_code, st.latency_ms, st.checked_at
       FROM tiles t
       LEFT JOIN icon_assets a ON a.id = t.icon_asset_id
       LEFT JOIN servers s     ON s.id = t.server_id
       LEFT JOIN tile_status st ON st.tile_id = t.id
      ORDER BY t.tab_id, t.rank, t.id`,
  ).all().map((tile) => ({ ...tile, icon_url: tile.asset_filename ? `/icons/${tile.asset_filename}` : null }));
  // tile_status.detail (probe error text, possibly containing internal hostnames) stays in the
  // database; the public payload must not carry it. The frontend shows only state, status_code
  // and latency_ms, so nothing else needs dropping.

  sendJson(res, 200, {
    app_name: getSetting(db, "app_name"),
    // admin_path is published on purpose: it is a path choice, not a security control.
    admin_path: getSetting(db, "admin_path"),
    needs_setup: needsSetup(db),
    // The probe switch travels here as well as on the auth-only probe-settings endpoint: the
    // dashboard hides tile statuses while the loop is paused, and /api/state is what every visitor
    // reads. It is a setting value, not probe data, so publishing it leaks nothing about targets.
    probe_enabled: probeSettings(db).enabled,
    tabs,
    servers,
    tiles,
  });
}

function sessionState({ db, req, res }) {
  const cookie = parseCookies(req.headers.cookie).dd_session;
  sendJson(res, 200, { authenticated: Boolean(sessionFor(db, cookie)) });
}

async function setup({ db, req, res }) {
  // Setup writes the owner password and is the only write that works before an owner exists.
  // The server listens on 0.0.0.0 by default, so until then any LAN client could reach it; only
  // the machine itself may claim the instance.
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    throw new HttpError(403, "setup is only allowed from localhost");
  }
  if (!needsSetup(db)) throw new HttpError(409, "owner already exists");
  const body = await readJson(req);
  const password = requireString(body, "password", PASSWORD_MAX);
  if (password.length < 10) throw new HttpError(400, "password must be at least 10 characters");

  // Hash before the transaction opens: scrypt is async (~100ms) and the connection is shared by
  // every request in the process, so a transaction held across that await would make any
  // concurrent write fail with "cannot start a transaction within a transaction". Only
  // synchronous statements (INSERT, record, createSession) run inside BEGIN/COMMIT.
  const passwordHash = await hashPassword(password);

  db.exec("BEGIN IMMEDIATE");
  let token;
  try {
    db.prepare("INSERT INTO admin_auth (id, password_hash, updated_at) VALUES (1, ?, ?)")
      .run(passwordHash, Date.now());
    record(db, "auth.setup", "admin_auth", 1, null);
    token = createSession(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  // Sent only after COMMIT: a failed commit rolls back, so the client must not see success.
  setSessionCookie(res, token);
  sendJson(res, 201, { ok: true });
}

async function login({ db, req, res }) {
  const address = req.socket.remoteAddress ?? "unknown";
  if (loginThrottled(address)) throw new HttpError(429, "too many attempts; try again later");

  const row = db.prepare("SELECT password_hash FROM admin_auth WHERE id = 1").get();
  if (!row) throw new HttpError(409, "setup required");

  const body = await readJson(req);
  if (!(await verifyPassword(requireString(body, "password", PASSWORD_MAX), row.password_hash))) {
    throw new HttpError(401, "invalid password");
  }

  purgeExpiredSessions(db);
  clearLoginAttempts(address);
  const token = createSession(db);
  record(db, "auth.login", "admin_auth", 1, null);
  setSessionCookie(res, token);
  sendJson(res, 200, { ok: true });
}

function logout({ db, req, res }) {
  const cookie = parseCookies(req.headers.cookie).dd_session;
  if (cookie) destroySession(db, cookie);
  clearSessionCookie(res);
  sendJson(res, 200, { ok: true });
}

function listAudit({ db, res }) {
  const rows = db.prepare(
    "SELECT id, ts, action, entity, entity_id, detail FROM audit_log ORDER BY id DESC LIMIT 50",
  ).all();
  sendJson(res, 200, { entries: rows });
}

/** Deletes every audit entry. The wipe is itself an admin edit, so it is logged when there
 *  was anything to remove; no automatic rotation or purge exists by design. */
function clearAudit({ db, res }) {
  db.exec("BEGIN IMMEDIATE");
  let removed;
  try {
    const changed = db.prepare("DELETE FROM audit_log").run();
    removed = changed.changes;
    if (changed.changes > 0) record(db, "audit.clear", "audit_log", null, `${changed.changes} entries removed`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  // Sent only after COMMIT: a failed commit rolls back, so the client must not see success.
  sendJson(res, 200, { ok: true, removed });
}

// --- probe settings ---

/** Returns the effective probe settings, defaults filled in for keys never written. */
function getProbeSettings({ db, res }) {
  sendJson(res, 200, probeSettings(db));
}

/** Changes probe loop settings; interval_s is seconds, timeout_ms and gap_ms milliseconds —
 *  each a positive integer within its bound — and enabled, a real boolean that pauses the loop
 *  when false. */
async function updateProbeSettings({ db, req, res, probes }) {
  const body = await readJson(req);
  const changes = [];
  for (const field of PROBE_SETTING_FIELDS) {
    if (body[field.name] === undefined) continue;
    const value = body[field.name];
    if (!Number.isInteger(value) || value < 1) {
      throw new HttpError(400, `${field.name} must be a positive integer of ${field.unit}`);
    }
    if (value > field.max) {
      throw new HttpError(400, `${field.name} must be at most ${field.max}`);
    }
    changes.push([field.name, field.settingKey, value]);
  }
  if (body.enabled !== undefined) {
    // Only a real boolean: the string "true" or the number 1 would be stored (setSetting
    // stringifies), yet the loop reads only "false" as disabled — so both are refused here.
    if (typeof body.enabled !== "boolean") {
      throw new HttpError(400, "enabled must be a boolean");
    }
    changes.push(["enabled", "probe_enabled", body.enabled]);
  }
  if (changes.length === 0) throw new HttpError(400, "nothing to update");

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const [, settingKey, value] of changes) setSetting(db, settingKey, value);
    record(db, "settings.update", "settings", null, changes.map(([name, , value]) => `${name}=${value}`).join(", "));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  // The loop re-arms its pending pass now, so a saved interval applies without waiting out the old delay.
  probes.applySettings();
  sendJson(res, 200, probeSettings(db));
}

// --- app settings ---

/** Changes the app name and admin panel path; each field is validated, audited, and the
 *  effective values are returned. The path is published on /api/state for the SPA. */
async function updateSettings({ db, req, res }) {
  const body = await readJson(req);
  const changes = [];
  if (body.app_name !== undefined) changes.push(["app_name", requireString(body, "app_name", LABEL_MAX)]);
  if (body.admin_path !== undefined) changes.push(["admin_path", checkAdminPath(requireString(body, "admin_path", PATH_MAX))]);
  if (changes.length === 0) throw new HttpError(400, "nothing to update");

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const [key, value] of changes) setSetting(db, key, value);
    record(db, "settings.update", "settings", null, changes.map(([key, value]) => `${key}=${value}`).join(", "));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { app_name: getSetting(db, "app_name"), admin_path: getSetting(db, "admin_path") });
}

// --- tabs ---

async function createTab({ db, req, res }) {
  const body = await readJson(req);
  const label = requireString(body, "label", LABEL_MAX);
  const now = Date.now();
  const rank = nextRank(db, "SELECT count(*) AS c FROM tabs");

  db.exec("BEGIN IMMEDIATE");
  let createdId;
  try {
    const result = db.prepare("INSERT INTO tabs (label, rank, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(label, rank, now, now);
    createdId = Number(result.lastInsertRowid);
    record(db, "tab.create", "tabs", createdId, label);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 201, { id: createdId, rank });
}

async function updateTab({ db, req, res, params }) {
  const id = requireId(params.id);
  const body = await readJson(req);
  const label = body.label === undefined ? null : requireString(body, "label", LABEL_MAX);
  if (label === null) throw new HttpError(400, "nothing to update");

  db.exec("BEGIN IMMEDIATE");
  try {
    const changed = db.prepare("UPDATE tabs SET label = ?, updated_at = ? WHERE id = ?").run(label, Date.now(), id);
    if (changed.changes === 0) throw new HttpError(404, "tab not found");
    record(db, "tab.update", "tabs", id, label);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { ok: true });
}

function deleteTab({ db, req, res, params }) {
  const id = requireId(params.id);
  db.exec("BEGIN IMMEDIATE");
  try {
    const changed = db.prepare("DELETE FROM tabs WHERE id = ?").run(id);
    if (changed.changes === 0) throw new HttpError(404, "tab not found");
    normalize(db, `UPDATE tabs SET rank = ranked.new_rank
                    FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY rank, id) - 1 AS new_rank FROM tabs) AS ranked
                   WHERE tabs.id = ranked.id`);
    record(db, "tab.delete", "tabs", id, null);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { ok: true });
}

/** Moves one tab to a position in the list; ranks are renumbered so they stay dense. */
async function setTabRank({ db, req, res, params }) {
  const id = requireId(params.id);
  const body = await readJson(req);
  if (!Number.isInteger(body.rank)) throw new HttpError(400, "rank must be an integer");
  if (!db.prepare("SELECT id FROM tabs WHERE id = ?").get(id)) throw new HttpError(404, "tab not found");

  db.exec("BEGIN IMMEDIATE");
  let at;
  try {
    // The list without the moved tab, in its current order. Splicing the tab back in at the
    // target keeps every other tab's relative order and hands out dense ranks 0..n-1.
    const order = db.prepare("SELECT id FROM tabs ORDER BY rank, id").all()
      .map((row) => row.id)
      .filter((tabId) => tabId !== id);
    // A rank past the end means the last position, so the UI cannot push a tab out of the list.
    at = Math.min(Math.max(body.rank, 0), order.length);
    order.splice(at, 0, id);

    const update = db.prepare("UPDATE tabs SET rank = ?, updated_at = ? WHERE id = ?");
    order.forEach((tabId, index) => update.run(index, Date.now(), tabId));
    record(db, "tab.rank", "tabs", id, `rank ${at}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  // Sent only after COMMIT: a failed commit rolls back, so the client must not see success.
  sendJson(res, 200, { ok: true, rank: at });
}

// --- tiles ---

async function createTile({ db, req, res }) {
  const body = await readJson(req);
  const tabId = requireId(body.tab_id, "tab_id");
  const label = requireString(body, "label", LABEL_MAX);
  const url = checkTileUrl(requireString(body, "url", URL_MAX));
  const icons = resolveIcons(db, body, null);
  if (!icons.icon && !icons.icon_asset_id) throw new HttpError(400, "a tile needs an icon name or an uploaded image");
  const serverId = optionalServer(db, body.server_id);
  // Not sent means inherit the default; anything sent is validated before SQLite sees it.
  const degradedMs = checkDegradedMs(body.degraded_ms ?? null);
  if (!db.prepare("SELECT id FROM tabs WHERE id = ?").get(tabId)) throw new HttpError(404, "tab not found");

  const now = Date.now();
  const rank = nextRank(db, "SELECT count(*) AS c FROM tiles WHERE tab_id = ?", [tabId]);

  db.exec("BEGIN IMMEDIATE");
  let createdId;
  try {
    const result = db.prepare(
      `INSERT INTO tiles (tab_id, server_id, label, action_kind, url, icon, icon_asset_id, degraded_ms, rank, created_at, updated_at)
       VALUES (?, ?, ?, 'link', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(tabId, serverId, label, url, icons.icon, icons.icon_asset_id, degradedMs, rank, now, now);
    createdId = Number(result.lastInsertRowid);
    record(db, "tile.create", "tiles", createdId, `${label} -> ${url}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 201, { id: createdId, rank });
}

async function updateTile({ db, req, res, params }) {
  const id = requireId(params.id);
  const body = await readJson(req);
  const row = db.prepare("SELECT * FROM tiles WHERE id = ?").get(id);
  if (!row) throw new HttpError(404, "tile not found");

  const label = body.label === undefined ? row.label : requireString(body, "label", LABEL_MAX);
  const url = body.url === undefined ? row.url : checkTileUrl(requireString(body, "url", URL_MAX));
  const serverId = body.server_id === undefined ? row.server_id : optionalServer(db, body.server_id);
  // Not sent keeps the current value; null switches the tile back to the default threshold.
  const degradedMs = body.degraded_ms === undefined ? row.degraded_ms : checkDegradedMs(body.degraded_ms);
  const icons = (body.icon === undefined && body.icon_asset_id === undefined)
    ? { icon: row.icon, icon_asset_id: row.icon_asset_id }
    : resolveIcons(db, body, row);

  if (!icons.icon && !icons.icon_asset_id) throw new HttpError(400, "a tile needs an icon name or an uploaded image");

  // tab_id moves the tile to another tab, validated like on create; it lands at the end of the
  // target tab and the tab it leaves is renumbered so ranks stay dense. Sending the tile's own
  // tab keeps its rank, so an ordinary edit never reorders.
  let tabId = row.tab_id;
  let rank = row.rank;
  if (body.tab_id !== undefined) {
    tabId = requireId(body.tab_id, "tab_id");
    if (!db.prepare("SELECT id FROM tabs WHERE id = ?").get(tabId)) throw new HttpError(404, "tab not found");
    if (tabId !== row.tab_id) rank = nextRank(db, "SELECT count(*) AS c FROM tiles WHERE tab_id = ?", [tabId]);
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const changed = db.prepare(
      `UPDATE tiles SET tab_id = ?, label = ?, url = ?, server_id = ?, icon = ?, icon_asset_id = ?, degraded_ms = ?, rank = ?, updated_at = ? WHERE id = ?`,
    ).run(tabId, label, url, serverId, icons.icon, icons.icon_asset_id, degradedMs, rank, Date.now(), id);
    if (changed.changes === 0) throw new HttpError(404, "tile not found");
    if (tabId !== row.tab_id) {
      normalize(db, `UPDATE tiles SET rank = ranked.new_rank
                       FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY rank, id) - 1 AS new_rank
                              FROM tiles WHERE tab_id = ?) AS ranked
                      WHERE tiles.id = ranked.id`, [row.tab_id]);
    }
    record(db, "tile.update", "tiles", id, `${label} -> ${url}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { ok: true });
}

async function deleteTile({ db, req, res, params }) {
  const id = requireId(params.id);
  // Look the tab up before deleting: after the DELETE there is no row left to read it from.
  const tabId = db.prepare("SELECT tab_id FROM tiles WHERE id = ?").get(id)?.tab_id ?? null;
  db.exec("BEGIN IMMEDIATE");
  try {
    const changed = db.prepare("DELETE FROM tiles WHERE id = ?").run(id);
    if (changed.changes === 0) throw new HttpError(404, "tile not found");
    record(db, "tile.delete", "tiles", id, null);
    if (tabId !== null) {
      normalize(db, `UPDATE tiles SET rank = ranked.new_rank
                       FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY rank, id) - 1 AS new_rank
                              FROM tiles WHERE tab_id = ?) AS ranked
                      WHERE tiles.id = ranked.id`, [tabId]);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { ok: true });
}

/** Moves one tile to a position inside its tab; the tab's ranks are renumbered to stay dense. */
async function setTileRank({ db, req, res, params }) {
  const id = requireId(params.id);
  const body = await readJson(req);
  if (!Number.isInteger(body.rank)) throw new HttpError(400, "rank must be an integer");

  // Read the tab before the transaction, as deleteTile does: it is what scopes the renumbering.
  const tabId = db.prepare("SELECT tab_id FROM tiles WHERE id = ?").get(id)?.tab_id ?? null;
  if (tabId === null) throw new HttpError(404, "tile not found");

  db.exec("BEGIN IMMEDIATE");
  let at;
  try {
    // The tab without the moved tile, in its current order. Splicing the tile back in at the target
    // keeps every other tile's relative order and hands out dense ranks 0..n-1.
    const order = db.prepare("SELECT id FROM tiles WHERE tab_id = ? ORDER BY rank, id").all(tabId)
      .map((row) => row.id)
      .filter((tileId) => tileId !== id);
    // A rank past the end means the last position, so the UI cannot push a tile out of the tab.
    at = Math.min(Math.max(body.rank, 0), order.length);
    order.splice(at, 0, id);

    const update = db.prepare("UPDATE tiles SET rank = ?, updated_at = ? WHERE id = ?");
    order.forEach((tileId, index) => update.run(index, Date.now(), tileId));
    record(db, "tile.rank", "tiles", id, `rank ${at}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  // Sent only after COMMIT: a failed commit rolls back, so the client must not see success.
  sendJson(res, 200, { ok: true, rank: at });
}

// --- servers ---

function listServers({ db, res }) {
  sendJson(res, 200, { servers: db.prepare("SELECT id, name FROM servers ORDER BY name").all() });
}

async function createServer({ db, req, res }) {
  const body = await readJson(req);
  const name = requireString(body, "name", LABEL_MAX);
  db.exec("BEGIN IMMEDIATE");
  let createdId;
  try {
    const result = db.prepare("INSERT INTO servers (name) VALUES (?)").run(name);
    createdId = Number(result.lastInsertRowid);
    record(db, "server.create", "servers", createdId, name);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 201, { id: createdId });
}

async function updateServer({ db, req, res, params }) {
  const id = requireId(params.id);
  const body = await readJson(req);
  const name = requireString(body, "name", LABEL_MAX);
  db.exec("BEGIN IMMEDIATE");
  try {
    const changed = db.prepare("UPDATE servers SET name = ? WHERE id = ?").run(name, id);
    if (changed.changes === 0) throw new HttpError(404, "server not found");
    record(db, "server.update", "servers", id, name);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { ok: true });
}

function deleteServer({ db, req, res, params }) {
  const id = requireId(params.id);
  db.exec("BEGIN IMMEDIATE");
  try {
    const changed = db.prepare("DELETE FROM servers WHERE id = ?").run(id);
    if (changed.changes === 0) throw new HttpError(404, "server not found");
    record(db, "server.delete", "servers", id, null);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { ok: true });
}

// --- icons ---

/** Lists every uploaded image with the number of tiles that currently use it. */
function listIcons({ db, res }) {
  const rows = db.prepare(
    `SELECT a.id, a.filename, a.mime_type, a.byte_size, a.created_at,
            (SELECT COUNT(*) FROM tiles t WHERE t.icon_asset_id = a.id) AS in_use_by
     FROM icon_assets a ORDER BY a.id`,
  ).all();
  sendJson(res, 200, { entries: rows.map((row) => ({ ...row, url: `/icons/${row.filename}` })) });
}

/** Accepts raw image bytes (not multipart): Content-Type must be png, jpeg or webp. */
async function uploadIcon({ db, req, res }) {
  const mime = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (!Object.hasOwn(MIME_EXTENSIONS, mime)) {
    throw new HttpError(415, "unsupported image type; use png, jpeg or webp (svg is refused)");
  }

  const bytes = await readBody(req, UPLOAD_LIMIT);
  if (bytes.length === 0) throw new HttpError(400, "empty upload");
  if (!SIGNATURE_CHECKS[mime](bytes)) {
    throw new HttpError(415, `image content does not match the declared type: expected ${mime} bytes`);
  }

  const filename = `icon-${crypto.randomUUID()}.${MIME_EXTENSIONS[mime]}`;
  const target = joinUploads(filename);
  fs.writeFileSync(target, bytes, { flag: "wx" });

  db.exec("BEGIN IMMEDIATE");
  let createdId;
  try {
    const result = db.prepare(
      "INSERT INTO icon_assets (filename, mime_type, byte_size, created_at) VALUES (?, ?, ?, ?)",
    ).run(filename, mime, bytes.length, Date.now());
    createdId = Number(result.lastInsertRowid);
    record(db, "icon.create", "icon_assets", createdId, filename);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    fs.unlinkSync(target);
    throw error;
  }
  sendJson(res, 201, { id: createdId, filename, url: `/icons/${filename}` });
}

/** Deletes an uploaded image. Tiles still using it must be given a bundled icon name first. */
function deleteIcon({ db, res, url, params }) {
  const id = requireId(params.id);
  const row = db.prepare("SELECT filename FROM icon_assets WHERE id = ?").get(id);
  if (!row) throw new HttpError(404, "icon not found");

  db.exec("BEGIN IMMEDIATE");
  let reassigned;
  try {
    // The usage read is inside the transaction: a tile created between a pre-read and the
    // delete would slip past the 409 check, and its ON DELETE SET NULL would then trip the
    // tiles icon CHECK and fail the DELETE. BEGIN IMMEDIATE holds the write lock, so no tile
    // can appear between the read and the delete.
    const users = db.prepare("SELECT id FROM tiles WHERE icon_asset_id = ? ORDER BY id").all(id);
    const fallback = users.length > 0 ? url.searchParams.get("fallback_icon")?.trim() || null : null;
    if (users.length > 0 && !fallback) {
      throw new HttpError(409, `${users.length} tile(s) use this image; pass ?fallback_icon=<mdi-name>`);
    }
    // The fallback lands in tiles.icon, so it must pass the same check as saving a tile.
    if (fallback !== null) checkIconName(fallback);

    if (users.length > 0) {
      db.prepare("UPDATE tiles SET icon = ?, icon_asset_id = NULL, updated_at = ? WHERE icon_asset_id = ?")
        .run(fallback, Date.now(), id);
    }
    reassigned = users.length;
    const changed = db.prepare("DELETE FROM icon_assets WHERE id = ?").run(id);
    if (changed.changes === 0) throw new HttpError(404, "icon not found");
    record(db, "icon.delete", "icon_assets", id, row.filename);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  // The delete is committed: a file that cannot be removed is orphaned, not a failed delete.
  const filePath = joinUploads(row.filename);
  try {
    fs.rmSync(filePath, { force: true });
  } catch (error) {
    console.error(`icon file orphaned after delete: ${filePath}`, error);
  }
  sendJson(res, 200, { ok: true, reassigned_tiles: reassigned });
}

/** Deletes files in the uploads folder that no icon_assets row references: a crash between
 *  writing an uploaded icon and committing its row leaves one behind, and no other code path
 *  removes it. Runs once at startup — after open() has migrated the database and before the
 *  server listens — so no upload of this process can be in flight. Each removal is logged with
 *  the file's path, like the delete path's orphan log. */
export function sweepOrphanUploads(db) {
  const referenced = new Set(db.prepare("SELECT filename FROM icon_assets").all().map((row) => row.filename));
  for (const name of fs.readdirSync(uploadsDir)) {
    if (referenced.has(name)) continue;
    const filePath = path.join(uploadsDir, name);
    try {
      fs.rmSync(filePath);
      console.log(`icon file orphaned at startup, removed: ${filePath}`);
    } catch (error) {
      console.error(`icon file orphaned at startup, removal failed: ${filePath}`, error);
    }
  }
}

// --- helpers ---

// Length caps for the user-supplied strings that later render in the dashboard: labels, names
// and the app name are short text; a tile url gets browser URL territory; the admin panel path is
// a short route segment. Passwords get a cap too: scrypt hashing cost scales with the password
// length and the body limit is 1 MiB, so an uncapped password lets a request burn CPU on hashing
// (setup stores it; login hashes it before any match is possible). Icon names need no cap:
// they are whitelisted against the generated set.
const LABEL_MAX = 100;
const URL_MAX = 2000;
const PATH_MAX = 200;
const PASSWORD_MAX = 200;

function requireString(body, field, max) {
  const value = body?.[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `${field} is required`);
  }
  const trimmed = value.trim();
  if (max !== undefined && trimmed.length > max) {
    throw new HttpError(400, `${field} must be at most ${max} characters`);
  }
  return trimmed;
}

function requireId(value, field = "id") {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, `${field} must be a positive integer`);
  return id;
}

/** Accepts only absolute http(s) URLs: the dashboard passes the stored url straight to
 *  window.open, so a javascript: or data: url would be owner-only self-XSS. A scheme prefix
 *  check (case-insensitive), not URL parsing; nothing in the app uses relative tile urls. */
function checkTileUrl(value) {
  if (!/^https?:\/\//i.test(value)) throw new HttpError(400, "url must start with http:// or https://");
  return value;
}

/** Rejects an icon name the bundled font has no glyph for, so a typo cannot be saved. */
function checkIconName(name) {
  if (!BUNDLED_ICONS.has(name)) {
    throw new HttpError(400, `unknown icon "${name}": not in the bundled Material Design Icons set`);
  }
  return name;
}

/** Rejects an admin panel path the SPA cannot match: it must start with /, not be the root
 *  path, and carry no whitespace, query or fragment, because the app compares
 *  window.location.pathname to it. Trailing slashes are stripped before returning, so the
 *  stored value (and every comparison against it) uses the normalized form; App.vue strips
 *  trailing slashes from the pathname the same way, so /panel/ still opens the panel. */
function checkAdminPath(value) {
  if (!value.startsWith("/")) throw new HttpError(400, "admin_path must start with /");
  if (/\s/.test(value)) throw new HttpError(400, "admin_path must not contain whitespace");
  if (value.includes("?") || value.includes("#")) throw new HttpError(400, "admin_path must not contain a query or fragment");
  // Only-slash paths are rejected before the strip below: "/" would make the entire app the
  // admin panel and leave the dashboard unreachable.
  if (/^\/+$/.test(value)) throw new HttpError(400, "admin_path must not be / (only slashes)");
  // Protocol-relative ("//host") would render as an off-site href in the SPA's Admin link.
  if (value.startsWith("//")) throw new HttpError(400, "admin_path must not be protocol-relative");
  // Browsers percent-encode non-ASCII characters in location.pathname, so a stored path with any
  // would never match the SPA's comparison and the panel would be unreachable. Restrict to the
  // characters a panel path needs anyway.
  if (/[^A-Za-z0-9/_-]/.test(value)) {
    throw new HttpError(400, "admin_path must contain only letters, digits, '-', '_' or '/'");
  }
  return value.replace(/\/+$/, "");
}

/** Validates a tile's degraded threshold: null (inherit the default) or an integer of
 *  milliseconds within the column CHECK's range, matching how the probe settings validate.
 *  This is the authoritative check — it names the field in its error, where SQLite can only report
 *  its own constraint text. Migration 005 gives the column the same rule (typeof() = 'integer'), so
 *  a fractional value cannot be stored even by a writer that skips this function; that agreement is
 *  a backstop, not a reason to relax anything here. */
function checkDegradedMs(value) {
  if (value === null) return null;
  if (!Number.isInteger(value) || value < 1) {
    throw new HttpError(400, "degraded_ms must be null, or a positive integer of milliseconds");
  }
  if (value > PROBE_SETTING_MAX_MS) {
    throw new HttpError(400, `degraded_ms must be at most ${PROBE_SETTING_MAX_MS}`);
  }
  return value;
}

function optionalServer(db, value) {
  if (value === null || value === undefined) return null;
  const id = requireId(value, "server_id");
  if (!db.prepare("SELECT id FROM servers WHERE id = ?").get(id)) throw new HttpError(404, "server not found");
  return id;
}

/** Picks exactly one icon source, keeping the tiles CHECK satisfiable. Sending one source
 *  replaces the other, so switching a tile to an uploaded image does not need both fields. */
function resolveIcons(db, body, existing) {
  const wantsAsset = body.icon_asset_id !== undefined;
  const wantsName = body.icon !== undefined;
  if (wantsAsset && wantsName) throw new HttpError(400, "a tile uses either an icon name or an uploaded image, not both");

  if (wantsAsset) {
    const id = requireId(body.icon_asset_id, "icon_asset_id");
    if (!db.prepare("SELECT id FROM icon_assets WHERE id = ?").get(id)) throw new HttpError(404, "icon not found");
    return { icon: null, icon_asset_id: id };
  }
  if (wantsName) return { icon: checkIconName(requireString(body, "icon")), icon_asset_id: null };

  // Neither field sent: keep whatever the row already has.
  if (existing?.icon_asset_id) return { icon: null, icon_asset_id: existing.icon_asset_id };
  return { icon: existing?.icon ?? null, icon_asset_id: null };
}

function nextRank(db, sql, params = []) {
  return db.prepare(sql).get(...params).c;
}

/** Builds a path inside data/uploads. The filename comes from a database row, so a
 *  basename strips anything that would escape that directory. */
function joinUploads(filename) {
  return path.join(uploadsDir, path.basename(filename));
}

/** Runs a rank-normalizing statement, already inside the caller's transaction. */
function normalize(db, sql, params = []) {
  db.prepare(sql).run(...params);
}
