// Icon-picker behaviour shared by the tile form and the icon-delete fallback picker: the
// dropdown shows the curated shortlist from icons.js while nothing is typed, and typing narrows
// the full generated list instead, so every bundled glyph stays reachable. Quasar calls @filter
// with an empty value when the popup opens, so "nothing typed" must mean the shortlist —
// filtering the generated list by an empty needle would render all of its names.

import { ref } from "vue";
import { ICON_NAMES } from "../icons.js";
import { ALL_ICON_NAMES } from "../../icons.generated.js";

/** Returns exactly two bindings, named `options` and `filter`: a ref holding the names the select
 *  shows, and the q-select `@filter` callback that narrows it. Consumers alias them to their own
 *  names; nothing else is returned, so a consumer binding any other name gets undefined. */
export function createIconPicker() {
  const options = ref([...ICON_NAMES]);

  /** Shows the curated shortlist for an empty search and narrows the generated list to names
   *  containing what was typed, so the full bundled set stays reachable by typing. */
  function filter(value, update) {
    const needle = value.trim().toLowerCase();
    update(() => {
      options.value = needle === "" ? [...ICON_NAMES] : ALL_ICON_NAMES.filter((name) => name.includes(needle));
    });
  }

  return { options, filter };
}
