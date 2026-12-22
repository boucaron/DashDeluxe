// Icon-picker behaviour shared by the tile form and the icon-delete fallback picker: the
// dropdown opens with the curated shortlist from icons.js, and typing narrows the full
// generated list instead, so every bundled glyph stays reachable.

import { ref } from "vue";
import { ICON_NAMES } from "../icons.js";
import { ALL_ICON_NAMES } from "../../icons.generated.js";

/** Returns exactly two bindings, named `options` and `filter`: a ref holding the names the select
 *  shows, and the q-select `@filter` callback that narrows it. Consumers alias them to their own
 *  names; nothing else is returned, so a consumer binding any other name gets undefined. */
export function createIconPicker() {
  const options = ref([...ICON_NAMES]);

  /** Narrows the generated list to names containing what was typed, so the full bundled set stays reachable. */
  function filter(value, update) {
    const needle = value.trim().toLowerCase();
    update(() => {
      options.value = ALL_ICON_NAMES.filter((name) => name.includes(needle));
    });
  }

  return { options, filter };
}
