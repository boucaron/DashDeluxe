// Shared helpers for the real-browser pass: locate a system Chromium, spawn the built app on an
// ephemeral port with a throwaway data dir, seed tiles through its API, and measure colour contrast
// in the page. Nothing here reads or writes this checkout's data/, and nothing binds 4173.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const SERVER = path.join(ROOT, "server", "index.js");
export const DIST_INDEX = path.join(ROOT, "web", "dist", "index.html");

/** System browsers to try when CHROMIUM_BIN is unset, in order; first existing one wins. */
const SYSTEM_BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", // macOS
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

/** The Chromium to drive: CHROMIUM_BIN when set (the same convention pi uses), else a system Chrome.
 *  Returns undefined when none exists, which makes the suite skip instead of fail. */
export function findBrowser() {
  const configured = process.env.CHROMIUM_BIN;
  if (configured) return fs.existsSync(configured) ? configured : undefined;
  return SYSTEM_BROWSERS.find((candidate) => fs.existsSync(candidate));
}

/** Starts the built app on an OS-assigned port with its data in a fresh temp dir. Resolves once the
 *  server has logged the port it bound; returns { origin, close }, where close() kills the process and
 *  removes that temp dir. */
export async function startApp() {
  if (!fs.existsSync(DIST_INDEX)) {
    throw new Error("web/dist/index.html is missing: run `npm run build` before `npm run test:browser`");
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dashdeluxe-browser-"));
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", DASHDELUXE_DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  const origin = await new Promise((resolve, reject) => {
    const onData = (chunk) => {
      output += chunk;
      const match = output.match(/DashDeluxe listening on http:\/\/[^:]+:(\d+)/);
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`server exited (${code}) before listening:\n${output}`)));
  });

  return {
    origin,
    /** Kills the server and removes its data dir. Safe to call twice. */
    async close() {
      if (child.exitCode === null) child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** One JSON request against the app, carrying `cookie` when given; returns { status, body, cookie }. */
export async function api(origin, method, path, body, cookie) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = response.headers.getSetCookie?.()[0];
  return { status: response.status, body: await response.json(), cookie: setCookie?.split(";")[0] };
}

/** Seeds an owner and tiles through the API so the dashboard has real content on the tab it opens with.
 *  The migrations already create two tabs and three example tiles, so tiles go into those existing tabs
 *  instead of new ones: the first tab is what a fresh page shows. URLs point at nothing routable and the
 *  probe loop's next pass is 300 s out, so seeded tiles stay "unprobed" during the run and no measurement
 *  races a status write. Returns { ownerPassword, cookie, tabIds }, the tab ids in rank order. */
export async function seed(origin) {
  const ownerPassword = "browser-pass-owner-password";
  const setup = await api(origin, "POST", "/api/setup", { password: ownerPassword });
  if (setup.status !== 201) throw new Error(`seed setup failed: ${setup.status} ${JSON.stringify(setup.body)}`);
  const cookie = setup.cookie;

  const state = (await api(origin, "GET", "/api/state", undefined, cookie)).body;
  const tabIds = state.tabs.map((tab) => tab.id);
  if (tabIds.length === 0) throw new Error("seed found no tabs in the migrated state");
  const serverId = state.servers[0]?.id ?? null;

  const tiles = [
    { tab: tabIds[0], label: "Proxmox VE", url: "https://proxmox.invalid:8006/", icon: "mdi-server", server: serverId },
    { tab: tabIds[0], label: "Router", url: "https://router.invalid/", icon: "mdi-router" },
    { tab: tabIds[0], label: "A very long tile label that has to wrap inside its card", url: "https://storage.invalid/", icon: "mdi-harddisk", server: serverId },
    { tab: tabIds.at(-1), label: "Jellyfin", url: "https://media.invalid/", icon: "mdi-television", server: serverId },
  ];
  for (const tile of tiles) {
    const created = await api(origin, "POST", "/api/tiles", { tab_id: tile.tab, label: tile.label, url: tile.url, icon: tile.icon, server_id: tile.server ?? null }, cookie);
    if (created.status !== 201) throw new Error(`seed tile failed: ${created.status} ${JSON.stringify(created.body)}`);
  }

  return { ownerPassword, cookie, tabIds };
}

/** Launches Chrome against the app and returns { browser, page }. `scheme` sets the OS colour scheme
 *  the page sees (headless Chrome otherwise reports dark, which would make every run start at night);
 *  it is set before the first load, so the app's first theme decision sees it. The caller closes with
 *  end(). */
export async function launchBrowser(origin, { scheme = "light" } = {}) {
  const executablePath = findBrowser();
  if (!executablePath) throw new Error("no Chromium found");
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
  await page.goto(`${origin}/`, { waitUntil: "networkidle0" });
  return { browser, page };
}

// --- page interaction helpers ---

/** Clicks the first button whose trimmed text equals `label` (Quasar buttons are real <button>s). */
export async function clickButtonByText(page, label) {
  const clicked = await page.evaluate((text) => {
    const button = [...document.querySelectorAll("button")].find((entry) => entry.textContent.trim() === text);
    if (!button) return false;
    button.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`no button labelled "${label}" is on the page`);
}

/** The theme toggle's aria-label ("Switch to night mode" while light, day mode back while dark). */
export async function themeToggleLabel(page) {
  return page.evaluate(() => [...document.querySelectorAll("button")].find((entry) => (entry.getAttribute("aria-label") ?? "").startsWith("Switch to"))?.getAttribute("aria-label") ?? null);
}

/** True once the app has painted night mode; used to wait for Vue's re-render after a toggle. */
export function waitForDark(page, dark) {
  return page.waitForFunction((expected) => document.body.classList.contains("body--dark") === expected, { timeout: 15_000 }, dark);
}

/** Sleeps before colours are read: Chrome settles the night-mode cascade over a few frames after the
 *  class flips, and reading sooner returns the previous theme's values (measured: 245 -> 197 -> 29). */
export function settle(milliseconds = 400) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

// --- colour measurement (WCAG 2.1 relative luminance and contrast ratio) ---

/** Parses a computed colour ("rgb(102, 102, 102)", "rgba(0, 0, 0, 0)") into [r, g, b, a]: channels
 *  0-255, alpha 0-1. Throws on anything else, so a missing style fails loudly instead of measuring 0. */
export function parseColor(value) {
  const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+\s*([\d.]+%?))?\s*\)$/.exec(value);
  if (!match) throw new Error(`unparsed colour: ${value}`);
  const alpha = match[4] === undefined ? 1 : match[4].endsWith("%") ? Number(match[4].slice(0, -1)) / 100 : Number(match[4]);
  return [Number(match[1]), Number(match[2]), Number(match[3]), alpha];
}

/** WCAG relative luminance of an sRGB colour (channels 0-255), the value contrast() measures against. */
export function luminance([r, g, b]) {
  const channel = (value) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio of two opaque computed colours: (lighter + 0.05) / (darker + 0.05), 1..21. */
export function contrast(foreground, background) {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Reads `samples` (name -> CSS selector) out of the page in one evaluate: each entry's computed text
 *  colour, the first opaque background above it (walking up from the element to <html>), and its font
 *  size/weight so a caller can apply WCAG's large-text threshold. Missing selectors report found:false
 *  rather than throwing, so one renamed class cannot hide every other measurement. */
export function measureColours(page, samples) {
  return page.evaluate((entries) => {
    const opaque = (value) => {
      const numbers = value.match(/[\d.]+/g);
      if (!numbers) return false;
      const alpha = numbers.length === 4 ? Number(numbers[3]) : 1;
      return alpha > 0;
    };

    return entries.map(([name, selector]) => {
      const element = document.querySelector(selector);
      if (!element) return { name, selector, found: false };
      const styles = getComputedStyle(element);

      // Walk up to <html> and stop: falling back to document.documentElement would revisit it forever.
      let background = null;
      let source = null;
      for (let node = element; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) {
        const candidate = getComputedStyle(node).backgroundColor;
        if (opaque(candidate)) {
          background = candidate;
          source = node === element ? selector : `${node.tagName.toLowerCase()}${node.className ? `.${String(node.className).trim().split(/\s+/).join(".")}` : ""}`;
          break;
        }
      }
      // Nothing opaque in the tree (a translucent page): Chrome paints white behind it.
      if (!background) {
        background = "rgb(255, 255, 255)";
        source = "page-default-white";
      }

      return { name, selector, found: true, color: styles.color, background, backgroundSource: source, fontSize: Number.parseFloat(styles.fontSize), fontWeight: Number(styles.fontWeight), text: element.textContent.trim().slice(0, 40) };
    });
  }, Object.entries(samples));
}

/** Reads each sample selector's computed text and background colour in one evaluate, as
 *  "color on background"; a selector that is not on this page yields null so callers can skip it. */
export function readColours(page, samples) {
  return page.evaluate((entries) => Object.fromEntries(entries.map(([name, selector]) => {
    const element = document.querySelector(selector);
    if (!element) return [name, null];
    const styles = getComputedStyle(element);
    return [name, `${styles.color} on ${styles.backgroundColor}`];
  })), Object.entries(samples));
}

/** Prints one measured line per sample: ratio to two decimals and the WCAG AA verdict for its size. */
export function formatMeasurement(entry) {
  if (!entry.found) return `${entry.name.padEnd(28)} MISSING (${entry.selector})`;
  const ratio = contrast(parseColor(entry.color), parseColor(entry.background));
  const large = entry.fontSize >= 24 || (entry.fontSize >= 18.66 && entry.fontWeight >= 700);
  const threshold = large ? 3 : 4.5;
  const verdict = ratio >= threshold ? `AA ok (${threshold}:1)` : `below AA ${threshold}:1`;
  return `${entry.name.padEnd(28)} ${ratio.toFixed(2)}:1  ${verdict}  ${entry.color} on ${entry.background}`;
}
