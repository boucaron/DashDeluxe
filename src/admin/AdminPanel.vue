<script setup>
// Admin panel: owner login or first-run setup, then tabs, tiles, servers, uploaded icons,
// probe settings, app settings and the log.

import { computed, onMounted, ref, watch } from "vue";
import { useQuasar } from "quasar";
import TileForm from "./TileForm.vue";
import { createIconPicker } from "./icon-picker.js";
import { toggleTheme } from "../theme.js";
import * as api from "../api.js";
import { PROBE_DEFAULTS, PROBE_SETTING_FIELDS } from "../../shared/probe-limits.js";

const props = defineProps({ state: { type: Object, default: null } });
const emit = defineEmits(["changed"]);

const notify = useQuasar();
// Reactive dark state, so the toggle icon follows $q.dark without extra wiring.
const darkMode = computed(() => notify.dark.isActive);
const authenticated = ref(false);
const password = ref("");
const busy = ref(false);
const section = ref("tiles");
// Tile form state: "closed" hides it; otherwise it carries the tile being edited (null for a
// new one) plus a sequence number. TileForm is keyed by that number, so every open mounts a
// fresh copy whose fields initialise from the tile being edited.
const form = ref({ kind: "closed", seq: 0 });
let openSeq = 0; // bumped per open; only a key change can remount the form between opens
const audit = ref([]);
const icons = ref([]);
// One pending icon delete at a time: the image awaiting its replacement, and the pick itself.
const pendingIcon = ref(null);
const fallbackIcon = ref("");
const { options: fallbackOptions, filter: filterFallback } = createIconPicker();

onMounted(async () => {
  // Same handling as App.vue's load(): a failed first fetch reports through a notification instead
  // of becoming an unhandled rejection, leaving the owner on the sign-in form either way.
  try {
    authenticated.value = (await api.getSession()).authenticated;
  } catch (error) {
    notify.notify({ type: "negative", message: error.message });
  }
});

/** Runs an admin action and reports the outcome through a notification. */
async function run(action) {
  busy.value = true;
  try {
    await action();
    emit("changed");
  } catch (error) {
    notify.notify({ type: "negative", message: error.message });
  } finally {
    busy.value = false;
  }
}

async function signIn() {
  await run(async () => {
    await (props.state?.needs_setup ? api.setup(password.value) : api.login(password.value));
    // The session cookie is only set once the call resolves, so this is the sole point the
    // panel may show as authenticated.
    authenticated.value = true;
    // Cleared only on success: a failed sign-in must keep the typed password so the owner
    // can correct it without retyping.
    password.value = "";
  });
}

async function signOut() {
  await run(async () => {
    await api.logout();
    authenticated.value = false;
  });
}

function removeTab(tab) {
  if (window.confirm(`Delete "${tab.label}" and its tiles?`)) run(() => api.deleteTab(tab.id));
}

// Tab add/rename runs through one dialog instead of window.prompt, like the server dialog below:
// it carries which tab is being renamed (null when adding) and the name being typed.
const tabDialog = ref({ open: false, mode: "add", tab: null });
const tabName = ref("");

/** Opens the tab dialog to add a new tab, or to rename `tab` in rename mode. */
function openTabDialog(mode, tab = null) {
  tabDialog.value = { open: true, mode, tab };
  tabName.value = mode === "rename" ? tab.label : "";
}

/** Saves the dialog through the same endpoints and trim rules the prompt flow used; a blank
 *  name does nothing, like cancelling the prompt. */
function saveTabDialog() {
  const label = tabName.value.trim();
  if (label === "") return;
  const { mode, tab } = tabDialog.value;
  tabDialog.value.open = false;
  run(() => (mode === "add" ? api.createTab(label) : api.renameTab(tab.id, label)));
}

// Server add/rename runs through one dialog instead of window.prompt: it carries which server is
// being renamed (null when adding) and the name being typed.
const serverDialog = ref({ open: false, mode: "add", server: null });
const serverName = ref("");

/** Opens the server dialog to add a new server, or to rename `server` in rename mode. */
function openServerDialog(mode, server = null) {
  serverDialog.value = { open: true, mode, server };
  serverName.value = mode === "rename" ? server.name : "";
}

/** Saves the dialog through the same endpoints and trim rules the prompt flow used; a blank
 *  name does nothing, like cancelling the prompt. */
function saveServerDialog() {
  const name = serverName.value.trim();
  if (name === "") return;
  const { mode, server } = serverDialog.value;
  serverDialog.value.open = false;
  run(() => (mode === "add" ? api.createServer(name) : api.renameServer(server.id, name)));
}

function removeServer(server) {
  if (window.confirm(`Delete "${server.name}"? Its tiles keep working and lose the label.`)) {
    run(() => api.deleteServer(server.id));
  }
}

function removeTile(tile) {
  if (window.confirm(`Delete "${tile.label}"?`)) run(() => api.deleteTile(tile.id));
}

/** Wipes the audit log after an explicit confirmation; the server logs the wipe itself. */
function clearLog() {
  if (!window.confirm("Delete every audit entry? This cannot be undone.")) return;
  run(async () => {
    await api.clearAudit();
    await loadAudit();
  });
}

/** Opens the tile form for editing `tile`, or empty when null (adding a new one). */
function openTileForm(tile) {
  form.value = { kind: tile === null ? "new" : "edit", tile, seq: ++openSeq };
}

/** Hides the tile form; saving and cancelling both go through it. */
function closeTileForm() {
  form.value = { kind: "closed", seq: form.value.seq };
}

/** Closes the form and reloads state so the saved tile shows up. */
function tileSaved() {
  closeTileForm();
  emit("changed");
}

/** Deletes an image no tile uses straight away; one tiles still use needs a replacement icon first. */
function askDropIcon(icon) {
  if (icon.in_use_by === 0) {
    if (!window.confirm(`Delete "${icon.filename}"?`)) return;
    run(async () => {
      await api.deleteIcon(icon.id);
      await loadIcons();
    });
    return;
  }
  pendingIcon.value = icon;
  fallbackIcon.value = "";
}

/** Deletes the pending image and reassigns its tiles to the picked fallback icon. */
function confirmDropIcon() {
  const icon = pendingIcon.value;
  run(async () => {
    await api.deleteIcon(icon.id, fallbackIcon.value);
    pendingIcon.value = null;
    await loadIcons();
  });
}

/** Loads the uploaded-icon list; opening the section and every delete go through it. */
async function loadIcons() {
  icons.value = (await api.listIcons()).entries;
}

/** Loads the audit list; opening the Log section and clearing the log go through it. */
async function loadAudit() {
  audit.value = (await api.listAudit()).entries;
}

/** Renders a byte count for the icon list; uploads cap at 512 KiB, so KiB stays exact enough. */
function formatBytes(bytes) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

function tilesIn(tabId) {
  return (props.state?.tiles ?? []).filter((tile) => tile.tab_id === tabId);
}

// Pre-grouped so each reorder button knows a tile's position and its tab's size without refiltering.
const tabRows = computed(() => (props.state?.tabs ?? []).map((tab) => ({ tab, tiles: tilesIn(tab.id) })));

/** Moves a tile one place inside its tab; the server renumbers ranks so they stay dense. */
function moveTile(tile, delta) {
  const index = tilesIn(tile.tab_id).findIndex((entry) => entry.id === tile.id);
  run(() => api.setTileRank(tile.id, index + delta));
}

/** Moves a tab one place in the list; the server renumbers ranks so they stay dense. */
function moveTab(tab, delta) {
  const index = (props.state?.tabs ?? []).findIndex((entry) => entry.id === tab.id);
  run(() => api.setTabRank(tab.id, index + delta));
}

// Initial form values; the server's effective settings replace them the moment the section loads.
const probe = ref({ enabled: PROBE_DEFAULTS.enabled, interval_s: PROBE_DEFAULTS.interval_s, timeout_ms: PROBE_DEFAULTS.timeout_ms, gap_ms: PROBE_DEFAULTS.gap_ms });
// App name and admin panel path, filled from state when the Settings tab opens.
const settings = ref({ app_name: "", admin_path: "" });

// One fetch path for every section entry: a tab click or header button only sets `section`,
// and this loads whatever the newly-shown section needs, so fields always show current values.
watch(section, async (name) => {
  try {
    if (name === "probe") probe.value = await api.getProbeSettings();
    else if (name === "log") await loadAudit();
    else if (name === "icons") await loadIcons();
    else if (name === "settings") settings.value = { app_name: props.state?.app_name ?? "", admin_path: props.state?.admin_path ?? "" };
  } catch (error) {
    notify.notify({ type: "negative", message: error.message });
  }
});

// The field bounds and units come from shared/probe-limits.js, the same table the API validates
// against, so a bad value is refused here with the wording the API would answer.
// Nothing is clamped or rounded on the way to the request: a value is either valid or refused.

/** The form's fields as the values to save; throws with the API's wording for any integer field
 *  that is not a positive integer within its bound, so an invalid save never reaches the server.
 *  The enabled switch travels as the boolean the toggle holds. */
function probeValues() {
  const values = {};
  for (const field of PROBE_SETTING_FIELDS) {
    const value = Number(probe.value[field.name]);
    if (!Number.isInteger(value) || value < 1) throw new Error(`${field.name} must be a positive integer of ${field.unit}`);
    if (value > field.max) throw new Error(`${field.name} must be at most ${field.max}`);
    values[field.name] = value;
  }
  values.enabled = probe.value.enabled;
  return values;
}

/** Saves the probe settings after the same checks the API applies; the server validates and
 *  answers with the effective values, which replace the form's. */
function saveProbeSettings() {
  run(async () => {
    const values = probeValues();
    probe.value = await api.updateProbeSettings(values);
  });
}

/** Saves the app settings; the server validates and answers with the effective values. */
function saveSettings() {
  run(async () => {
    settings.value = await api.updateSettings({ app_name: settings.value.app_name, admin_path: settings.value.admin_path });
  });
}
</script>

<template>
  <q-page padding>
    <div v-if="!authenticated" class="login">
      <q-card flat bordered class="login-card">
        <q-card-section>
          <div class="text-h6">{{ state?.needs_setup ? "Create the owner password" : "Owner sign-in" }}</div>
        </q-card-section>
        <q-separator />
        <q-card-section>
          <q-input v-model="password" type="password" label="Password" dense filled autofocus
            hint="At least 10 characters" @keyup.enter="signIn" />
        </q-card-section>
        <q-card-actions align="right">
          <q-btn color="primary" label="Continue" :loading="busy" @click="signIn" />
        </q-card-actions>
      </q-card>
    </div>

    <div v-else>
      <div class="row items-center q-mb-md">
        <div class="text-h6">Admin</div>
        <q-space />
        <q-btn flat label="Dashboard" :href="'/'" />
        <q-btn flat :icon="darkMode ? 'mdi-weather-sunny' : 'mdi-weather-night'"
          :aria-label="darkMode ? 'Switch to day mode' : 'Switch to night mode'"
          :title="darkMode ? 'Switch to day mode' : 'Switch to night mode'"
          @click="toggleTheme" />
        <q-btn flat label="Log" @click="section = 'log'" />
        <q-btn flat label="Sign out" @click="signOut" />
      </div>

      <q-tabs v-model="section" dense class="q-mb-md bg-grey-2">
        <q-tab name="tiles" label="Tiles" />
        <q-tab name="tabs" label="Tabs and servers" />
        <q-tab name="icons" label="Uploaded icons" />
        <q-tab name="probe" label="Probing" />
        <q-tab name="settings" label="Settings" />
        <q-tab name="log" label="Log" />
      </q-tabs>

      <template v-if="section === 'tiles'">
        <div v-for="row in tabRows" :key="row.tab.id" class="q-mb-lg">
          <div class="text-subtitle1 q-mb-sm">{{ row.tab.label }}</div>
          <div class="tile-row">
            <q-card v-for="(tile, index) in row.tiles" :key="tile.id" flat bordered class="mini">
              <q-card-section class="row items-center q-gutter-sm">
                <img v-if="tile.icon_url" :src="tile.icon_url" class="mini-icon" alt="" />
                <i v-else class="mdi mini-icon" :class="tile.icon"></i>
                <div class="grow">
                  <div>{{ tile.label }}</div>
                  <div class="text-caption text-grey">{{ tile.url }}</div>
                </div>
                <q-btn flat dense icon="mdi-arrow-up" :disable="index === 0"
                  @click="moveTile(tile, -1)" />
                <q-btn flat dense icon="mdi-arrow-down" :disable="index === row.tiles.length - 1"
                  @click="moveTile(tile, 1)" />
                <q-btn flat dense icon="mdi-pencil" @click="openTileForm(tile)" />
                <q-btn flat dense icon="mdi-trash-can" @click="removeTile(tile)" />
              </q-card-section>
            </q-card>
          </div>
        </div>
        <q-btn color="primary" icon="mdi-plus" label="Add tile" @click="openTileForm(null)" />

        <!-- Keyed by the open sequence so every add or edit mounts a fresh TileForm. -->
        <TileForm v-if="form.kind !== 'closed'" :key="form.seq" :tile="form.tile"
          :tabs="state?.tabs ?? []" :servers="state?.servers ?? []"
          @saved="tileSaved" @cancelled="closeTileForm" />
      </template>

      <template v-if="section === 'tabs'">
        <q-list bordered separator class="q-mb-md">
          <q-item v-for="(tab, index) in state?.tabs ?? []" :key="tab.id">
            <q-item-section>{{ tab.label }}</q-item-section>
            <q-item-section side>
              <q-btn flat dense icon="mdi-arrow-up" :disable="index === 0"
                @click="moveTab(tab, -1)" />
              <q-btn flat dense icon="mdi-arrow-down" :disable="index === (state?.tabs ?? []).length - 1"
                @click="moveTab(tab, 1)" />
              <q-btn flat dense icon="mdi-pencil" @click="openTabDialog('rename', tab)" />
              <q-btn flat dense icon="mdi-trash-can" @click="removeTab(tab)" />
            </q-item-section>
          </q-item>
        </q-list>
        <q-btn flat icon="mdi-plus" label="Add tab" class="q-mb-lg" @click="openTabDialog('add')" />

        <div class="text-subtitle1 q-mb-sm">Servers</div>
        <q-list bordered separator class="q-mb-md">
          <q-item v-for="server in state?.servers ?? []" :key="server.id">
            <q-item-section>{{ server.name }}</q-item-section>
            <q-item-section side>
              <q-btn flat dense icon="mdi-pencil" @click="openServerDialog('rename', server)" />
              <q-btn flat dense icon="mdi-trash-can" @click="removeServer(server)" />
            </q-item-section>
          </q-item>
        </q-list>
        <q-btn flat icon="mdi-plus" label="Add server" @click="openServerDialog('add')" />
      </template>

      <!-- Tab add/rename: one dialog for both modes, replacing the window.prompt flow. -->
      <q-dialog v-model="tabDialog.open">
        <q-card flat bordered class="tab-dialog">
          <q-card-section>
            <div class="text-h6">{{ tabDialog.mode === "add" ? "Add tab" : "Rename tab" }}</div>
          </q-card-section>
          <q-separator />
          <q-card-section>
            <q-input v-model="tabName" label="Tab name" dense filled autofocus
              @keyup.enter="saveTabDialog" />
          </q-card-section>
          <q-card-actions align="right">
            <q-btn flat label="Cancel" v-close-popup />
            <q-btn color="primary" label="Save" :disable="tabName.trim() === ''" @click="saveTabDialog" />
          </q-card-actions>
        </q-card>
      </q-dialog>

      <!-- Server add/rename: one dialog for both modes, replacing the window.prompt flow. -->
      <q-dialog v-model="serverDialog.open">
        <q-card flat bordered class="server-dialog">
          <q-card-section>
            <div class="text-h6">{{ serverDialog.mode === "add" ? "Add server" : "Rename server" }}</div>
          </q-card-section>
          <q-separator />
          <q-card-section>
            <q-input v-model="serverName" label="Server name" dense filled autofocus
              @keyup.enter="saveServerDialog" />
          </q-card-section>
          <q-card-actions align="right">
            <q-btn flat label="Cancel" v-close-popup />
            <q-btn color="primary" label="Save" :disable="serverName.trim() === ''" @click="saveServerDialog" />
          </q-card-actions>
        </q-card>
      </q-dialog>

      <template v-if="section === 'icons'">
        <div class="text-grey q-mb-sm">Uploads come from a tile form; images are stored under data/uploads. An image a tile still uses needs a replacement icon before it can be deleted.</div>
        <q-list bordered separator>
          <q-item v-for="icon in icons" :key="icon.id">
            <q-item-section avatar>
              <img :src="icon.url" class="icon-thumb" alt="" />
            </q-item-section>
            <q-item-section>
              <div>{{ icon.filename }}</div>
              <div class="text-caption text-grey">{{ icon.mime_type }} — {{ formatBytes(icon.byte_size) }} — used by {{ icon.in_use_by }} tile(s)</div>
            </q-item-section>
            <q-item-section side>
              <q-btn flat dense icon="mdi-trash-can" @click="askDropIcon(icon)" />
            </q-item-section>
          </q-item>
        </q-list>

        <!-- One pending delete at a time: the fallback picker replaces the image on its tiles. -->
        <q-card v-if="pendingIcon" flat bordered class="q-mt-md">
          <q-card-section>
            <div class="text-subtitle2 q-mb-sm">Replace the icon of the {{ pendingIcon.in_use_by }} tile(s) using "{{ pendingIcon.filename }}"</div>
            <q-select v-model="fallbackIcon" :options="fallbackOptions" use-input dense filled
              label="Replacement icon" hint="Pick from the bundled font; unknown names are rejected on delete"
              @filter="filterFallback">
              <template #option="{ opt, itemProps }">
                <q-item v-bind="itemProps">
                  <q-item-section avatar class="col-auto"><i class="mdi" :class="opt"></i></q-item-section>
                  <q-item-section>{{ opt }}</q-item-section>
                </q-item>
              </template>
            </q-select>
            <div class="q-gutter-sm q-mt-sm">
              <q-btn color="negative" label="Delete image" :disable="!fallbackIcon" @click="confirmDropIcon" />
              <q-btn flat label="Cancel" @click="pendingIcon = null" />
            </div>
          </q-card-section>
        </q-card>
      </template>

      <template v-if="section === 'probe'">
        <div class="text-subtitle1 q-mb-sm">Probe loop</div>
        <q-card flat bordered class="q-mb-md">
          <q-card-section class="row q-col-gutter-md">
            <div class="col-12">
              <q-toggle v-model="probe.enabled" label="Probing enabled" />
              <div class="text-caption text-grey">Disabling pauses all tile checks; dashboard tiles show no status at all until probing runs again.</div>
            </div>
            <div class="col-12 col-md-4">
              <q-input v-model="probe.interval_s" label="Interval between passes (seconds)" type="number" dense filled min="1" :hint="`Default ${PROBE_DEFAULTS.interval_s} (about 5 minutes)`" />
            </div>
            <div class="col-12 col-md-4">
              <q-input v-model="probe.timeout_ms" label="Per-target timeout (ms)" type="number" dense filled min="1" />
            </div>
            <div class="col-12 col-md-4">
              <q-input v-model="probe.gap_ms" label="Gap between targets (ms)" type="number" dense filled min="1" />
            </div>
            <div class="col-12 text-caption text-grey">Saving re-arms a waiting loop immediately, so a new interval applies without waiting out the old delay. A pass already running finishes on the values it started with; saved values apply from the next pass.</div>
            <div class="col-12">
              <q-btn color="primary" label="Save" :loading="busy" @click="saveProbeSettings" />
            </div>
          </q-card-section>
        </q-card>
      </template>

      <template v-if="section === 'settings'">
        <q-card flat bordered>
          <q-card-section class="row q-col-gutter-md">
            <div class="col-12 col-md-6">
              <q-input v-model="settings.app_name" label="Dashboard name" dense filled />
            </div>
            <div class="col-12 col-md-6">
              <q-input v-model="settings.admin_path" label="Admin panel path" dense filled
                hint="Starts with /, no whitespace, query or fragment. Changing it moves the admin URL; update your bookmark." />
            </div>
            <div class="col-12 text-caption text-grey">The dashboard publishes the current path on GET /api/state, so its Admin button always follows a change.</div>
            <div class="col-12">
              <q-btn color="primary" label="Save" :loading="busy" @click="saveSettings" />
            </div>
          </q-card-section>
        </q-card>
      </template>

      <template v-if="section === 'log'">
        <!-- Solid negative, like the icon delete below: flat red text measured 2.92:1 on the night
             surface, while white on #C10015 is 6.41:1 in both themes. -->
        <q-btn color="negative" icon="mdi-trash-can" label="Clear log" class="q-mb-md"
          :disable="audit.length === 0" @click="clearLog" />
        <q-list bordered separator>
          <q-item v-for="entry in audit" :key="entry.id">
            <q-item-section>
              <div>{{ entry.action }}</div>
              <div class="text-caption text-grey">{{ entry.entity }} {{ entry.entity_id ?? "" }} — {{ entry.detail ?? "" }}</div>
            </q-item-section>
          </q-item>
        </q-list>
      </template>
    </div>
  </q-page>
</template>

<style scoped>
.login { display: flex; justify-content: center; margin-top: 12vh; }
.login-card { width: 380px; }
.server-dialog, .tab-dialog { width: 340px; }
.tile-row { display: flex; flex-wrap: wrap; gap: 12px; }
.mini { width: 300px; }
.mini-icon { font-size: 28px; height: 28px; width: 28px; object-fit: contain; }
.icon-thumb { height: 40px; width: 40px; object-fit: contain; }
.grow { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
</style>
