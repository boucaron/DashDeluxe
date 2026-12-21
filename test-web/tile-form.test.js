// TileForm.vue: what the save submits — the explicit "No server" option sends null, a blank
// threshold inherits the default (null), a numeric threshold sends its number — plus the success
// and API-error behaviour of the Save button. fetch is mocked; no live server.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises } from "@vue/test-utils";
import TileForm from "../src/admin/TileForm.vue";
import { buttonByText, cleanupMounts, mockFetch, mountWithQuasar, resetEnvironment, STATE } from "./support.js";

const NEW_TILE_ROUTES = () => ({ "POST /api/tiles": { status: 201, payload: { id: 99 } } });

/** Opens the q-select whose field carries the given label text and returns its popup option
 *  elements (raw DOM: popups teleport to body while the component is attached to a real node). */
async function openSelect(wrapper, labelText) {
  const field = wrapper.findAll(".q-field").find((entry) => entry.text().includes(labelText));
  expect(field).toBeDefined();
  await field.find(".q-field__control").trigger("click");
  await flushPromises();
  return Array.from(document.querySelectorAll(".q-menu .q-item")).filter((item) => item.textContent.trim() !== "");
}

describe("TileForm", () => {
  beforeEach(() => resetEnvironment());
  afterEach(() => cleanupMounts());

  it("submits nulls for an untyped new tile: no server, blank threshold inherits the default", async () => {
    const { calls } = mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/tiles",
      body: { label: "", url: "", tab_id: 1, server_id: null, degraded_ms: null, icon: "mdi-server" },
    });
    expect(wrapper.emitted("saved")).toHaveLength(1);
  });

  it("submits the number typed into the threshold field", async () => {
    const { calls } = mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    const threshold = wrapper.find('input[type="number"]');
    expect(threshold.exists()).toBe(true);
    await threshold.setValue("250");
    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls[0].body.degraded_ms).toBe(250);
  });

  it("submits null for a whitespace-only threshold", async () => {
    const { calls } = mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    await wrapper.find('input[type="number"]').setValue("   ");
    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls[0].body.degraded_ms).toBe(null);
  });

  it("offers an explicit 'No server' option that submits null", async () => {
    const { calls } = mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    const options = await openSelect(wrapper, "Server (optional)");
    const none = options.find((option) => option.textContent.includes("No server"));
    expect(none).toBeDefined();
    none.click(); // raw DOM element: dispatches the click Quasar's option listens for
    await flushPromises();

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();
    expect(calls[0].body.server_id).toBe(null);
  });

  it("submits the picked server's id when a server option is chosen", async () => {
    const { calls } = mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    const options = await openSelect(wrapper, "Server (optional)");
    const nas = options.find((option) => option.textContent.trim() === "nas");
    expect(nas).toBeDefined();
    nas.click();
    await flushPromises();

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();
    expect(calls[0].body.server_id).toBe(1);
  });

  it("surfaces an API rejection as a notification and does not emit saved", async () => {
    mockFetch({ "POST /api/tiles": { status: 422, payload: { error: "icon outside the bundled set" } } });
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(document.body.textContent).toContain("icon outside the bundled set");
    expect(wrapper.emitted("saved")).toBeUndefined();
  });

  it("updates the existing tile through PATCH when editing", async () => {
    const { calls } = mockFetch({ "PATCH /api/tiles/10": { status: 200, payload: {} } });
    const wrapper = mountWithQuasar(TileForm, { props: { tile: STATE.tiles[0], tabs: STATE.tabs, servers: STATE.servers } });

    expect(wrapper.text()).toContain("Edit tile");
    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls[0]).toMatchObject({ method: "PATCH", path: "/api/tiles/10" });
    expect(calls[0].body).toMatchObject({ label: "Proxmox", url: "https://proxmox.local/", tab_id: 1, server_id: 1 });
  });
});