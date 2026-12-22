// Settings validation: PATCH /api/settings (app_name, admin_path) and PATCH /api/probe-settings
// (interval_s, timeout_ms, gap_ms). Invalid values are 400 naming the field; the valid paths
// store the values, publish them on /api/state, and audit the change.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { cleanupDataDir, createOwner, openDb, request, startApiServer } from "./support/harness.mjs";

const PASSWORD = "settings-test-password";
const INTERVAL_MAX_S = 3_600;
const MS_MAX = 3_600_000;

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

describe("app settings", () => {
  it("rejects an admin_path that is not a plain path", async () => {
    const invalid = [
      ["panel", /must start with \//],          // no leading slash
      ["", /required/],                          // empty
      ["   ", /required/],                       // whitespace trims to empty
      ["/ad min", /whitespace/],                 // inner space
      ["/ad\tmin", /whitespace/],                // inner tab
      ["/panel?tab=1", /query or fragment/],
      ["/panel#top", /query or fragment/],
      ["/", /must not be \/ /],                    // the root path would make the whole app the admin panel
      ["///", /must not be \/ /],                  // only slashes
      ["//evil.com", /protocol-relative/],        // would render as an off-site href
      ["/café", /letters, digits/],              // non-ASCII: the browser percent-encodes it in pathname, so the SPA could never match it
      ["/pan%el", /letters, digits/],            // a raw % is not a valid path character either
      ["/" + "a".repeat(200), /admin_path must be at most 200 characters/], // 201 chars: valid path characters, but over the length cap
      [42, /required/],                          // not a string
    ];
    for (const [adminPath, pattern] of invalid) {
      const response = await request(api.base, "PATCH", "/api/settings", { body: { admin_path: adminPath }, cookie });
      assert.equal(response.status, 400, `admin_path ${JSON.stringify(adminPath)} was accepted`);
      assert.match(response.json.error, pattern);
    }
    // None of the refused writes reached the settings table.
    const state = await request(api.base, "GET", "/api/state");
    assert.equal(state.json.admin_path, "/panel", "the seeded admin_path changed");
  });

  it("accepts a valid admin_path and publishes it on /api/state", async () => {
    const panel = await request(api.base, "PATCH", "/api/settings", { body: { admin_path: "/control-panel" }, cookie });
    assert.equal(panel.status, 200);
    assert.equal(panel.json.admin_path, "/control-panel");
    assert.equal((await request(api.base, "GET", "/api/state")).json.admin_path, "/control-panel");
  });

  it("strips trailing slashes from admin_path on save", async () => {
    // Trailing slashes are normalized away at save time: the stored value (and every comparison
    // against it, including the SPA's pathname match) uses the canonical no-trailing-slash form.
    const slashed = await request(api.base, "PATCH", "/api/settings", { body: { admin_path: "/control-panel/" }, cookie });
    assert.equal(slashed.status, 200, JSON.stringify(slashed.json));
    assert.equal(slashed.json.admin_path, "/control-panel");
    assert.equal((await request(api.base, "GET", "/api/state")).json.admin_path, "/control-panel");
  });

  it("trims app_name and refuses empty or non-string values", async () => {
    const trimmed = await request(api.base, "PATCH", "/api/settings", { body: { app_name: "  Home Dash  " }, cookie });
    assert.equal(trimmed.status, 200);
    assert.equal(trimmed.json.app_name, "Home Dash");
    assert.equal((await request(api.base, "GET", "/api/state")).json.app_name, "Home Dash");

    for (const appName of ["", "   ", 42, null]) {
      const response = await request(api.base, "PATCH", "/api/settings", { body: { app_name: appName }, cookie });
      assert.equal(response.status, 400, `app_name ${JSON.stringify(appName)} was accepted`);
      assert.match(response.json.error, /app_name is required/);
    }
  });

  it("refuses an empty update and audits a real one", async () => {
    const empty = await request(api.base, "PATCH", "/api/settings", { body: {}, cookie });
    assert.equal(empty.status, 400);
    assert.match(empty.json.error, /nothing to update/);

    const unknownOnly = await request(api.base, "PATCH", "/api/settings", { body: { colour: "blue" }, cookie });
    assert.equal(unknownOnly.status, 400);
    assert.match(unknownOnly.json.error, /nothing to update/);

    const updated = await request(api.base, "PATCH", "/api/settings", {
      body: { app_name: "Audited", admin_path: "/audit-panel" },
      cookie,
    });
    assert.equal(updated.status, 200);

    // The newest audit entry is the settings change, naming both fields.
    const audit = await request(api.base, "GET", "/api/audit", { cookie });
    assert.equal(audit.status, 200);
    assert.equal(audit.json.entries[0].action, "settings.update");
    assert.equal(audit.json.entries[0].detail, "app_name=Audited, admin_path=/audit-panel");
  });
});

describe("probe settings", () => {
  it("reports the defaults before anything was written", async () => {
    const response = await request(api.base, "GET", "/api/probe-settings", { cookie });
    assert.equal(response.status, 200);
    assert.deepEqual(response.json, { interval_s: 300, timeout_ms: 5_000, gap_ms: 250 });
  });

  it("accepts valid values and returns the effective settings", async () => {
    // One field at a time; the others keep their stored or default values.
    const interval = await request(api.base, "PATCH", "/api/probe-settings", { body: { interval_s: 60 }, cookie });
    assert.equal(interval.status, 200);
    assert.deepEqual(interval.json, { interval_s: 60, timeout_ms: 5_000, gap_ms: 250 });

    const both = await request(api.base, "PATCH", "/api/probe-settings", { body: { timeout_ms: 100, gap_ms: 50 }, cookie });
    assert.equal(both.status, 200);
    assert.deepEqual(both.json, { interval_s: 60, timeout_ms: 100, gap_ms: 50 });

    // The bounds themselves are accepted: interval in seconds, the millisecond fields at the cap.
    const bounds = await request(api.base, "PATCH", "/api/probe-settings", {
      body: { interval_s: INTERVAL_MAX_S, timeout_ms: MS_MAX, gap_ms: 1 },
      cookie,
    });
    assert.equal(bounds.status, 200);
    assert.deepEqual(bounds.json, { interval_s: INTERVAL_MAX_S, timeout_ms: MS_MAX, gap_ms: 1 });

    // A fresh read confirms the values were stored, not just echoed.
    const read = await request(api.base, "GET", "/api/probe-settings", { cookie });
    assert.deepEqual(read.json, { interval_s: INTERVAL_MAX_S, timeout_ms: MS_MAX, gap_ms: 1 });
  });

  it("rejects invalid intervals with the field named", async () => {
    const fields = [
      ["interval_s", INTERVAL_MAX_S],
      ["timeout_ms", MS_MAX],
      ["gap_ms", MS_MAX],
    ];
    for (const [name, max] of fields) {
      for (const value of [0, -1, 1.5, "60", true, max + 1]) {
        const response = await request(api.base, "PATCH", "/api/probe-settings", { body: { [name]: value }, cookie });
        assert.equal(response.status, 400, `${name}=${JSON.stringify(value)} was accepted`);
        assert.match(response.json.error, new RegExp(name));
      }
    }
    // Nothing was written by the refused calls: the bounds value from the previous test stands.
    const read = await request(api.base, "GET", "/api/probe-settings", { cookie });
    assert.deepEqual(read.json, { interval_s: INTERVAL_MAX_S, timeout_ms: MS_MAX, gap_ms: 1 });
  });

  it("refuses an empty update", async () => {
    const empty = await request(api.base, "PATCH", "/api/probe-settings", { body: {}, cookie });
    assert.equal(empty.status, 400);
    assert.match(empty.json.error, /nothing to update/);

    const unknownOnly = await request(api.base, "PATCH", "/api/probe-settings", { body: { interval: 60 }, cookie });
    assert.equal(unknownOnly.status, 400);
    assert.match(unknownOnly.json.error, /nothing to update/);
  });
});
