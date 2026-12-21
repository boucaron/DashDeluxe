// Day/night mode: Quasar's Dark plugin drives the body class and every dark-aware component, but its
// "auto" mode registers a matchMedia listener that nothing removes when the app goes away (its install
// has no teardown, and a re-install is skipped). This module therefore owns the system-preference
// listener itself and hands Quasar only explicit light/dark values: one listener per app, removed when
// that app unmounts.

import { Dark } from "quasar";

const STORAGE_KEY = "dashdeluxe.theme";

// Our MediaQueryList while no explicit choice is stored; null when the app is not following the system.
let media = null;

/** Removes the system-preference listener. Safe to call when nothing is registered. */
export function stopFollowingSystem() {
  if (media === null) return;
  media.removeEventListener("change", onSystemPreference);
  media = null;
}

function onSystemPreference(event) {
  Dark.set(event.matches);
}

/** Applies the theme on load: a stored light/dark choice wins; with nothing stored yet, follow the
 *  system preference and keep following it until an explicit choice is made. */
export function initTheme() {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === "dark" || stored === "light") {
    stopFollowingSystem();
    Dark.set(stored === "dark");
    return;
  }
  if (media === null) {
    media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", onSystemPreference);
  }
  Dark.set(media.matches);
}

/** Flips day/night and stores the explicit choice, so it beats the system preference from now on. */
export function toggleTheme() {
  const dark = !Dark.isActive;
  localStorage.setItem(STORAGE_KEY, dark ? "dark" : "light");
  stopFollowingSystem();
  Dark.set(dark);
}

/** App-owned wrapper around Quasar's Dark: applies the theme when the app installs (Quasar must be
 *  installed first, so $q.dark exists) and removes the listener when the app unmounts — Vue runs the
 *  cleanup registered with app.onUnmount() from app.unmount(). */
export const themePlugin = {
  install(app) {
    initTheme();
    app.onUnmount(stopFollowingSystem);
  },
};
