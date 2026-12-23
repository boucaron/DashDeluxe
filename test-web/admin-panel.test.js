// AdminPanel.vue: lists render from the state prop, tab and server add/rename run through the
// dialogs (never window.prompt), and clearing the audit log asks for confirmation before calling
// the API. fetch is mocked with fixed payloads; no live server.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises } from "@vue/test-utils";
import AdminPanel from "../src/admin/AdminPanel.vue";
import { buttonByText, cleanupMounts, mockFetch, mountInLayout, openSelect, resetEnvironment, STATE } from "./support.js";

/** GET /api/icons payload: one image no tile uses and one two tiles still point at. */
const ICON_LIST = {
  entries: [
    { id: 7, filename: "icon-a.png", mime_type: "image/png", byte_size: 20_480, in_use_by: 0, url: "/icons/icon-a.png", created_at: 1_700_000_000_000 },
    { id: 8, filename: "icon-b.webp", mime_type: "image/webp", byte_size: 512, in_use_by: 2, url: "/icons/icon-b.webp", created_at: 1_700_000_001_000 },
  ],
};

function panelRoutes(overrides = {}) {
  return {
    "GET /api/session": { payload: { authenticated: true } },
    // Mutation stubs the dialog flows need; api.request swallows unmocked-route throws, so a
    // missing route here would silently look like "the click did nothing".
    "POST /api/servers": { payload: { id: 3, name: "backup" } },
    "PATCH /api/servers/2": { payload: { id: 2, name: "pve" } },
    ...overrides,
  };
}

describe("AdminPanel", () => {
  let originalPrompt;
  let originalConfirm;

  beforeEach(() => {
    resetEnvironment();
    // jsdom leaves prompt/confirm unimplemented; replace them so tests control (and prove) which
    // dialog the component actually uses. Restored in afterEach.
    originalPrompt = window.prompt;
    originalConfirm = window.confirm;
    window.prompt = () => {
      throw new Error("window.prompt must not be used by these flows");
    };
    window.confirm = () => true;
  });

  afterEach(() => {
    cleanupMounts();
    window.prompt = originalPrompt;
    window.confirm = originalConfirm;
  });

  /** Mounts AdminPanel with the session authenticated (mountInLayout supplies the layout its q-page
   *  needs) and collects the panel's "changed" emissions. Returns { wrapper, events, calls }. */
  async function mountPanel(routes, state = STATE) {
    const { calls } = mockFetch(routes);
    const events = [];
    const wrapper = await mountInLayout(AdminPanel, { state, onChanged: () => events.push("changed") });
    await flushPromises(); // onMounted resolves the session
    return { wrapper, events, calls };
  }

  /** Types into the q-select labelled `labelText` so its @filter narrows the option list the way the
   *  picker documents it (opening with an empty input shows every bundled glyph, so tests narrow first). */
  async function typeIntoSelect(wrapper, labelText, text) {
    const field = wrapper.findAll(".q-field").find((entry) => entry.text().includes(labelText));
    expect(field, `field "${labelText}"`).toBeDefined();
    await field.find("input").setValue(text);
    await flushPromises();
  }

  /** Clicks the panel tab labelled `label` and lets its section load. */
  async function openSection(wrapper, label) {
    const tab = wrapper.findAll(".q-tab").find((entry) => entry.text() === label);
    expect(tab, `tab "${label}"`).toBeDefined();
    await tab.trigger("click");
    await flushPromises();
  }

  it("renders the tile list from state under the Tiles section", async () => {
    const { wrapper } = await mountPanel(panelRoutes());

    expect(wrapper.text()).toContain("Admin");
    expect(wrapper.text()).toContain("Infrastructure"); // tab heading above its tiles
    expect(wrapper.text()).toContain("Proxmox");
    expect(wrapper.text()).toContain("Router");
    expect(buttonByText(wrapper.element, "Add tile")).toBeDefined();
  });

  it("reports a failed session load as a notification and stays on the sign-in form", async () => {
    // App.vue's load() pattern: the first fetch failing surfaces through a notification, and the
    // panel keeps the unauthenticated view. Mounting cleanly is part of the assertion: the test
    // framework fails on an unhandled rejection, so no rejection escapes onMounted.
    const { calls } = mockFetch(panelRoutes({ "GET /api/session": { status: 500, payload: { error: "boom" } } }));
    const wrapper = await mountInLayout(AdminPanel, { state: STATE });
    await flushPromises(); // onMounted's session fetch rejects and is caught

    expect(document.body.textContent).toContain("boom");
    // Still unauthenticated: the sign-in card is shown, not the admin UI.
    expect(wrapper.text()).toContain("Owner sign-in");
    expect(wrapper.text()).not.toContain("Add tile");
    expect(calls.some((call) => call.method === "GET" && call.path === "/api/session")).toBe(true);
  });

  it("Dashboard button is a real link to / (vue-router is not installed; :to would render inert)", async () => {
    const { wrapper } = await mountPanel(panelRoutes());

    // QBtn renders an <a> only when given href; with :to (and no vue-router installed) it
    // renders an inert <button>, which is the trap this case pins down.
    const dashboard = wrapper.findAll("a").find((entry) => entry.text().includes("Dashboard"));
    expect(dashboard).toBeDefined();
    expect(dashboard.attributes("href")).toBe("/");
    expect(buttonByText(wrapper.element, "Dashboard")).toBeUndefined();
  });

  it("renders tabs and servers from state under the Tabs and servers section", async () => {
    const { wrapper } = await mountPanel(panelRoutes());

    const tabsTab = wrapper.findAll(".q-tab").find((tab) => tab.text() === "Tabs and servers");
    expect(tabsTab).toBeDefined();
    await tabsTab.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("nas");
    expect(wrapper.text()).toContain("proxmox");
    expect(wrapper.text()).toContain("Infrastructure");
    expect(buttonByText(wrapper.element, "Add server")).toBeDefined();
  });

  it("adds a server through the dialog without window.prompt", async () => {
    const { wrapper, events, calls } = await mountPanel(panelRoutes());

    const tabsTab = wrapper.findAll(".q-tab").find((tab) => tab.text() === "Tabs and servers");
    await tabsTab.trigger("click");
    await flushPromises();

    await buttonByText(wrapper.element, "Add server").click();
    await flushPromises();

    // The dialog is teleported to body; the prompt stub above would have thrown if it were used.
    const dialog = document.querySelector(".server-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Add server");

    const saveButton = buttonByText(dialog, "Save");
    expect(saveButton.disabled).toBe(true); // blank name keeps Save disabled

    const nameInput = dialog.querySelector("input");
    nameInput.value = "  backup  ";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();

    expect(buttonByText(dialog, "Save").disabled).toBe(false);
    await buttonByText(dialog, "Save").click();
    await flushPromises();

    expect(calls.some((call) => call.method === "POST" && call.path === "/api/servers" && call.body.name === "backup")).toBe(true);
    expect(events).toHaveLength(1);
  });

  it("renames a server through the same dialog, prefilled with its current name", async () => {
    const { wrapper, calls } = await mountPanel(panelRoutes());

    const tabsTab = wrapper.findAll(".q-tab").find((tab) => tab.text() === "Tabs and servers");
    await tabsTab.trigger("click");
    await flushPromises();

    // Server rows carry pencil (rename) then trash; pick the pencil on the "proxmox" row.
    const serverLists = wrapper.findAll(".q-list");
    const serverList = serverLists[serverLists.length - 1];
    const row = serverList.findAll(".q-item").find((item) => item.text().includes("proxmox"));
    expect(row).toBeDefined();
    await row.findAll("button")[0].trigger("click");
    await flushPromises();

    const dialog = document.querySelector(".server-dialog");
    expect(dialog.textContent).toContain("Rename server");
    const nameInput = dialog.querySelector("input");
    expect(nameInput.value).toBe("proxmox");

    nameInput.value = "pve";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    await buttonByText(dialog, "Save").click();
    await flushPromises();

    expect(calls.some((call) => call.method === "PATCH" && call.path === "/api/servers/2" && call.body.name === "pve")).toBe(true);
  });

  it("adds a tab through the dialog without window.prompt", async () => {
    const { wrapper, events, calls } = await mountPanel(
      panelRoutes({ "POST /api/tabs": { payload: { id: 3, rank: 2 } } }),
    );
    await openSection(wrapper, "Tabs and servers");

    await buttonByText(wrapper.element, "Add tab").click();
    await flushPromises();

    // The dialog is teleported to body; the prompt stub in beforeEach would have thrown if it were used.
    const dialog = document.querySelector(".tab-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Add tab");

    // Empty input does not submit: Save stays disabled, and clicking it sends nothing.
    expect(buttonByText(dialog, "Save").disabled).toBe(true);
    buttonByText(dialog, "Save").click();
    await flushPromises();
    expect(calls.some((call) => call.method === "POST" && call.path === "/api/tabs")).toBe(false);

    const nameInput = dialog.querySelector("input");
    nameInput.value = "  Games  ";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();

    expect(buttonByText(dialog, "Save").disabled).toBe(false);
    await buttonByText(dialog, "Save").click();
    await flushPromises();

    // The typed name reaches the API trimmed, as the prompt flow trimmed it.
    expect(calls.some((call) => call.method === "POST" && call.path === "/api/tabs" && call.body.label === "Games")).toBe(true);
    expect(events).toHaveLength(1);
  });

  it("renames a tab through the same dialog, prefilled with its current name", async () => {
    const { wrapper, calls } = await mountPanel(
      panelRoutes({ "PATCH /api/tabs/2": { payload: { ok: true } } }),
    );
    await openSection(wrapper, "Tabs and servers");

    // Tab rows carry up/down arrows, then pencil (rename) then trash; pick the pencil on "Media".
    const tabList = wrapper.findAll(".q-list")[0];
    const row = tabList.findAll(".q-item").find((item) => item.text().includes("Media"));
    expect(row).toBeDefined();
    await row.findAll("button")[2].trigger("click");
    await flushPromises();

    const dialog = document.querySelector(".tab-dialog");
    expect(dialog.textContent).toContain("Rename tab");
    const nameInput = dialog.querySelector("input");
    expect(nameInput.value).toBe("Media");

    nameInput.value = "Streaming";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    await buttonByText(dialog, "Save").click();
    await flushPromises();

    expect(calls.some((call) => call.method === "PATCH" && call.path === "/api/tabs/2" && call.body.label === "Streaming")).toBe(true);
  });

  it("lists uploaded icons with their type, size and how many tiles use them", async () => {
    const { wrapper, calls } = await mountPanel(panelRoutes({ "GET /api/icons": { payload: ICON_LIST } }));

    await openSection(wrapper, "Uploaded icons");

    expect(calls.some((call) => call.method === "GET" && call.path === "/api/icons")).toBe(true);
    const rows = wrapper.findAll(".q-item");
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain("icon-a.png");
    expect(rows[0].text()).toContain("image/png — 20.0 KiB — used by 0 tile(s)");
    // Bytes under 1 KiB stay exact instead of showing a fraction.
    expect(rows[1].text()).toContain("image/webp — 512 B — used by 2 tile(s)");
    expect(rows[0].find("img").attributes("src")).toBe("/icons/icon-a.png");
  });

  it("deletes an icon no tile uses after confirmation, then reloads the list", async () => {
    let iconLoads = 0;
    const { wrapper, calls } = await mountPanel(
      panelRoutes({
        "GET /api/icons": () => {
          iconLoads += 1;
          return { payload: ICON_LIST };
        },
        "DELETE /api/icons/7": { payload: {} },
      }),
    );
    await openSection(wrapper, "Uploaded icons");

    // The trash button on the unused row; window.confirm is stubbed to true by beforeEach.
    await wrapper.findAll(".q-item")[0].findAll("button")[0].trigger("click");
    await flushPromises();

    expect(calls.some((call) => call.method === "DELETE" && call.path === "/api/icons/7" && call.search === undefined)).toBe(true);
    // An unused image needs no replacement pick, and the list is read again.
    expect(wrapper.find(".q-select").exists()).toBe(false);
    expect(iconLoads).toBe(2);
  });

  it("declines the delete and leaves an unused icon alone", async () => {
    window.confirm = () => false;
    const { wrapper, calls } = await mountPanel(panelRoutes({ "GET /api/icons": { payload: ICON_LIST }, "DELETE /api/icons/7": { payload: {} } }));
    await openSection(wrapper, "Uploaded icons");

    await wrapper.findAll(".q-item")[0].findAll("button")[0].trigger("click");
    await flushPromises();

    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("makes an icon a tile still uses wait for a replacement, then deletes it with that fallback", async () => {
    const { wrapper, calls } = await mountPanel(
      panelRoutes({
        "GET /api/icons": { payload: ICON_LIST },
        "DELETE /api/icons/8": { payload: {} },
      }),
    );
    await openSection(wrapper, "Uploaded icons");

    // The second row is the image two tiles still point at.
    await wrapper.findAll(".q-item")[1].findAll("button")[0].trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain('Replace the icon of the 2 tile(s) using "icon-b.webp"');
    const deleteButton = buttonByText(wrapper.element, "Delete image");
    expect(deleteButton.disabled).toBe(true); // nothing picked yet

    await typeIntoSelect(wrapper, "Replacement icon", "mdi-router");
    const options = await openSelect(wrapper, "Replacement icon");
    const names = options.map((option) => option.textContent.trim());
    expect(names.every((name) => name.startsWith("mdi-router"))).toBe(true); // narrowed to what was typed
    expect(names).toContain("mdi-router");
    options[0].click();
    await flushPromises();

    expect(buttonByText(wrapper.element, "Delete image").disabled).toBe(false);
    await buttonByText(wrapper.element, "Delete image").click();
    await flushPromises();

    // The fallback travels as a query parameter the API re-points the tiles at.
    const deleteCall = calls.find((call) => call.method === "DELETE" && call.path === "/api/icons/8");
    expect(deleteCall.search).toBe("?fallback_icon=mdi-router");
  });

  it("loads probe settings when the section opens and saves them through PATCH", async () => {
    const { wrapper, calls } = await mountPanel(
      panelRoutes({
        "GET /api/probe-settings": { payload: { enabled: true, interval_s: 300, timeout_ms: 5_000, gap_ms: 250 } },
        // The server answers with the values it kept, which differ from what was sent.
        "PATCH /api/probe-settings": { payload: { enabled: true, interval_s: 45, timeout_ms: 3_000, gap_ms: 100 } },
      }),
    );
    await openSection(wrapper, "Probing");

    const numbers = () => Array.from(wrapper.element.querySelectorAll("input[type=number]")).map((input) => Number(input.value));
    expect(numbers()).toEqual([300, 5_000, 250]); // fields show what the API holds, not a default

    const inputs = wrapper.element.querySelectorAll("input[type=number]");
    inputs[0].value = "60";
    inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
    inputs[1].value = "4000";
    inputs[1].dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    const patch = calls.find((call) => call.method === "PATCH" && call.path === "/api/probe-settings");
    expect(patch.body).toEqual({ enabled: true, interval_s: 60, timeout_ms: 4_000, gap_ms: 250 }); // numbers, not strings
    expect(numbers()).toEqual([45, 3_000, 100]); // the answered values replace the form's
  });

  it("binds the enabled toggle to the probe settings and saves it in the PATCH body", async () => {
    const { wrapper, calls } = await mountPanel(
      panelRoutes({
        "GET /api/probe-settings": { payload: { enabled: false, interval_s: 300, timeout_ms: 5_000, gap_ms: 250 } },
        "PATCH /api/probe-settings": { payload: { enabled: true, interval_s: 300, timeout_ms: 5_000, gap_ms: 250 } },
      }),
    );
    await openSection(wrapper, "Probing");

    // The toggle is labelled and prefills from the GET, not from the default.
    expect(wrapper.text()).toContain("Probing enabled");
    const toggle = wrapper.find(".q-toggle");
    expect(toggle.exists()).toBe(true);
    expect(toggle.attributes("aria-checked")).toBe("false");

    // Clicking flips it; the save sends the boolean in the same body as the integer fields.
    await toggle.trigger("click");
    await flushPromises();
    expect(toggle.attributes("aria-checked")).toBe("true");

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    const patch = calls.find((call) => call.method === "PATCH" && call.path === "/api/probe-settings");
    expect(patch.body).toEqual({ enabled: true, interval_s: 300, timeout_ms: 5_000, gap_ms: 250 });
  });

  it("rejects an out-of-range interval in the UI before any request, then accepts the bound", async () => {
    const { wrapper, calls } = await mountPanel(
      panelRoutes({
        "GET /api/probe-settings": { payload: { enabled: true, interval_s: 300, timeout_ms: 5_000, gap_ms: 250 } },
        // Mocked so a build without the client check would let the request through and record it.
        "PATCH /api/probe-settings": { payload: { enabled: true, interval_s: 3_600, timeout_ms: 5_000, gap_ms: 250 } },
      }),
    );
    await openSection(wrapper, "Probing");

    const inputs = wrapper.element.querySelectorAll("input[type=number]");
    inputs[0].value = "99999"; // past the 3600-second bound the API enforces
    inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    // Refused locally with the API's wording; no request goes out and the typed value stays for correction.
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    expect(document.body.textContent).toContain("interval_s must be at most 3600");
    expect(Number(inputs[0].value)).toBe(99_999);

    // The bound itself is valid: it reaches the server untouched.
    inputs[0].value = "3600";
    inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    const patch = calls.find((call) => call.method === "PATCH" && call.path === "/api/probe-settings");
    expect(patch?.body.interval_s).toBe(3_600);
  });

  it("rejects a fractional or empty probe value instead of rounding or dropping it", async () => {
    const { wrapper, calls } = await mountPanel(
      panelRoutes({
        "GET /api/probe-settings": { payload: { enabled: true, interval_s: 300, timeout_ms: 5_000, gap_ms: 250 } },
        "PATCH /api/probe-settings": { payload: { enabled: true, interval_s: 300, timeout_ms: 5_000, gap_ms: 250 } },
      }),
    );
    await openSection(wrapper, "Probing");

    const inputs = wrapper.element.querySelectorAll("input[type=number]");
    inputs[0].value = "45.5"; // not an integer: must be refused, never rounded to 45 or 46
    inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
    inputs[1].value = ""; // blank carries no value; the API would reject it as non-positive
    inputs[1].dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    expect(document.body.textContent).toContain("interval_s must be a positive integer of seconds");
    expect(inputs[0].value).toBe("45.5");

    // With the interval fixed, the blank timeout is refused in its own words.
    inputs[0].value = "60";
    inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    expect(document.body.textContent).toContain("timeout_ms must be a positive integer of milliseconds");
  });

  it("states that saving re-arms the loop without waiting out the old delay", async () => {
    const { wrapper } = await mountPanel(
      panelRoutes({ "GET /api/probe-settings": { payload: { enabled: true, interval_s: 300, timeout_ms: 5_000, gap_ms: 250 } } }),
    );
    await openSection(wrapper, "Probing");

    expect(wrapper.text()).toContain("without waiting out the old delay");
  });

  it("clears the audit log only after confirmation", async () => {
    window.confirm = () => false;
    const auditEntries = [{ id: 1, action: "tile.delete", entity: "tile", entity_id: 5, detail: "removed" }];
    let auditCalls = 0;
    const { wrapper, calls } = await mountPanel(
      panelRoutes({
        "GET /api/audit": () => {
          auditCalls += 1;
          return { payload: { entries: auditEntries } };
        },
        "DELETE /api/audit": { payload: {} },
      }),
    );

    await buttonByText(wrapper.element, "Log").click();
    await flushPromises();
    expect(wrapper.text()).toContain("tile.delete");
    expect(auditCalls).toBe(1);

    // Declined: no DELETE reaches the API.
    await buttonByText(wrapper.element, "Clear log").click();
    await flushPromises();
    expect(calls.some((call) => call.method === "DELETE" && call.path === "/api/audit")).toBe(false);

    // Confirmed: DELETE runs and the log reloads.
    window.confirm = () => true;
    await buttonByText(wrapper.element, "Clear log").click();
    await flushPromises();
    expect(calls.some((call) => call.method === "DELETE" && call.path === "/api/audit")).toBe(true);
    expect(auditCalls).toBe(2);
  });
});
