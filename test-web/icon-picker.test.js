// createIconPicker(): the contract its consumers destructure against. It returns exactly `options`
// (a ref of the names the q-select shows) and `filter` (the @filter callback), shows the curated
// shortlist while nothing is typed, and only ever offers a name server/api.js accepts as a tile
// icon. A module contract, so it needs no mount and no fetch: nothing from support.js is used here.

import { describe, expect, it } from "vitest";
import { createIconPicker } from "../src/admin/icon-picker.js";
import { ICON_NAMES } from "../src/icons.js";
import { ALL_ICON_NAMES } from "../icons.generated.js";

/** Runs the picker's filter through a stand-in for Quasar's `update`, which calls back into the
 *  closure the component passes — that call is what rewrites the option list. */
function applyFilter(picker, value) {
  picker.filter(value, (apply) => apply());
  return picker.options.value;
}

describe("createIconPicker", () => {
  it("returns exactly the two bindings its consumers bind: options and filter", () => {
    const picker = createIconPicker();

    // Binding any other name here yields undefined: the select renders no choices and typing does
    // nothing, which is why this key set is asserted rather than just the two values.
    expect(Object.keys(picker)).toEqual(["options", "filter"]);
  });

  it("opens with the curated shortlist, every name one the API accepts as a tile icon", () => {
    const picker = createIconPicker();

    expect(picker.options.value).toEqual(ICON_NAMES);

    // server/api.js validates a saved icon against the generated list, so offering any other name
    // would let the form submit something the server answers with 400.
    const generated = new Set(ALL_ICON_NAMES);
    expect(picker.options.value.filter((name) => !generated.has(name))).toEqual([]);
  });

  it("answers an empty search with the curated shortlist, not every generated glyph", () => {
    const picker = createIconPicker();

    // Quasar calls @filter with "" when the menu opens (showPopup filters the untouched input, and
    // the innerValue watcher does the same), so an empty needle must not widen the list to all of
    // the generated names — that is what made opening render every glyph before the fix.
    const shown = applyFilter(picker, "");
    expect(shown.length).toBe(ICON_NAMES.length);
    expect(shown).toEqual(ICON_NAMES);
  });

  it("narrows the generated list to what was typed, reaching glyphs the shortlist omits", () => {
    const picker = createIconPicker();

    // Trimmed and lower-cased before matching, so typing a glyph name in any case works.
    expect(applyFilter(picker, "  ROUTER ")).toEqual([
      "mdi-router",
      "mdi-router-network",
      "mdi-router-network-wireless",
      "mdi-router-wireless",
      "mdi-router-wireless-off",
      "mdi-router-wireless-settings",
    ]);

    // A glyph the shortlist omits: only typing reaches it, and the API accepts it.
    expect(ICON_NAMES).not.toContain("mdi-zigbee");
    expect(applyFilter(picker, "zigbee")).toEqual(["mdi-zigbee"]);
  });
});
