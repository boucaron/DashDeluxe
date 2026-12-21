// Shared helpers for component tests: the fixed /api/state payload, a fetch mock that records calls,
// and mounting with Quasar registered exactly as src/main.js registers it (components, Notify and
// Dark plugins, MDI v7 icon set) so internal icons and plugin state behave as in the app.

import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, vi } from "vitest";
import { Dark, Notify, Quasar } from "quasar";
import mdiIconSet from "quasar/icon-set/mdi-v7.js";

/** The plugins entry passed to every mount, mirroring src/main.js's app.use(Quasar, opts). It must
 *  stay a nested tuple: @vue/test-utils treats each element of global.plugins as its own plugin,
 *  so a flat [Quasar, opts] would install the options object and warn instead. */
export const quasarPlugins = [[Quasar, { plugins: { Notify, Dark }, iconSet: mdiIconSet }]];

// VTU 2.x replaced cleanup() with auto-unmount: every mount() registers with this hook, which
// unmounts all of them after each test. Each test file gets a fresh module graph, so this runs
// once per file. It registers before any test-file hook, and Vitest runs afterEach hooks in
// reverse registration order, so cleanupMounts() below still sees the wrappers first.
enableAutoUnmount(afterEach);

/** Fixed state payload the mocked API answers with; ids and labels are referenced across tests. */
export const STATE = {
  app_name: "Homelab",
  admin_path: "/panel",
  tabs: [
    { id: 1, label: "Infrastructure" },
    { id: 2, label: "Media" },
  ],
  tiles: [
    { id: 10, tab_id: 1, label: "Proxmox", url: "https://proxmox.local/", icon: "mdi-server", server_id: 1, server_name: "nas", degraded_ms: null, state: "up", status_code: 200, latency_ms: 12, icon_url: null },
    { id: 11, tab_id: 1, label: "Router", url: "https://router.local/", icon: "mdi-router", server_id: null, server_name: null, degraded_ms: null, state: "down", status_code: null, latency_ms: null, icon_url: null },
    { id: 12, tab_id: 2, label: "Jellyfin", url: "https://media.local/", icon: "mdi-television", server_id: 2, server_name: "proxmox", degraded_ms: null, state: "up", status_code: 200, latency_ms: 30, icon_url: null },
  ],
  servers: [
    { id: 1, name: "nas" },
    { id: 2, name: "proxmox" },
  ],
};

const mounted = [];

/** Mounts a component attached to a real DOM node (Quasar teleports popups and dialogs there),
 *  tracking it for cleanupMounts(). */
export function mountWithQuasar(component, { props = {} } = {}) {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const wrapper = mount(component, { props, global: { plugins: quasarPlugins }, attachTo: element });
  mounted.push({ wrapper, element });
  return wrapper;
}

/** Removes the host nodes mountWithQuasar() attached to; call it in afterEach. Component unmounting
 *  itself is handled by enableAutoUnmount above (running after this hook). */
export function cleanupMounts() {
  for (const { element } of mounted) {
    element.remove();
  }
  mounted.length = 0;
}

/** Resets shared plugin/storage state between tests: Dark back to light with its media listener
 *  removed, an empty localStorage, and a known system preference. */
export function resetEnvironment() {
  Dark.set(false);
  localStorage.clear();
  window.__setSystemDark(false);
}

/** Mocks global fetch from a route table keyed "METHOD /path". Routes map to a status/payload or a
 *  function returning one; an unmatched request throws so a missing mock fails the test loudly.
 *  Returns { calls, fetchImpl }; calls records { method, path, body } with parsed JSON bodies. */
export function mockFetch(routes) {
  const calls = [];
  const fetchImpl = vi.fn(async (url, init = {}) => {
    const method = init.method ?? "GET";
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    const key = `${method} ${path}`;
    if (!(key in routes)) throw new Error(`unmocked fetch: ${key}`);
    calls.push({ method, path, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const resolved = typeof routes[key] === "function" ? routes[key]() : routes[key];
    const { status = 200, payload = {} } = resolved;
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(payload) };
  });
  vi.stubGlobal("fetch", fetchImpl);
  return { calls, fetchImpl };
}

/** Finds a rendered button by its visible label text (dialog content is teleported to body). */
export function buttonByText(root, text) {
  const buttons = Array.from(root.querySelectorAll("button"));
  return buttons.find((button) => button.textContent.trim() === text);
}