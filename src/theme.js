// Day/night mode: Quasar's Dark plugin drives the body class and every dark-aware component;
// this module only decides which state applies and remembers an explicit choice.

import { Dark } from "quasar";

const STORAGE_KEY = "dashdeluxe.theme";

/** Applies the theme on load: a stored light/dark choice wins; with nothing stored yet, follow
 *  the system preference (Quasar's "auto" mode also tracks later system changes until a choice). */
export function initTheme() {
  const stored = localStorage.getItem(STORAGE_KEY);
  Dark.set(stored === "dark" ? true : stored === "light" ? false : "auto");
}

/** Flips day/night and stores the explicit choice, so it beats the system preference from now on. */
export function toggleTheme() {
  const dark = !Dark.isActive;
  localStorage.setItem(STORAGE_KEY, dark ? "dark" : "light");
  Dark.set(dark);
}
