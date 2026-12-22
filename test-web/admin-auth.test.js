// AdminPanel.vue's gate, before any panel content exists: the sign-in card for a running API and the
// first-run card when the API asks for an owner password. What each posts, what unlocks the panel, and
// what happens when the password is refused. Previously only reached through the tile-form tests.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises } from "@vue/test-utils";
import AdminPanel from "../src/admin/AdminPanel.vue";
import { buttonByText, cleanupMounts, mockFetch, mountInLayout, resetEnvironment } from "./support.js";

/** Minimal GET /api/state shape: enough for the panel header and tile list after sign-in. */
const STATE = { tabs: [], servers: [], tiles: [] };

describe("AdminPanel sign-in", () => {
  beforeEach(() => resetEnvironment());
  afterEach(cleanupMounts);

  /** Mounts the panel unauthenticated (the session route answers authenticated: false) and flushes. */
  async function mountLocked(routes, state = null) {
    const { calls } = mockFetch({ "GET /api/session": { payload: { authenticated: false } }, ...routes });
    const wrapper = await mountInLayout(AdminPanel, { state });
    await flushPromises(); // onMounted resolves the session
    return { wrapper, calls };
  }

  it("shows the sign-in card and unlocks the panel after POST /api/login", async () => {
    const { wrapper, calls } = await mountLocked({ "POST /api/login": { payload: {} } });

    expect(wrapper.find(".login").exists()).toBe(true);
    expect(wrapper.text()).toContain("Owner sign-in");
    expect(wrapper.text()).not.toContain("Admin"); // no panel content while locked

    await wrapper.find("input[type=password]").setValue("correct-horse-battery");
    await buttonByText(wrapper.element, "Continue").click();
    await flushPromises();

    const login = calls.find((call) => call.method === "POST" && call.path === "/api/login");
    expect(login.body).toEqual({ password: "correct-horse-battery" });
    // The session cookie lands with the resolved call, so only then is the panel shown.
    expect(wrapper.find(".login").exists()).toBe(false);
    expect(wrapper.text()).toContain("Admin");
  });

  it("asks for a new owner password through POST /api/setup on first run", async () => {
    const { wrapper, calls } = await mountLocked({ "POST /api/setup": { payload: {} } }, { needs_setup: true });

    expect(wrapper.text()).toContain("Create the owner password");
    expect(wrapper.text()).not.toContain("Owner sign-in");

    await wrapper.find("input[type=password]").setValue("set-this-up-now-please");
    await buttonByText(wrapper.element, "Continue").click();
    await flushPromises();

    const setup = calls.find((call) => call.method === "POST" && call.path === "/api/setup");
    expect(setup.body).toEqual({ password: "set-this-up-now-please" });
    expect(calls.some((call) => call.path === "/api/login")).toBe(false); // never signs in on first run
    expect(wrapper.find(".login").exists()).toBe(false);
  });

  it("stays on the card and reports a refused password", async () => {
    const { wrapper, calls } = await mountLocked({ "POST /api/login": { status: 401, payload: { error: "wrong password" } } });

    await wrapper.find("input[type=password]").setValue("not-the-password");
    await buttonByText(wrapper.element, "Continue").click();
    await flushPromises();

    expect(calls.some((call) => call.method === "POST" && call.path === "/api/login")).toBe(true);
    expect(document.body.textContent).toContain("wrong password");
    expect(wrapper.find(".login").exists()).toBe(true); // still locked
    expect(wrapper.text()).not.toContain("Admin");
    // A refused password stays in the field: the owner corrects it without retyping. The field
    // is cleared only once the sign-in succeeds (which unmounts the card).
    expect(wrapper.find("input[type=password]").element.value).toBe("not-the-password");
  });

  it("signs in on Enter without needing the button", async () => {
    const { wrapper, calls } = await mountLocked({ "POST /api/login": { payload: {} } });

    const input = wrapper.find("input[type=password]");
    await input.setValue("correct-horse-battery");
    input.element.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    await flushPromises();

    expect(calls.some((call) => call.method === "POST" && call.path === "/api/login")).toBe(true);
    expect(wrapper.find(".login").exists()).toBe(false);
  });
});
