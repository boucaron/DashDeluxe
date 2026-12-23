// App.vue: dashboard vs admin view selection from the path, tab switching driven by state.tabs,
// the probe switch reaching the tiles, and the dark-mode toggle in the header. fetch is mocked with
// a fixed /api/state payload; no live server is involved.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { Dark } from "quasar";
import App from "../src/App.vue";
import { cleanupMounts, mockFetch, mountWithQuasar, resetEnvironment, STATE } from "./support.js";

function dashboardRoutes() {
  return {
    "GET /api/state": { payload: STATE },
    "GET /api/session": { payload: { authenticated: true } },
  };
}

describe("App", () => {
  // jsdom refuses location.pathname assignment (it treats it as a navigation), so App.vue's one
  // read of the path is served by a replaceable stand-in object instead.
  let originalLocation;

  beforeEach(() => {
    resetEnvironment();
    originalLocation = window.location;
  });

  afterEach(() => {
    cleanupMounts();
    Object.defineProperty(window, "location", { value: originalLocation, configurable: true, writable: true });
  });

  function setLocation(pathname) {
    Object.defineProperty(window, "location", { value: { ...originalLocation, pathname }, configurable: true, writable: true });
  }

  // AdminPanel is an async component, so its chunk resolves through Vitest's module runner over
  // real I/O: dozens of microtask flushes are not enough, so flush until the panel's text renders.
  async function flushAdminPanel(wrapper, text) {
    for (let i = 0; i < 1000 && !wrapper.text().includes(text); i += 1) await flushPromises();
  }

  it("renders the dashboard with the tab bar and the active tab's tiles", async () => {
    mockFetch(dashboardRoutes());
    const wrapper = mountWithQuasar(App);
    await flushPromises();

    expect(wrapper.text()).toContain("Homelab");
    expect(wrapper.text()).toContain("Infrastructure");
    expect(wrapper.text()).toContain("Media");
    // Tab 0 is active: its tiles show, the other tab's do not.
    expect(wrapper.text()).toContain("Proxmox");
    expect(wrapper.text()).not.toContain("Jellyfin");
  });

  it("switches the tile grid when a tab is clicked", async () => {
    mockFetch(dashboardRoutes());
    const wrapper = mountWithQuasar(App);
    await flushPromises();

    const mediaTab = wrapper.findAll(".q-tab").find((tab) => tab.text() === "Media");
    expect(mediaTab).toBeDefined();
    await mediaTab.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Jellyfin");
    expect(wrapper.text()).not.toContain("Proxmox");
  });

  it("passes the probe switch down, so paused probing hides the tiles' badges", async () => {
    // Tab 0 holds two tiles, both with a status row: probing on means two badges.
    mockFetch(dashboardRoutes());
    const enabled = mountWithQuasar(App);
    await flushPromises();
    expect(enabled.findAll(".q-badge").length).toBe(2);

    mockFetch({
      "GET /api/state": { payload: { ...STATE, probe_enabled: false } },
      "GET /api/session": { payload: { authenticated: true } },
    });
    const paused = mountWithQuasar(App);
    await flushPromises();

    // The tiles themselves still render — only the status foot is gone, and with it the status code
    // and latency the badge would have shown.
    expect(paused.text()).toContain("Proxmox");
    expect(paused.text()).toContain("Router");
    expect(paused.findAll(".q-badge").length).toBe(0);
    expect(paused.text()).not.toContain("200 12ms");
  });

  it("shows the admin panel when the path matches admin_path", async () => {
    setLocation("/panel");
    mockFetch(dashboardRoutes());
    const wrapper = mountWithQuasar(App);
    await flushPromises();
    await flushAdminPanel(wrapper, "Add tile");

    // The dashboard header is hidden at the admin path; the panel's own UI renders instead.
    expect(wrapper.text()).toContain("Admin");
    expect(wrapper.text()).toContain("Add tile");
    expect(wrapper.find(".q-header").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Homelab");
  });

  it("shows the admin panel at the path with a trailing slash too", async () => {
    setLocation("/panel/");
    mockFetch(dashboardRoutes());
    const wrapper = mountWithQuasar(App);
    await flushPromises();
    await flushAdminPanel(wrapper, "Add tile");

    // The pathname is stripped of trailing slashes before the comparison, so /panel/ matches.
    expect(wrapper.text()).toContain("Add tile");
    expect(wrapper.find(".q-header").exists()).toBe(false);
  });

  it("shows the admin panel for a legacy non-ASCII admin_path at its percent-encoded pathname", async () => {
    // A legacy install may have a non-ASCII admin_path stored (the server rejects them now, but
    // old rows remain): the browser percent-encodes the pathname, and App.vue decodes it before
    // comparing, so /caf%C3%A9 still matches the stored "/café".
    setLocation("/caf%C3%A9");
    mockFetch({
      "GET /api/state": { payload: { ...STATE, admin_path: "/café" } },
      "GET /api/session": { payload: { authenticated: true } },
    });
    const wrapper = mountWithQuasar(App);
    await flushPromises();
    await flushAdminPanel(wrapper, "Add tile");

    expect(wrapper.text()).toContain("Add tile");
    expect(wrapper.find(".q-header").exists()).toBe(false);
  });

  it("keeps the dashboard at any other path", async () => {
    setLocation("/somewhere-else");
    mockFetch(dashboardRoutes());
    const wrapper = mountWithQuasar(App);
    await flushPromises();

    expect(wrapper.find(".q-header").exists()).toBe(true);
    expect(wrapper.text()).toContain("Proxmox");
  });

  it("flips dark mode from the header toggle and reflects it in body state", async () => {
    mockFetch(dashboardRoutes());
    const wrapper = mountWithQuasar(App);
    await flushPromises();

    const nightButton = wrapper.find('button[aria-label="Switch to night mode"]');
    expect(nightButton.exists()).toBe(true);
    expect(Dark.isActive).toBe(false);

    await nightButton.trigger("click");
    await flushPromises();
    expect(Dark.isActive).toBe(true);
    expect(document.body.classList.contains("body--dark")).toBe(true);
    // The toggle now offers the way back, driven by the same reactive state.
    expect(wrapper.find('button[aria-label="Switch to day mode"]').exists()).toBe(true);

    await wrapper.find('button[aria-label="Switch to day mode"]').trigger("click");
    await flushPromises();
    expect(Dark.isActive).toBe(false);
    expect(document.body.classList.contains("body--light")).toBe(true);
  });

  it("reports a failed state load as a notification", async () => {
    mockFetch({ "GET /api/state": { status: 500, payload: { error: "boom" } } });
    mountWithQuasar(App);
    await flushPromises();

    expect(document.body.textContent).toContain("boom");
  });

  it("replaces a non-JSON error body with a friendly notification message", async () => {
    // A proxy's HTML error page would otherwise surface its raw JSON.parse SyntaxError.
    mockFetch({ "GET /api/state": () => ({ status: 502, text: "<html>Bad Gateway</html>" }) });
    mountWithQuasar(App);
    await flushPromises();

    expect(document.body.textContent).toContain("server unreachable or returned an invalid response");
    expect(document.body.textContent).not.toContain("Unexpected token");
  });

  it("falls back to the status message when the error body is not an object", async () => {
    // A server or proxy answering a bare `null` body: reading `payload.error` on it must not throw a
    // TypeError, so the status-based fallback is the message instead.
    mockFetch({ "GET /api/state": () => ({ status: 502, text: "null" }) });
    mountWithQuasar(App);
    await flushPromises();

    expect(document.body.textContent).toContain("request failed (502)");
  });
});

describe("App freshness (visibility refetch + polling)", () => {
  // jsdom puts visibilityState only on Document.prototype with value "visible", so a configurable
  // own property on document shadows it for the test; afterEach deletes it again.
  function setStateVisibility(value) {
    Object.defineProperty(document, "visibilityState", { value, configurable: true });
  }

  function fireVisibilityChange() {
    document.dispatchEvent(new Event("visibilitychange"));
  }

  function stateFetches(calls) {
    return calls.filter((call) => call.method === "GET" && call.path === "/api/state").length;
  }

  beforeEach(() => {
    resetEnvironment();
  });

  afterEach(() => {
    cleanupMounts();
    vi.useRealTimers();
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("refetches state when the tab becomes visible again, and not while hidden", async () => {
    const { calls } = mockFetch(dashboardRoutes());
    mountWithQuasar(App);
    await flushPromises();
    const before = stateFetches(calls);

    setStateVisibility("hidden");
    fireVisibilityChange();
    await flushPromises();
    expect(stateFetches(calls)).toBe(before);

    setStateVisibility("visible");
    fireVisibilityChange();
    await flushPromises();
    expect(stateFetches(calls)).toBe(before + 1);
  });

  it("polls every 60s while visible, and stops polling while hidden", async () => {
    vi.useFakeTimers();
    const { calls } = mockFetch(dashboardRoutes());
    mountWithQuasar(App);
    await flushPromises();
    const before = stateFetches(calls);

    // Visible (jsdom default) on mount: the poll timer is armed and fires at 60s.
    vi.advanceTimersByTime(60_000);
    await flushPromises();
    expect(stateFetches(calls)).toBe(before + 1);

    // Hidden: the visibilitychange handler disarms the timer, so later advances fetch nothing.
    setStateVisibility("hidden");
    fireVisibilityChange();
    await flushPromises();
    vi.advanceTimersByTime(180_000);
    await flushPromises();
    expect(stateFetches(calls)).toBe(before + 1);
  });

  it("removes the listener and the poll timer on unmount", async () => {
    vi.useFakeTimers();
    const { calls } = mockFetch(dashboardRoutes());
    const wrapper = mountWithQuasar(App);
    await flushPromises();
    const before = stateFetches(calls);

    wrapper.unmount();

    // Neither a visibilitychange event nor the armed interval may trigger a fetch afterwards.
    setStateVisibility("visible");
    fireVisibilityChange();
    vi.advanceTimersByTime(120_000);
    await flushPromises();
    expect(stateFetches(calls)).toBe(before);
  });
});
