// TileCard.vue: what a tile renders on its own — glyph versus uploaded image, the server label, the
// probe badge per state (colour and text), the badge's absence while probing is paused, and the
// click that opens the target URL. Previously only reached through App's tile text; asserted here
// directly.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TileCard from "../src/components/TileCard.vue";
import { cleanupMounts, mountWithQuasar, resetEnvironment } from "./support.js";

/** A tile as GET /api/state answers it; only the fields a test varies are given here. */
function tile(overrides = {}) {
  return {
    id: 10, tab_id: 1, label: "Proxmox", url: "https://proxmox.local/", icon: "mdi-server",
    server_id: 1, server_name: "nas", degraded_ms: null, state: "up", status_code: 200,
    latency_ms: 12, icon_url: null, ...overrides,
  };
}

describe("TileCard", () => {
  beforeEach(() => resetEnvironment());
  afterEach(() => {
    cleanupMounts();
    vi.restoreAllMocks();
  });

  it("renders the label, the bundled glyph and the server it belongs to", () => {
    const wrapper = mountWithQuasar(TileCard, { props: { tile: tile() } });

    expect(wrapper.find(".tile-label").text()).toBe("Proxmox");
    expect(wrapper.find(".tile-icon").classes()).toContain("mdi-server");
    expect(wrapper.find("img.tile-icon").exists()).toBe(false); // no uploaded image on this tile
    expect(wrapper.find(".tile-server").text()).toBe("nas");
  });

  it("renders the uploaded image instead of a glyph when the tile has one", () => {
    const wrapper = mountWithQuasar(TileCard, { props: { tile: tile({ icon_url: "/icons/icon-a.png" }) } });

    const image = wrapper.find("img.tile-icon");
    expect(image.exists()).toBe(true);
    expect(image.attributes("src")).toBe("/icons/icon-a.png");
    expect(wrapper.find("i.tile-icon").exists()).toBe(false);
  });

  it("omits the server line for a tile that belongs to no machine", () => {
    const wrapper = mountWithQuasar(TileCard, { props: { tile: tile({ server_name: null }) } });

    expect(wrapper.find(".tile-server").exists()).toBe(false);
  });

  it("colours and labels the badge per probe state", () => {
    const cases = [
      [tile({ state: "up", status_code: 200, latency_ms: 12 }), "bg-positive", "text-black", "200 12ms"],
      // Answered, but slowly: its own colour so slowness never reads as healthy.
      [tile({ state: "degraded", status_code: 200, latency_ms: 900 }), "bg-warning", "text-black", "200 900ms"],
      [tile({ state: "down", status_code: null, latency_ms: null }), "bg-negative", "text-white", "down"],
      [tile({ state: null, status_code: null, latency_ms: null }), "bg-grey", "text-black", "unprobed"],
    ];

    for (const [probeTile, colourClass, textClass, label] of cases) {
      // probeEnabled: true, spelled out: these badges are exactly what a paused loop hides.
      const wrapper = mountWithQuasar(TileCard, { props: { tile: probeTile, probeEnabled: true } });
      const badge = wrapper.find(".q-badge");
      expect(badge.classes(), `badge for state ${String(probeTile.state)}`).toContain(colourClass);
      // WCAG AA on the 12px badge text: white fails on the light fills (2.57/1.70/2.68:1), so only
      // negative keeps white text; the others carry black (8.17/12.37/7.84:1).
      expect(badge.classes(), `badge text for state ${String(probeTile.state)}`).toContain(textClass);
      expect(badge.text(), `badge label for state ${String(probeTile.state)}`).toBe(label);
    }
  });

  it("renders no badge and no timing while probing is disabled", () => {
    // Paused probing leaves tile_status at its last pass: showing that row would present a stale
    // status code and latency as a current result, so the whole foot goes.
    const opened = vi.spyOn(window, "open").mockImplementation(() => null);
    const wrapper = mountWithQuasar(TileCard, { props: { tile: tile(), probeEnabled: false } });

    expect(wrapper.find(".q-badge").exists()).toBe(false);
    // Nothing else on the card carries timing either: no milliseconds, no status code.
    expect(wrapper.text()).not.toContain("ms");
    expect(wrapper.text()).not.toContain("200");
    // The tile keeps its label and icon, and still opens its target.
    expect(wrapper.find(".tile-label").text()).toBe("Proxmox");
    expect(wrapper.find(".tile-icon").classes()).toContain("mdi-server");
    wrapper.trigger("click");
    expect(opened).toHaveBeenCalledWith("https://proxmox.local/", "_blank", "noopener");
  });

  it("opens the target URL in a new tab with noopener", () => {
    const opened = vi.spyOn(window, "open").mockImplementation(() => null);
    const wrapper = mountWithQuasar(TileCard, { props: { tile: tile() } });

    wrapper.trigger("click");
    expect(opened).toHaveBeenCalledWith("https://proxmox.local/", "_blank", "noopener");
  });

  it("does nothing when the tile has no URL to open", () => {
    const opened = vi.spyOn(window, "open").mockImplementation(() => null);
    const wrapper = mountWithQuasar(TileCard, { props: { tile: tile({ url: "" }) } });

    wrapper.trigger("click");
    expect(opened).not.toHaveBeenCalled();
  });
});
