// TileForm.vue: what the save submits — the explicit "No server" option sends null, a blank
// threshold inherits the default (null), a numeric threshold sends its number — plus the success
// and API-error behaviour of the Save button, that the icon select gets the picker's options and
// its filter callback, and that a dashboard with zero tabs disables Save with a hint instead of
// letting the server's "tab_id must be a positive integer" become a dead end.
// fetch is mocked; no live server.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { QInput } from "quasar";
import TileForm from "../src/admin/TileForm.vue";
import { ICON_NAMES } from "../src/icons.js";
import { ALL_ICON_NAMES } from "../icons.generated.js";
import { buttonByText, cleanupMounts, mockFetch, mountWithQuasar, openSelect, resetEnvironment, STATE } from "./support.js";

const NEW_TILE_ROUTES = () => ({ "POST /api/tiles": { status: 201, payload: { id: 99 } } });

/** Picks `file` through the form's file input the way a browser does: the input's files change, then
 *  it fires the change event Quasar's q-file listens for. jsdom has no file picker, so the pick is
 *  staged on the element directly. */
async function pickFile(wrapper, file) {
  const input = wrapper.element.querySelector("input[type=file]");
  expect(input).not.toBeNull();
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flushPromises();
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

  it("refuses a non-numeric threshold instead of letting it serialize to a silent null", async () => {
    const { calls } = mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    // jsdom sanitizes input[type=number] the way browsers do, so "abc" cannot be typed through the
    // DOM; the junk reaches the form through the v-model event the input fires for any value.
    const threshold = wrapper.findAllComponents(QInput).find((input) => input.props("type") === "number");
    expect(threshold).toBeDefined();
    threshold.vm.$emit("update:modelValue", "abc");
    await flushPromises();

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    // Nothing is sent and nothing is saved: the junk must not travel as degraded_ms: null,
    // which reads as "inherit the default" though the owner typed a threshold.
    expect(calls).toHaveLength(0);
    expect(wrapper.emitted("saved")).toBeUndefined();
    expect(document.body.textContent).toContain("degraded_ms must be null, or a positive integer of milliseconds");
  });

  it("refuses a negative or fractional threshold with the API's message", async () => {
    for (const junk of ["-5", "1.5", "0"]) {
      const { calls } = mockFetch(NEW_TILE_ROUTES());
      const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

      // Same v-model seam as the non-numeric case: the value reaches the form as typed.
      const threshold = wrapper.findAllComponents(QInput).find((input) => input.props("type") === "number");
      expect(threshold).toBeDefined();
      threshold.vm.$emit("update:modelValue", junk);
      await flushPromises();

      await buttonByText(wrapper.element, "Save").click();
      await flushPromises();

      // The API rule is "null or a positive integer": anything else is refused client-side with
      // the same message, instead of traveling to the server for a round trip.
      expect(calls, `degraded_ms ${junk} was sent`).toHaveLength(0);
      expect(wrapper.emitted("saved")).toBeUndefined();
      expect(document.body.textContent).toContain("degraded_ms must be null, or a positive integer of milliseconds");
      cleanupMounts();
    }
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

  it("opens the icon select with the curated shortlist, not every generated glyph", async () => {
    mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    // Quasar filters with an empty input as the menu opens; the picker answers with the curated
    // shortlist. Quasar renders only a slice of the option list (aria-setsize carries its true
    // size), so the count is read from there and every rendered name checked against the
    // shortlist: before the fix the empty filter offered all generated names instead.
    const options = await openSelect(wrapper, "Icon");
    expect(options.length).toBeGreaterThan(0);
    expect(options[0].getAttribute("aria-setsize")).toBe(String(ICON_NAMES.length));
    expect(options.map((option) => option.textContent.trim()).every((name) => ICON_NAMES.includes(name))).toBe(true);
  });

  it("renders bundled icon choices in the icon select", async () => {
    mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    // The select binds the picker's option list; a binding that misses it leaves nothing to choose.
    const options = await openSelect(wrapper, "Icon");
    expect(options.length).toBeGreaterThan(0);

    // Every offered name is one server/api.js accepts as a tile icon, whether the menu opened with
    // the shortlist or was narrowed by typing.
    const bundled = new Set(ALL_ICON_NAMES);
    expect(options.map((option) => option.textContent.trim()).filter((name) => !bundled.has(name))).toEqual([]);
  });

  it("narrows the icon list as the owner types and submits the glyph picked", async () => {
    const { calls } = mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    // Typing is handed to the picker's filter callback; without that binding the search box does nothing.
    const iconField = wrapper.findAll(".q-field").find((field) => field.text().includes("Icon"));
    expect(iconField).toBeDefined();
    await iconField.find("input").setValue("zigbee");
    await flushPromises();

    // mdi-zigbee is not in the curated shortlist, so only the filter reaches it.
    const narrowed = await openSelect(wrapper, "Icon");
    expect(narrowed.map((option) => option.textContent.trim())).toEqual(["mdi-zigbee"]);

    narrowed[0].click(); // raw DOM element: dispatches the click Quasar's option listens for
    await flushPromises();

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls[0].body.icon).toBe("mdi-zigbee");
  });

  it("uploads a picked image and saves the tile against its id", async () => {
    const { calls } = mockFetch({
      "POST /api/icons": { status: 201, payload: { id: 42, filename: "icon-a.png" } },
      "POST /api/tiles": { status: 201, payload: { id: 99 } },
    });
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    await pickFile(wrapper, new File([new Uint8Array([1, 2, 3])], "icon.png", { type: "image/png" }));

    // The bytes go up as the request body — no JSON wrapping, no content-type rewrite.
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].path).toBe("/api/icons");
    expect(calls[0].body).toBeInstanceOf(File);
    expect(calls[0].body.name).toBe("icon.png");

    // The picked image now owns the icon: the name select is disabled and the form says so.
    expect(wrapper.text()).toContain("uploaded image in use");
    const iconField = wrapper.findAll(".q-field").find((field) => field.text().includes("Icon"));
    expect(iconField.classes()).toContain("q-field--disabled");

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls[1].path).toBe("/api/tiles");
    expect(calls[1].body.icon_asset_id).toBe(42);
    expect(calls[1].body.icon).toBeUndefined(); // the API replaces the name with the asset
  });

  it("reports a rejected upload and keeps the name icon selectable", async () => {
    const { calls } = mockFetch({
      "POST /api/icons": { status: 413, payload: { error: "image larger than 512 KiB" } },
      "POST /api/tiles": { status: 201, payload: { id: 99 } },
    });
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    // A png the server refuses on size: the accept attribute let it through, the API did not.
    await pickFile(wrapper, new File([new Uint8Array(2048)], "icon.png", { type: "image/png" }));

    expect(calls).toHaveLength(1);
    expect(document.body.textContent).toContain("image larger than 512 KiB");
    const iconField = wrapper.findAll(".q-field").find((field) => field.text().includes("Icon"));
    expect(iconField.classes()).not.toContain("q-field--disabled");

    // Saving still goes out with the bundled glyph name, not a missing asset.
    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();
    expect(calls.at(-1).path).toBe("/api/tiles");
    expect(calls.at(-1).body.icon).toBe("mdi-server");
    expect(calls.at(-1).body.icon_asset_id).toBeUndefined();
  });

  it("switches back to a bundled icon through an explicit control without deleting the upload", async () => {
    const { calls } = mockFetch({
      "POST /api/icons": { status: 201, payload: { id: 42, filename: "icon-a.png" } },
      "POST /api/tiles": { status: 201, payload: { id: 99 } },
      // Mocked so the test can prove the toggle never calls it; an unmocked route would throw.
      "DELETE /api/icons/42": { status: 200, payload: {} },
    });
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: STATE.tabs, servers: STATE.servers } });

    // No upload in use yet: the switch-back control is not shown.
    expect(buttonByText(wrapper.element, "Use a bundled icon instead")).toBeUndefined();

    await pickFile(wrapper, new File([new Uint8Array([1, 2, 3])], "icon.png", { type: "image/png" }));

    const switchBack = buttonByText(wrapper.element, "Use a bundled icon instead");
    expect(switchBack).toBeDefined();
    await switchBack.click();
    await flushPromises();

    // The name select is live again and its pick is what saves; no asset id travels with it.
    const iconField = wrapper.findAll(".q-field").find((field) => field.text().includes("Icon"));
    expect(iconField.classes()).not.toContain("q-field--disabled");

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/api/tiles" });
    expect(calls.at(-1).body.icon).toBe("mdi-server");
    expect(calls.at(-1).body.icon_asset_id).toBeUndefined();
    // The toggle only re-points the form: the uploaded image stays on the server for the icon
    // list to delete explicitly, so no DELETE reaches the API from the form.
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("disables Save with a hint when there are no tabs, and a click sends nothing", async () => {
    const { calls } = mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: [], servers: STATE.servers } });

    // The dead end is gone before the server can answer it: Save is disabled and the form says
    // what unblocks it, pointing at the section that creates tabs.
    expect(buttonByText(wrapper.element, "Save").disabled).toBe(true);
    expect(wrapper.text()).toContain("Add a tab first");

    // A disabled button does not dispatch its click, so no request can go out.
    buttonByText(wrapper.element, "Save").click();
    await flushPromises();
    expect(calls).toHaveLength(0);
    expect(wrapper.emitted("saved")).toBeUndefined();
  });

  it("saves as before once a tab exists", async () => {
    const { calls } = mockFetch(NEW_TILE_ROUTES());
    const wrapper = mountWithQuasar(TileForm, { props: { tabs: [STATE.tabs[0]], servers: STATE.servers } });

    expect(buttonByText(wrapper.element, "Save").disabled).toBe(false);
    expect(wrapper.text()).not.toContain("Add a tab first");

    await buttonByText(wrapper.element, "Save").click();
    await flushPromises();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/tiles", body: { tab_id: 1 } });
    expect(wrapper.emitted("saved")).toHaveLength(1);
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
