// Measured contrast for both themes, in Chrome, on the pages owners actually use: the dashboard and the
// admin panel. Ratios come from computed colours (WCAG 2.1 luminance), so they reflect what is painted,
// not what a stylesheet claims. Every measured pair is asserted against WCAG AA for its size — 4.5:1 for
// normal text, 3:1 for large text (≥24px, or ≥18.66px bold) — and the suite still prints every pair with
// its verdict, so a regression shows up as both a failing assertion and a report line.
//
// Badge colours need tiles in each state, so this file also runs a tiny local HTTP target and lets the
// probe loop classify tiles against it: reachable (green), slow past the tile's threshold (amber), and
// refused (red). The loop's interval is dropped to one second through the API so states arrive in-run.

import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, clickButtonByText, contrast, findBrowser, formatMeasurement, launchBrowser, measureColours, parseColor, seed, settle, startApp } from "./support.js";

const browser = findBrowser();
const suite = browser ? describe : describe.skip;

/** Dashboard text against whatever surface is behind it, including the state badges. */
const DASHBOARD_SAMPLES = {
  "tile label (15px)": ".tile-label",
  "tile server line (12px)": ".tile-server",
  "tab label": ".q-tab__content",
  "toolbar title": ".q-toolbar__title",
  "badge up": ".q-badge.bg-positive",
  "badge degraded": ".q-badge.bg-warning",
  "badge down": ".q-badge.bg-negative",
  "badge unprobed": ".q-badge.bg-grey",
};

/** Admin panel text on the Tiles section (where the panel opens): headings, the caption under each tile
 *  row, the section tabs, and the primary action button. */
const ADMIN_SAMPLES = {
  "panel heading": ".text-h6",
  "tile url caption (12px)": ".text-caption.text-grey",
  "tab label": ".q-tab__content",
  "primary action": ".q-btn.bg-primary",
};

/** The Uploaded icons section: its intro line is the section's only body-length .text-grey text. */
const ICON_SECTION_SAMPLES = { "icons intro (14px)": ".text-grey.q-mb-sm" };

/** The Log section: an entry caption (the same 12px pair as the tile-url caption, on the page surface)
 *  and the destructive action button. */
const LOG_SECTION_SAMPLES = { "log entry caption (12px)": ".text-caption.text-grey", "destructive action": ".q-btn.bg-negative" };

/** The dashboard with no tabs at all: the empty-tab banner is the page's only text. */
const BANNER_SAMPLES = { "empty-tab banner": ".q-banner" };

/** Names that must be on screen for the admin report, in both themes. */
const ADMIN_REQUIRED = ["panel heading", "tile url caption (12px)", "tab label", "primary action", "icons intro (14px)", "log entry caption (12px)", "destructive action"];

/** WCAG AA threshold for one measured entry: 3:1 for large text (≥24px, or ≥18.66px bold), else 4.5:1. */
function aaThreshold(entry) {
  const large = entry.fontSize >= 24 || (entry.fontSize >= 18.66 && entry.fontWeight >= 700);
  return large ? 3 : 4.5;
}

/** A local HTTP target the probe loop can classify: fast answers, a slow one, and nothing at all. */
function startProbeTarget() {
  const server = createServer((req, res) => {
    if (req.url === "/slow") {
      setTimeout(() => { res.writeHead(200, { "content-type": "text/plain" }); res.end("slow"); }, 600);
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) }));
  });
}

/** Waits until the probe loop has classified each named tile (up, degraded and down), reading state
 *  over the API: the dashboard paints what it loaded once and never polls. */
async function waitForProbeStates(origin, cookie, labels) {
  const deadline = Date.now() + 30_000;
  let seen = new Set();
  while (Date.now() < deadline) {
    const state = (await api(origin, "GET", "/api/state", undefined, cookie)).body;
    seen = new Set(state.tiles.filter((tile) => labels.includes(tile.label)).map((tile) => tile.state));
    if (["up", "degraded", "down"].every((one) => seen.has(one))) return seen;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`probe states never arrived; saw ${[...seen].join(", ") || "nothing"}`);
}

/** Signs in through the panel's own form so measurements cover the signed-in admin page. */
async function signIn(page, origin, password) {
  await page.goto(`${origin}/panel`, { waitUntil: "networkidle0" });
  await page.type('input[type=password]', password);
  await clickButtonByText(page, "Continue");
  await page.waitForFunction(() => !document.querySelector(".login"), { timeout: 15_000 });
}

/** Clicks an admin section tab and lets its content load: q-tab renders a div, not a button. */
async function openSection(page, label) {
  await page.evaluate((text) => {
    const tab = [...document.querySelectorAll(".q-tab")].find((entry) => entry.textContent.trim() === text);
    if (!tab) throw new Error(`no admin section tab "${text}"`);
    tab.click();
  }, label);
  await settle();
}

/** Measures the signed-in panel across the sections that carry captions and the destructive button:
 *  Tiles first (where the panel opens), then Uploaded icons, then Log. */
async function measureAdminSections(page) {
  const entries = await measureColours(page, ADMIN_SAMPLES);
  await openSection(page, "Uploaded icons");
  entries.push(...(await measureColours(page, ICON_SECTION_SAMPLES)));
  await openSection(page, "Log");
  entries.push(...(await measureColours(page, LOG_SECTION_SAMPLES)));
  return entries;
}

/** Flips the theme through whatever toggle this page renders, then lets Chrome finish repainting. */
async function flipTheme(page) {
  const label = await page.evaluate(() => [...document.querySelectorAll("button")].find((entry) => (entry.getAttribute("aria-label") ?? "").startsWith("Switch to"))?.getAttribute("aria-label"));
  expect(label, "no theme toggle on this page").not.toBeNull();
  await page.click(`button[aria-label="${label}"]`);
  await settle();
}

suite("measured contrast in both themes", () => {
  let app;
  let ownerPassword;
  let cookie;
  let tabIds;
  let target;

  beforeAll(async () => {
    app = await startApp();
    ({ ownerPassword, cookie, tabIds } = await seed(app.origin));
    target = await startProbeTarget();
  });

  afterAll(async () => {
    await target?.close();
    await app?.close();
  });

  /** Prints one line per sample, asserts every measured pair meets WCAG AA for its size, and returns
   *  the ones found; `required` names must be on screen. */
  function report(label, entries, required = []) {
    const found = entries.filter((entry) => entry.found);
    const missingNames = found.map((entry) => entry.name);
    for (const name of required) {
      expect(missingNames, `${label} is missing "${name}"`).toContain(name);
    }
    for (const entry of found) {
      const ratio = contrast(parseColor(entry.color), parseColor(entry.background));
      expect(ratio, `${label}: ${entry.name} — "${entry.text}" on ${entry.backgroundSource} is below AA`).toBeGreaterThanOrEqual(aaThreshold(entry));
    }
    process.stdout.write(`\n${label}\n${entries.map((entry) => formatMeasurement(entry)).join("\n")}\n`);
    return found;
  }

  it("reports dashboard and admin ratios for day and night", async () => {
    const { browser: end, page } = await launchBrowser(app.origin, { scheme: "light" });
    try {
      // Day first: a light OS means this is what a fresh owner sees. Tiles seeded a moment ago are still
      // unprobed, so the grey badge is measured here; the states come later, once the loop has run.
      await page.goto(app.origin, { waitUntil: "networkidle0" });
      report("dashboard - day", await measureColours(page, DASHBOARD_SAMPLES), ["tile label (15px)", "tile server line (12px)", "tab label", "toolbar title", "badge unprobed"]);

      await signIn(page, app.origin, ownerPassword);
      report("admin - day", await measureAdminSections(page), ADMIN_REQUIRED);

      // Give the loop tiles it can classify. The dashboard loads state once and does not poll, so the
      // states are waited for through the API and then read by reloading the page.
      const labels = ["Reachable", "Slow", "Refused"];
      const tiles = [
        { label: labels[0], url: `${target.origin}/`, degraded_ms: null },
        { label: labels[1], url: `${target.origin}/slow`, degraded_ms: 100 },
        { label: labels[2], url: "http://127.0.0.1:1/", degraded_ms: null },
      ];
      for (const tile of tiles) {
        const created = await api(app.origin, "POST", "/api/tiles", { tab_id: tabIds[0], label: tile.label, url: tile.url, icon: "mdi-server", degraded_ms: tile.degraded_ms }, cookie);
        expect(created.status, `seed ${tile.label}`).toBe(201);
      }
      const settings = await api(app.origin, "PATCH", "/api/probe-settings", { interval_s: 1 }, cookie);
      expect(settings.status).toBe(200);

      await waitForProbeStates(app.origin, cookie, labels);
      // Back to the dashboard: the states are read there, and the panel we signed in on has no badges.
      await page.goto(app.origin, { waitUntil: "networkidle0" });
      report("dashboard - day, tiles probed", await measureColours(page, DASHBOARD_SAMPLES), ["badge up", "badge degraded", "badge down"]);

      // Night also measures the grey fill: put the interval back to the default first (so no pass is
      // armed near the run), then add a tile that stays unprobed. The reload paints it.
      const restored = await api(app.origin, "PATCH", "/api/probe-settings", { interval_s: 300 }, cookie);
      expect(restored.status).toBe(200);
      const nightTile = await api(app.origin, "POST", "/api/tiles", { tab_id: tabIds[0], label: "Night grey", url: "http://127.0.0.1:1/", icon: "mdi-server" }, cookie);
      expect(nightTile.status).toBe(201);

      // Same pages at night. Flipping here stores the choice, so the panel opens dark too.
      await flipTheme(page);
      await page.goto(app.origin, { waitUntil: "networkidle0" });
      report("dashboard - night", await measureColours(page, DASHBOARD_SAMPLES), ["badge up", "badge degraded", "badge down", "badge unprobed", "tile label (15px)", "tile server line (12px)"]);

      await page.goto(`${app.origin}/panel`, { waitUntil: "networkidle0" }); // still signed in from the day pass
      report("admin - night", await measureAdminSections(page), ADMIN_REQUIRED);
    } finally {
      await end.close();
    }
  });

  it("keeps every measured pair visible", async () => {
    const { browser: end, page } = await launchBrowser(app.origin, { scheme: "light" });
    try {
      await page.goto(app.origin, { waitUntil: "networkidle0" });
      for (const entry of (await measureColours(page, DASHBOARD_SAMPLES)).filter((one) => one.found)) {
        const ratio = contrast(parseColor(entry.color), parseColor(entry.background));
        expect(Number.isFinite(ratio), `${entry.name} did not resolve to two colours`).toBe(true);
        // AA for its size, not just "measurable": a pair that drifted below AA fails here instead of
        // slipping through as a printed line.
        expect(ratio, `${entry.name}: "${entry.text}" on ${entry.backgroundSource}`).toBeGreaterThanOrEqual(aaThreshold(entry));
      }
    } finally {
      await end.close();
    }
  });

  it("measures the empty-tab banner in both themes", async () => {
    const { browser: end, page } = await launchBrowser(app.origin, { scheme: "light" });
    try {
      // The banner is the dashboard's only text when no tabs exist. Runs last: deleting the tabs (their
      // tiles included) leaves nothing for any later measurement to need.
      for (const id of tabIds) {
        const removed = await api(app.origin, "DELETE", `/api/tabs/${id}`, undefined, cookie);
        expect(removed.status).toBe(200);
      }
      await page.goto(app.origin, { waitUntil: "networkidle0" });
      report("dashboard - day, no tabs", await measureColours(page, BANNER_SAMPLES), ["empty-tab banner"]);
      await flipTheme(page);
      report("dashboard - night, no tabs", await measureColours(page, BANNER_SAMPLES), ["empty-tab banner"]);
    } finally {
      await end.close();
    }
  });
});
