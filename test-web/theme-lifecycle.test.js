// The app-owned theme wrapper (src/theme.js) around Quasar's Dark plugin: it registers exactly one
// matchMedia listener while following the system preference and removes it when the app unmounts.
// Quasar's own Dark plugin cannot do this — its install() has no teardown and a second install is
// skipped (`if (this.__installed) return`), so its "auto" listener outlives every app that used it.
// Listener counts come from setup.js's matchMedia fake (window.__mediaListeners()); they are cumulative
// over the file, so each test measures the change since its own start.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Dark } from "quasar";
import { toggleTheme } from "../src/theme.js";
import { cleanupMounts, mountWithQuasar, resetEnvironment } from "./support.js";

// A root component with no behaviour of its own: the lifecycle under test is the plugin every mount
// installs, not anything a page component does.
const Root = { template: "<div>root</div>" };

/** Listener counts as they stand now. */
function listeners() {
  return window.__mediaListeners();
}

/** How many listeners were registered and removed between `before` and now. */
function since(before) {
  const after = listeners();
  return { added: after.added - before.added, removed: after.removed - before.removed, live: after.live };
}

describe("theme listener lifecycle", () => {
  beforeEach(() => resetEnvironment());
  afterEach(() => cleanupMounts());

  it("registers one listener while following the system and removes it on unmount", () => {
    const before = listeners();
    const wrapper = mountWithQuasar(Root);
    expect(since(before)).toMatchObject({ added: 1, removed: 0, live: 1 });
    expect(Dark.isActive).toBe(false); // nothing stored, and the system preference is light

    wrapper.unmount();
    expect(since(before)).toMatchObject({ added: 1, removed: 1, live: 0 });
  });

  it("registers no listener at all when a light/dark choice is stored", () => {
    const before = listeners();
    localStorage.setItem("dashdeluxe.theme", "dark");
    const wrapper = mountWithQuasar(Root);

    expect(since(before)).toMatchObject({ added: 0, removed: 0, live: 0 });
    expect(Dark.isActive).toBe(true);

    wrapper.unmount();
    expect(since(before)).toMatchObject({ added: 0, removed: 0, live: 0 });
  });

  it("stops following as soon as an explicit choice is made", () => {
    const before = listeners();
    const wrapper = mountWithQuasar(Root);
    expect(since(before)).toMatchObject({ live: 1 });

    // The stored choice wins from now on, so the listener is no longer needed.
    toggleTheme();
    expect(since(before)).toMatchObject({ added: 1, removed: 1, live: 0 });
    expect(localStorage.getItem("dashdeluxe.theme")).toBe("dark");

    // And it stays away: a later system switch no longer reaches the app.
    window.__setSystemDark(false);
    expect(Dark.isActive).toBe(true);
    wrapper.unmount();
  });

  it("repeated mount/unmount cycles do not accumulate listeners", () => {
    const before = listeners();
    const liveDuring = [];
    for (let cycle = 1; cycle <= 6; cycle += 1) {
      const wrapper = mountWithQuasar(Root);
      liveDuring.push(since(before).live);
      wrapper.unmount();
      expect(since(before).live, `listeners left after cycle ${cycle}`).toBe(0);
    }

    // Six boots registered six listeners and removed all six; none is left attached to the window.
    expect(since(before)).toMatchObject({ added: 6, removed: 6, live: 0 });
    expect(Math.max(...liveDuring)).toBe(1);
  });

  it("leaves the theme alone when the system preference changes after unmount", () => {
    const wrapper = mountWithQuasar(Root);
    wrapper.unmount();

    // With a listener still attached (what Quasar's plugin leaves behind) this OS switch would flip
    // the body class of an app that no longer exists.
    window.__setSystemDark(true);
    expect(Dark.isActive).toBe(false);
    expect(document.body.classList.contains("body--dark")).toBe(false);
  });
});
