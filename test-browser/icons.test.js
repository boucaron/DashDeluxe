// Internal Quasar icons in a real browser: the mdi-v7 webfont has to be loaded and every internal icon
// has to paint an actual glyph from it, not ligature text or an empty box. jsdom cannot answer this —
// it loads no stylesheet and draws nothing — so these checks run against the built app in Chrome.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBrowser, launchBrowser, seed, startApp } from "./support.js";

const browser = findBrowser();
const suite = browser ? describe : describe.skip;

suite("internal icons draw glyphs from the loaded webfont", () => {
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

  it("loads the Material Design Icons webfont and reports its faces", async () => {
    const faces = await page.evaluate(() => ({
      check: document.fonts.check('72px "Material Design Icons"'),
      loaded: [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family),
    }));

    expect(faces.check).toBe(true); // the family is available to render with, not just declared
    expect(faces.loaded).toContain("Material Design Icons");
  });

  it("gives every tile icon a private-use codepoint in that family", async () => {
    const glyphs = await page.evaluate(() => {
      const decode = (content) => {
        const unquoted = content.replace(/^"|"$/g, "");
        if (unquoted.startsWith("\\")) return String.fromCodePoint(Number.parseInt(unquoted.slice(1), 16));
        return [...unquoted].map((character) => character.codePointAt(0));
      };

      return [...document.querySelectorAll(".tile-icon.mdi")].map((element) => {
        const styles = getComputedStyle(element, "::before");
        const codepoints = decode(styles.content);
        return {
          icon: [...element.classList].filter((name) => name.startsWith("mdi-")).join(""),
          content: styles.content,
          codepoints,
          family: styles.fontFamily,
          box: element.getBoundingClientRect().width,
        };
      });
    });

    expect(glyphs.length).toBeGreaterThan(0); // the seeded tiles rendered glyphs to measure
    for (const glyph of glyphs) {
      expect(glyph.icon, glyph.icon).toMatch(/^mdi-/);
      expect(glyph.content, `${glyph.icon} has no ::before content`).not.toBe("none");
      // MDI's glyphs live in the Unicode private use area, so a codepoint there is a glyph request.
      expect(glyph.codepoints.every((codepoint) => codepoint >= 0xf000), `${glyph.icon}: ${JSON.stringify(glyph.codepoints)}`).toBe(true);
      expect(glyph.family).toContain("Material Design Icons");
      expect(glyph.box).toBeGreaterThan(0); // the icon element has a real box to draw in
    }
  });

  it("paints real, distinct glyphs rather than blanks or identical boxes", async () => {
    // Ink is counted by drawing each glyph into a canvas with the loaded family: a missing webfont or a
    // tofu fallback paints nothing (or the same box for every codepoint), so counts stay empty or equal.
    const inks = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 96;
      canvas.height = 96;
      const context = canvas.getContext("2d");
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.font = '72px "Material Design Icons"';
      context.fillStyle = "#000";

      const inkFor = (codepoint) => {
        context.clearRect(0, 0, 96, 96);
        context.fillText(codepoint, 48, 48);
        const pixels = context.getImageData(0, 0, 96, 96).data;
        let count = 0;
        for (let index = 3; index < pixels.length; index += 4) if (pixels[index] > 0) count += 1;
        return count;
      };

      const decode = (content) => {
        const unquoted = content.replace(/^"|"$/g, "");
        return unquoted.startsWith("\\") ? String.fromCodePoint(Number.parseInt(unquoted.slice(1), 16)) : unquoted;
      };

      return [...document.querySelectorAll(".tile-icon.mdi")].map((element) => {
        const icon = [...element.classList].filter((name) => name.startsWith("mdi-")).join("");
        const codepoint = decode(getComputedStyle(element, "::before").content);
        return { icon, codepoint, ink: inkFor(codepoint) };
      });
    });

    expect(inks.length).toBeGreaterThan(0);
    for (const entry of inks) expect(entry.ink, `${entry.icon} painted no pixels`).toBeGreaterThan(0);
    // Distinct icons must paint distinct ink: equal counts across different codepoints would mean one
    // fallback glyph standing in for all of them.
    const counts = new Set(inks.map((entry) => entry.ink));
    expect(counts.size, `all glyphs painted the same amount of ink: ${inks.map((e) => `${e.icon}=${e.ink}`).join(", ")}`).toBeGreaterThan(1);
  });

  it("draws the toolbar theme-toggle icon from the same font", async () => {
    const toggle = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="Switch to night mode"]');
      if (!button) return null;
      const icon = button.querySelector("i.mdi");
      const styles = getComputedStyle(icon, "::before");
      return { content: styles.content, family: styles.fontFamily, label: button.getAttribute("aria-label") };
    });

    expect(toggle).not.toBeNull();
    expect(toggle.label).toBe("Switch to night mode");
    expect(toggle.family).toContain("Material Design Icons");
    expect(toggle.content).not.toBe("none");
  });
});
