// Tile and tab rendering at real viewport widths: jsdom has no layout, so wrapping, overflow and the
// tab strip are only measurable in Chrome. Checks that nothing is clipped or scrolls sideways, that
// cards keep their size across widths, and that switching tabs really swaps the tiles shown.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clickButtonByText, findBrowser, launchBrowser, seed, startApp } from "./support.js";

const browser = findBrowser();
const suite = browser ? describe : describe.skip;

/** Viewports the app is used at: a phone, a tablet and a desktop window. */
const WIDTHS = [
  { name: "phone", width: 360 },
  { name: "tablet", width: 768 },
  { name: "desktop", width: 1440 },
];

suite("tiles and tabs render at real widths", () => {
  let app;
  let page;
  let end;

  beforeAll(async () => {
    app = await startApp();
    await seed(app.origin);
    ({ browser: end, page } = await launchBrowser(app.origin));
  });

  afterAll(async () => {
    await end?.close();
    await app?.close();
  });

  /** Geometry the page reports at its current width: overflow, card boxes, tab strip. */
  function geometry() {
    return page.evaluate(() => {
      const cards = [...document.querySelectorAll(".q-card.tile")].map((card) => {
        const box = card.getBoundingClientRect();
        return { label: card.querySelector(".tile-label")?.textContent.trim(), width: Math.round(box.width), left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top) };
      });
      const strip = document.querySelector(".bg-grey-2");
      const tabs = [...document.querySelectorAll(".q-tab")].map((tab) => ({ label: tab.textContent.trim(), width: Math.round(tab.getBoundingClientRect().width), height: Math.round(tab.getBoundingClientRect().height) }));
      return {
        viewport: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        cards,
        rows: new Set(cards.map((card) => card.top)).size,
        stripHeight: Math.round(strip?.getBoundingClientRect().height ?? 0),
        tabs,
        indicator: Boolean(document.querySelector(".q-tab__indicator")),
      };
    });
  }

  for (const { name, width } of WIDTHS) {
    it(`lays tiles and tabs out at ${name} width (${width}px)`, async () => {
      await page.setViewport({ width, height: 900 });
      await page.reload({ waitUntil: "networkidle0" });

      const measured = await geometry();
      expect(measured.viewport).toBe(width);
      // Nothing may push the page sideways: a clipped tile or an un-scrollable strip shows up here.
      expect(measured.scrollWidth, `horizontal overflow at ${name}: ${measured.scrollWidth} > ${measured.viewport}`).toBeLessThanOrEqual(width + 1);

      expect(measured.cards.length).toBeGreaterThan(0);
      for (const card of measured.cards) {
        expect(card.width, `${card.label} is not the card's fixed width at ${name}`).toBe(150);
        expect(card.left).toBeGreaterThanOrEqual(0);
        expect(card.right, `${card.label} hangs off the right edge at ${name}`).toBeLessThanOrEqual(width);
      }

      // The tab strip stays a real strip and every tab is big enough to hit.
      expect(measured.stripHeight).toBeGreaterThan(20);
      for (const tab of measured.tabs) {
        expect(tab.height, `${tab.label} has no height at ${name}`).toBeGreaterThan(20);
        expect(tab.width, `${tab.label} is collapsed at ${name}`).toBeGreaterThan(20);
      }
      expect(measured.indicator).toBe(true); // the active tab's indicator is rendered
      process.stdout.write(`${name} ${width}px: ${measured.cards.length} tiles in ${measured.rows} rows, strip ${measured.stripHeight}px, tabs ${measured.tabs.map((tab) => tab.label).join(" / ")}\n`);
    });
  }

  it("swaps the tiles when a tab is clicked at desktop width", async () => {
    await page.setViewport({ width: 1440, height: 900 });
    await page.reload({ waitUntil: "networkidle0" });

    const before = (await geometry()).cards.map((card) => card.label);
    const tabs = await page.evaluate(() => [...document.querySelectorAll(".q-tab")].map((tab) => tab.textContent.trim()));
    expect(tabs.length).toBeGreaterThan(1); // more than one tab to switch to

    await page.evaluate((label) => {
      document.querySelectorAll(".q-tab")[1].click(); // the second tab
    }, tabs[1]);
    await new Promise((resolve) => setTimeout(resolve, 150));

    const after = (await geometry()).cards.map((card) => card.label);
    expect(after.length).toBeGreaterThan(0);
    expect(after, "the second tab shows the same tiles as the first").not.toEqual(before);
    expect(await page.evaluate(() => document.querySelector(".q-tab--active")?.textContent.trim())).toBe(tabs[1]);
  });

  it("keeps the admin panel usable at phone width", async () => {
    await page.setViewport({ width: 360, height: 900 });
    await page.goto(`${app.origin}/panel`, { waitUntil: "networkidle0" });
    await page.type('input[type=password]', "browser-pass-owner-password");
    await clickButtonByText(page, "Continue");
    await page.waitForFunction(() => !document.querySelector(".login"), { timeout: 15_000 });

    const measured = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      tabs: [...document.querySelectorAll(".q-tab")].map((tab) => Math.round(tab.getBoundingClientRect().height)),
      cards: document.querySelectorAll(".q-card.mini").length,
    }));

    expect(measured.scrollWidth).toBeLessThanOrEqual(measured.viewport + 1); // no sideways scroll
    for (const height of measured.tabs) expect(height).toBeGreaterThan(20);
    expect(measured.cards).toBeGreaterThan(0); // the seeded tiles are listed, not an empty panel
  });
});
