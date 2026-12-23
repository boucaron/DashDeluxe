// Shared helpers for component tests: the fixed /api/state payload, a fetch mock that records calls,
// and mounting with Quasar registered exactly as src/main.js registers it (components, Notify and
// Dark plugins, MDI v7 icon set) so internal icons and plugin state behave as in the app.

import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { h } from "vue";
import { afterEach, vi } from "vitest";
import { Dark, Notify, QLayout, QPageContainer, Quasar } from "quasar";
import mdiIconSet from "quasar/icon-set/mdi-v7.js";
import { stopFollowingSystem, themePlugin } from "../src/theme.js";

/** The plugin entries passed to every mount, mirroring src/main.js: Quasar with its options (Dark is
 *  auto-installed by Quasar itself and filtered out of any list we pass), then the app's own theme
 *  plugin. Each element of global.plugins is its own plugin, so a flat [Quasar, opts] would install
 *  the options object and warn instead. */
export const quasarPlugins = [[Quasar, { plugins: { Notify }, iconSet: mdiIconSet }], themePlugin];

// VTU 2.x replaced cleanup() with auto-unmount: every mount() registers with this hook, which
// unmounts all of them after each test. Each test file gets a fresh module graph, so this runs
// once per file. It registers before any test-file hook, and Vitest runs afterEach hooks in
// reverse registration order, so cleanupMounts() below still sees the wrappers first.
enableAutoUnmount(afterEach);

/** Fixed state payload the mocked API answers with; ids and labels are referenced across tests. */
export const STATE = {
  app_name: "Homelab",
  admin_path: "/panel",
  // The probe switch the dashboard reads from this payload; true keeps the tiles' status badges.
  probe_enabled: true,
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

/** Mounts `component` inside a real QLayout + QPageContainer with its mount promises flushed: Quasar's
 *  q-page renders nothing outside a layout, so anything that lives under App.vue's layout needs one. */
export async function mountInLayout(component, props = {}) {
  const Root = {
    setup() {
      return () => h(QLayout, { view: "hHh lpR fFf" }, () => [h(QPageContainer, () => [h(component, props)])]);
    },
  };
  const wrapper = mountWithQuasar(Root);
  await flushPromises();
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

/** Resets shared plugin/storage state between tests: Dark back to light with no media listener left
 *  (tests that call initTheme() directly have no app to unmount, so nothing else removes it), an empty
 *  localStorage, and a known system preference. */
export function resetEnvironment() {
  Dark.set(false);
  stopFollowingSystem();
  localStorage.clear();
  window.__setSystemDark(false);
}

/** Mocks global fetch from a route table keyed "METHOD /path" (the query string is not part of the
 *  key, so one route serves every variant of it). Routes map to a status/payload or a function
 *  returning one; an optional `text` string replaces the JSON-stringified payload, so a route can
 *  answer with a raw non-JSON body (a proxy's HTML error page). An unmatched request throws so a
 *  missing mock fails the test loudly.
 *  Returns { calls, fetchImpl }; calls records { method, path, search, body }. A JSON body is parsed;
 *  anything else (an uploaded icon is a File) is recorded as it was sent. */
export function mockFetch(routes) {
  const calls = [];
  const fetchImpl = vi.fn(async (url, init = {}) => {
    const method = init.method ?? "GET";
    const target = new URL(String(url), "http://mock.internal");
    const key = `${method} ${target.pathname}`;
    if (!(key in routes)) throw new Error(`unmocked fetch: ${key}`);
    calls.push({ method, path: target.pathname, search: target.search || undefined, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    const resolved = typeof routes[key] === "function" ? routes[key]() : routes[key];
    const { status = 200, payload = {}, text } = resolved;
    return { ok: status >= 200 && status < 300, status, text: async () => text ?? JSON.stringify(payload) };
  });
  vi.stubGlobal("fetch", fetchImpl);
  return { calls, fetchImpl };
}

/** Opens the q-select whose field carries `labelText` and returns its popup option elements. Raw DOM:
 *  popups teleport to body while the component is attached to a real node, so they are not inside the
 *  wrapper's element. Throws when no such field is rendered, which is a test mistake, not a claim. */
export async function openSelect(wrapper, labelText) {
  const field = wrapper.findAll(".q-field").find((entry) => entry.text().includes(labelText));
  if (!field) throw new Error(`no q-field labelled "${labelText}" is rendered`);
  await field.find(".q-field__control").trigger("click");
  await flushPromises();
  return Array.from(document.querySelectorAll(".q-menu .q-item")).filter((item) => item.textContent.trim() !== "");
}

/** Finds a rendered button by its visible label text (dialog content is teleported to body). */
export function buttonByText(root, text) {
  const buttons = Array.from(root.querySelectorAll("button"));
  return buttons.find((button) => button.textContent.trim() === text);
}
