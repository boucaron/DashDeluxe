// theme.js: which state applies on load (stored choice wins, system preference when nothing is
// stored), and the toggle round-trip that persists an explicit choice. Uses the real jsdom
// localStorage and Quasar's Dark plugin; the matchMedia fake in setup.js supplies the system side.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Dark } from "quasar";
import { initTheme, toggleTheme } from "../src/theme.js";
import { resetEnvironment } from "./support.js";

const STORAGE_KEY = "dashdeluxe.theme";

describe("theme", () => {
  beforeEach(() => resetEnvironment());
  afterEach(() => resetEnvironment());

  it("follows the system preference on a first visit with nothing stored", () => {
    window.__setSystemDark(true);
    initTheme();
    expect(Dark.isActive).toBe(true);
    expect(document.body.classList.contains("body--dark")).toBe(true);

    // Following is live: the OS switch alone applies, with no second initTheme().
    window.__setSystemDark(false);
    expect(Dark.isActive).toBe(false);
    expect(document.body.classList.contains("body--light")).toBe(true);
  });

  it("treats an empty or invalid stored value as no choice, like a first visit", () => {
    localStorage.setItem(STORAGE_KEY, "");
    window.__setSystemDark(true);
    initTheme();
    expect(Dark.isActive).toBe(true);

    localStorage.setItem(STORAGE_KEY, "banana");
    window.__setSystemDark(false);
    initTheme();
    expect(Dark.isActive).toBe(false);
  });

  it("lets a stored choice win over the system preference", () => {
    window.__setSystemDark(true);
    localStorage.setItem(STORAGE_KEY, "light");
    initTheme();
    expect(Dark.isActive).toBe(false);
    expect(document.body.classList.contains("body--light")).toBe(true);

    window.__setSystemDark(false);
    localStorage.setItem(STORAGE_KEY, "dark");
    initTheme();
    expect(Dark.isActive).toBe(true);
    expect(document.body.classList.contains("body--dark")).toBe(true);
  });

  it("toggle flips the state, stores the explicit choice, and round-trips", () => {
    Dark.set(false); // known start: light, no stored choice yet
    toggleTheme();
    expect(Dark.isActive).toBe(true);
    expect(localStorage.getItem(STORAGE_KEY)).toBe("dark");

    toggleTheme();
    expect(Dark.isActive).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBe("light");

    // The stored light choice now beats a dark system preference on the next load.
    window.__setSystemDark(true);
    initTheme();
    expect(Dark.isActive).toBe(false);
  });
});
