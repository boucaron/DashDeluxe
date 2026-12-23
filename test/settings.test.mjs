// Settings validation: PATCH /api/settings (app_name, admin_path) and PATCH /api/probe-settings
// (interval_s, timeout_ms, gap_ms, enabled). Invalid values are 400 naming the field; the valid paths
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
    // A missing probe_enabled key means enabled: an existing install keeps probing.
    assert.deepEqual(response.json, { enabled: true, interval_s: 300, timeout_ms: 5_000, gap_ms: 250 });
  });

  it("accepts valid values and returns the effective settings", async () => {
    // One field at a time; the others keep their stored or default values.
    const interval = await request(api.base, "PATCH", "/api/probe-settings", { body: { interval_s: 60 }, cookie });
    assert.equal(interval.status, 200);
    assert.deepEqual(interval.json, { enabled: true, interval_s: 60, timeout_ms: 5_000, gap_ms: 250 });

    const both = await request(api.base, "PATCH", "/api/probe-settings", { body: { timeout_ms: 100, gap_ms: 50 }, cookie });
    assert.equal(both.status, 200);
    assert.deepEqual(both.json, { enabled: true, interval_s: 60, timeout_ms: 100, gap_ms: 50 });

    // The bounds themselves are accepted: interval in seconds, the millisecond fields at the cap.
    const bounds = await request(api.base, "PATCH", "/api/probe-settings", {
      body: { interval_s: INTERVAL_MAX_S, timeout_ms: MS_MAX, gap_ms: 1 },
      cookie,
    });
    assert.equal(bounds.status, 200);
    assert.deepEqual(bounds.json, { enabled: true, interval_s: INTERVAL_MAX_S, timeout_ms: MS_MAX, gap_ms: 1 });

    // A fresh read confirms the values were stored, not just echoed.
    const read = await request(api.base, "GET", "/api/probe-settings", { cookie });
    assert.deepEqual(read.json, { enabled: true, interval_s: INTERVAL_MAX_S, timeout_ms: MS_MAX, gap_ms: 1 });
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
    assert.deepEqual(read.json, { enabled: true, interval_s: INTERVAL_MAX_S, timeout_ms: MS_MAX, gap_ms: 1 });
  });

  it("stores the enabled flag and refuses values that are not real booleans", async () => {
    // The switch travels with the integer fields in one save.
    const disabled = await request(api.base, "PATCH", "/api/probe-settings", { body: { enabled: false, gap_ms: 10 }, cookie });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.json.enabled, false);
    assert.equal(disabled.json.gap_ms, 10);

    // The newest audit entry names the stored flag like the other fields.
    const audit = await request(api.base, "GET", "/api/audit", { cookie });
    assert.equal(audit.json.entries[0].action, "settings.update");
    assert.match(audit.json.entries[0].detail, /enabled=false/);

    // A fresh read confirms the stored "false", not just the echo.
    const read = await request(api.base, "GET", "/api/probe-settings", { cookie });
    assert.equal(read.json.enabled, false);

    // Only real booleans: the string "true" and the number 1 are refused, and nothing changes.
    for (const value of ["true", 1]) {
      const refused = await request(api.base, "PATCH", "/api/probe-settings", { body: { enabled: value }, cookie });
      assert.equal(refused.status, 400, `enabled=${JSON.stringify(value)} was accepted`);
      assert.match(refused.json.error, /enabled must be a boolean/);
    }
    const after = await request(api.base, "GET", "/api/probe-settings", { cookie });
    assert.equal(after.json.enabled, false, "a refused enabled value changed the stored flag");

    // Enabling again stores "true".
    const enabled = await request(api.base, "PATCH", "/api/probe-settings", { body: { enabled: true }, cookie });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.json.enabled, true);
  });

  it("publishes the enabled switch on /api/state, which is what a dashboard reader can see", async () => {
    // The dashboard is a public reader: it learns the switch from /api/state, not from the
    // auth-only probe-settings endpoint, and hides tile statuses while the loop is paused.
    const on = await request(api.base, "PATCH", "/api/probe-settings", { body: { enabled: true }, cookie });
    assert.equal(on.status, 200);
    assert.equal((await request(api.base, "GET", "/api/state")).json.probe_enabled, true);

    const off = await request(api.base, "PATCH", "/api/probe-settings", { body: { enabled: false }, cookie });
    assert.equal(off.status, 200);
    assert.equal((await request(api.base, "GET", "/api/state")).json.probe_enabled, false);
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
