// AdminPanel.vue: lists render from the state prop, server add/rename runs through the dialog
// (never window.prompt), and clearing the audit log asks for confirmation before calling the API.
// fetch is mocked with fixed payloads; no live server.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { h } from "vue";
import { QLayout, QPageContainer } from "quasar";
import AdminPanel from "../src/admin/AdminPanel.vue";
import { buttonByText, cleanupMounts, mockFetch, mountWithQuasar, resetEnvironment, STATE } from "./support.js";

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

  /** Mounts AdminPanel inside a real QLayout + QPageContainer — its root q-page renders nothing
   *  outside them (in the app it always sits under App.vue's layout) — with the session
   *  authenticated, and collects the panel's "changed" emissions. Returns { wrapper, events, calls }. */
  async function mountPanel(routes) {
    const { calls } = mockFetch(routes);
    const events = [];
    const Parent = {
      setup() {
        return () =>
          h(QLayout, { view: "hHh lpR fFf" }, () => [h(QPageContainer, () => [h(AdminPanel, { state: STATE, onChanged: () => events.push("changed") })])]);
      },
    };
    const wrapper = mountWithQuasar(Parent);
    await flushPromises(); // onMounted resolves the session
    return { wrapper, events, calls };
  }

  it("renders the tile list from state under the Tiles section", async () => {
    const { wrapper } = await mountPanel(panelRoutes());

    expect(wrapper.text()).toContain("Admin");
    expect(wrapper.text()).toContain("Infrastructure"); // tab heading above its tiles
    expect(wrapper.text()).toContain("Proxmox");
    expect(wrapper.text()).toContain("Router");
    expect(buttonByText(wrapper.element, "Add tile")).toBeDefined();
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