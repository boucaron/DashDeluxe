// Theme switching in a real browser: the toggle has to change what Chrome actually paints, on both the
// dashboard and the admin panel, keep the choice across a reload, and start from the OS preference when
// no choice is stored. Colours are read back with getComputedStyle, never from class names.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBrowser, launchBrowser, luminance, parseColor, readColours, seed, settle, startApp, themeToggleLabel, waitForDark } from "./support.js";

const browser = findBrowser();
const suite = browser ? describe : describe.skip;

/** Colours the toggle is expected to move, sampled by selector so a rename surfaces as null. Only
 *  elements that actually carry colour: `.q-layout` and `body` are transparent in day mode, so the card
 *  surface and the tab strip stand in for "the page got darker". */
const SAMPLES = {
  "tile card": ".q-card.tile",
  "tab strip": ".bg-grey-2",
  "tile label": ".tile-label",
  "tile server line": ".tile-server",
  "card section": ".q-card__section",
};

suite("theme toggle repaints the app", () => {
  let app;
  let ownerPassword;

  beforeAll(async () => {
    app = await startApp();
    ({ ownerPassword } = await seed(app.origin));
  });

  afterAll(async () => {
    await app?.close();
  });

  /** Clicks the header's icon-only theme toggle by its accessible name (it has no text). */
  async function toggle(page) {
    const label = await themeToggleLabel(page);
    expect(label, "no theme toggle is rendered").not.toBeNull();
    await page.click(`button[aria-label="${label}"]`);
    await waitForDark(page, label === "Switch to night mode");
    await settle(); // let Chrome finish repainting before anything reads colours
  }

  /** Every sample that exists on this page, measured as its text and background colours. */
  async function measured(page) {
    const read = await readColours(page, SAMPLES);
    return Object.fromEntries(Object.entries(read).filter(([, value]) => value !== null));
  }

  /** Surfaces get darker at night; text and strips must not keep their day values. */
  function surfaceLuminance(colour) {
    const [, background] = colour.split(" on ");
    return luminance(parseColor(background));
  }

  it("starts light when the OS asks for light, then repaints every sampled colour", async () => {
    const { browser: end, page } = await launchBrowser(app.origin, { scheme: "light" });
    try {
      expect(await themeToggleLabel(page)).toBe("Switch to night mode"); // nothing stored, OS says light
      expect(await page.evaluate(() => document.body.classList.contains("body--dark"))).toBe(false);

      const before = await measured(page);
      expect(Object.keys(before).length).toBeGreaterThan(0); // samples actually rendered

      await toggle(page);
      const after = await measured(page);

      for (const name of Object.keys(before)) {
        expect(after[name], `${name}: ${before[name]} -> ${after[name]}`).not.toBe(before[name]);
      }
      expect(surfaceLuminance(after["tile card"])).toBeLessThan(surfaceLuminance(before["tile card"]));
      expect(await themeToggleLabel(page)).toBe("Switch to day mode"); // offers the way back
    } finally {
      await end.close();
    }
  });

  it("keeps the owner's choice across a reload", async () => {
    const { browser: end, page } = await launchBrowser(app.origin, { scheme: "dark" });
    try {
      // The OS already asked for dark; choosing day mode is the only way to prove the choice sticks.
      expect(await themeToggleLabel(page)).toBe("Switch to day mode");
      await toggle(page);
      expect(await page.evaluate(() => localStorage.getItem("dashdeluxe.theme"))).toBe("light");

      await page.reload({ waitUntil: "networkidle0" });
      expect(await page.evaluate(() => document.body.classList.contains("body--dark"))).toBe(false);
      expect(await themeToggleLabel(page)).toBe("Switch to night mode");
    } finally {
      await end.close();
    }
  });

  it("follows the OS when nothing is stored", async () => {
    const { browser: end, page } = await launchBrowser(app.origin, { scheme: "dark" });
    try {
      expect(await page.evaluate(() => document.body.classList.contains("body--dark"))).toBe(true);
      // Following is not choosing: nothing is stored until the owner picks a mode.
      expect(await page.evaluate(() => localStorage.getItem("dashdeluxe.theme"))).toBe(null);
    } finally {
      await end.close();
    }
  });

  it("repaints the admin panel at its own path", async () => {
    const { browser: end, page } = await launchBrowser(app.origin, { scheme: "light" });
    try {
      // Sign in through the panel's own form so the measured page is the one owners see.
      await page.goto(`${app.origin}/panel`, { waitUntil: "networkidle0" });
      expect(await page.evaluate(() => document.querySelector(".login") !== null)).toBe(true);
      await page.type('input[type=password]', ownerPassword);
      const clicked = await page.evaluate(() => {
        const button = [...document.querySelectorAll("button")].find((entry) => entry.textContent.trim() === "Continue");
        if (!button) return false;
        button.click();
        return true;
      });
      expect(clicked).toBe(true);
      await page.waitForFunction(() => !document.querySelector(".login"), { timeout: 15_000 });

      const before = await measured(page);
      expect(before["card section"], "the panel shows cards once signed in").toBeDefined();

      await toggle(page);
      const after = await measured(page);

      for (const name of Object.keys(before)) {
        expect(after[name], `admin ${name}: ${before[name]} -> ${after[name]}`).not.toBe(before[name]);
      }
    } finally {
      await end.close();
    }
  });
});
