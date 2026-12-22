<script setup>
// Form for one tile: label, URL, which tab and server it belongs to, and its icon (name or upload).

import { computed, ref, watch } from "vue";
import { useQuasar } from "quasar";
import { createIconPicker } from "./icon-picker.js";
import * as api from "../api.js";

const props = defineProps({
  tile: { type: Object, default: null },
  tabs: { type: Array, required: true },
  servers: { type: Array, required: true },
});
const emit = defineEmits(["saved", "cancelled"]);

const notify = useQuasar();

const label = ref(props.tile?.label ?? "");
const url = ref(props.tile?.url ?? "");
const tabId = ref(props.tile?.tab_id ?? props.tabs[0]?.id ?? null);
const serverId = ref(props.tile?.server_id ?? null);
const degradedMs = ref(props.tile?.degraded_ms ?? null);
const icon = ref(props.tile?.icon ?? "mdi-server");
const assetId = ref(props.tile?.icon_asset_id ?? null);
const uploadFile = ref(null); // bound to the file input; cleared after every pick
const busy = ref(false);

// The picker the admin panel also uses for its icon-delete fallback. It hands back `options` and
// `filter`; aliased here so the template keeps the names it reads.
const { options: iconOptions, filter: filterIcons } = createIconPicker();

const tabOptions = computed(() => props.tabs.map((tab) => ({ label: tab.label, value: tab.id })));
// Zero tabs is a dead end the server only answers with "tab_id must be a positive integer", so the
// form disables Save and says what unblocks it instead. Edit mode never reaches this: a tile lives
// in a tab (tiles cascade-delete with their tab), so editing always has at least one tab.
const noTabs = computed(() => props.tabs.length === 0);

// The explicit none option submits null like the clear button did before, but states the choice.
const serverOptions = computed(() => [
  ...props.servers.map((server) => ({ label: server.name, value: server.id })),
  { label: "No server", value: null },
]);

// A server deleted while this form is open would leave a selection its options no longer hold;
// the tile itself has already lost it (deleting a server nulls tiles.server_id), so fall back to
// the explicit none option instead of showing a stale pick.
watch(() => props.servers, (servers) => {
  if (serverId.value !== null && !servers.some((server) => server.id === serverId.value)) {
    serverId.value = null;
  }
});

/** Sends either an icon name or an uploaded image id; the API replaces the other one. */
async function save() {
  // Blank means inherit the default; the API rejects anything else it cannot use. Non-numeric junk
  // parses to NaN, which JSON.stringify sends as null — a silent "inherit the default" the owner did
  // not choose — so the API's "null or positive integer" rule is enforced here before the payload
  // exists. The API's upper bound stays server-side: its message names the limit, which the client
  // deliberately does not hardcode.
  const typed = String(degradedMs.value ?? "").trim();
  const threshold = typed === "" ? null : Number(typed);
  if (threshold !== null && (!Number.isInteger(threshold) || threshold < 1)) {
    notify.notify({ type: "negative", message: "degraded_ms must be null, or a positive integer of milliseconds" });
    return;
  }

  busy.value = true;
  const payload = {
    label: label.value.trim(),
    url: url.value.trim(),
    tab_id: tabId.value,
    server_id: serverId.value,
    degraded_ms: threshold,
  };
  if (assetId.value !== null) {
    payload.icon_asset_id = assetId.value;
  } else {
    payload.icon = icon.value.trim();
  }

  try {
    if (props.tile) await api.updateTile(props.tile.id, payload);
    else await api.createTile(payload);
    emit("saved");
  } catch (error) {
    // The API rejects unknown icon names and invalid fields; show its message instead of
    // letting the rejection go unhandled.
    notify.notify({ type: "negative", message: error.message });
  } finally {
    busy.value = false;
  }
}

/** Uploads the picked file and points the tile at it. */
async function upload(file) {
  if (!file) return;
  busy.value = true;
  try {
    assetId.value = (await api.uploadIcon(file)).id;
  } catch (error) {
    // The server refuses unsupported types and oversize images; show its message instead of
    // letting the rejection go unhandled.
    notify.notify({ type: "negative", message: error.message });
  } finally {
    uploadFile.value = null; // clear the pick so a rejected file does not linger in the input
    busy.value = false;
  }
}
</script>

<template>
  <q-card flat bordered>
    <q-card-section>
      <div class="text-h6">{{ tile ? "Edit tile" : "New tile" }}</div>
    </q-card-section>
    <q-separator />
    <q-card-section class="row q-col-gutter-md">
      <div class="col-12 col-md-6">
        <q-input v-model="label" label="Label" dense filled />
      </div>
      <div class="col-12 col-md-6">
        <q-input v-model="url" label="URL opened on click" dense filled type="url" />
      </div>
      <div class="col-12 col-md-4">
        <q-select v-model="tabId" :options="tabOptions" emit-value map-options label="Tab" dense filled
          :disable="noTabs" :hint="noTabs ? 'Add a tab first; tabs are created in the Tabs and servers section' : undefined" />
      </div>
      <div class="col-12 col-md-4">
        <q-select v-model="serverId" :options="serverOptions" emit-value map-options dense filled
          label="Server (optional)" hint="No server means the tile is not tied to any machine" />
      </div>
      <div class="col-12 col-md-4">
        <q-input v-model="degradedMs" type="number" dense filled min="1" placeholder="default (400 ms)"
          label="Slow threshold for this tile (ms)" hint="Only this entry turns amber above it; blank uses the default (400 ms)" />
      </div>
      <div class="col-12 col-md-4">
        <!-- use-input narrows the full generated list as the owner types; the value must be picked
             from it, so an unknown name never reaches the save. The API checks the same list. -->
        <q-select v-model="icon" :options="iconOptions" use-input dense filled
          label="Icon" hint="Search the bundled font; unknown names are rejected on save"
          :disable="assetId !== null" @filter="filterIcons">
          <template #option="{ opt, itemProps }">
            <q-item v-bind="itemProps">
              <q-item-section avatar class="col-auto"><i class="mdi" :class="opt"></i></q-item-section>
              <q-item-section>{{ opt }}</q-item-section>
            </q-item>
          </template>
        </q-select>
      </div>
      <div class="col-12">
        <q-file v-model="uploadFile" label="Or upload an image (png, jpeg, webp)" dense filled clearable
          accept="image/png,image/jpeg,image/webp" @update:model-value="upload">
          <template #prepend>{{ assetId !== null ? "uploaded image in use" : "" }}</template>
        </q-file>
        <!-- Switching back is a stated choice, like the explicit "No server" option: it only
             re-points the form at the bundled name. The uploaded file stays on the server for the
             icon list to delete explicitly; a toggle must not remove server-side data silently. -->
        <div v-if="assetId !== null" class="row items-center q-gutter-sm q-mt-xs">
          <q-btn flat dense label="Use a bundled icon instead" @click="assetId = null" />
          <span class="text-caption text-grey">The uploaded image stays on the server; delete it from the admin panel's Uploaded icons list.</span>
        </div>
      </div>
    </q-card-section>
    <q-separator />
    <q-card-actions align="right">
      <q-btn flat label="Cancel" @click="emit('cancelled')" />
      <q-btn color="primary" label="Save" :loading="busy" :disable="noTabs" @click="save" />
    </q-card-actions>
  </q-card>
</template>
