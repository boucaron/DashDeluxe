<script setup>
// Root component: loads state, shows the tab bar and tile grid, or the admin panel at its path.

import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from "vue";
import { useQuasar } from "quasar";
import TileCard from "./components/TileCard.vue";
import { toggleTheme } from "./theme.js";
import * as api from "./api.js";

// The admin panel is the only consumer of the 173 KB generated icon list (icon-picker.js), so it
// is loaded as its own chunk on first render of the admin view instead of shipping to every
// dashboard visitor. Dynamic imports of same-origin chunks are allowed by the strict CSP.
const AdminPanel = defineAsyncComponent(() => import("./admin/AdminPanel.vue"));

const notify = useQuasar();
const state = ref(null);
const activeTab = ref(0);
// Reactive dark state, so the toggle icon follows $q.dark without extra wiring.
const darkMode = computed(() => notify.dark.isActive);

// The browser percent-encodes non-ASCII characters in location.pathname, so decoding it first
// lets a legacy stored admin_path with non-ASCII characters (saved before the server rejected
// them) still match; a malformed % sequence is kept as-is, since decodeURIComponent throws.
function normalizedPathname() {
  const raw = window.location.pathname;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Not valid percent-encoding: compare the raw form.
  }
  return decoded.replace(/\/+$/, "");
}

// The admin path is published by the API, so this only picks which view to show; access is the
// session. The API stores admin_path without trailing slashes, and the pathname is stripped the
// same way, so visiting /panel/ opens the panel like /panel does.
const isAdmin = computed(() => normalizedPathname() === (state.value?.admin_path ?? "/panel"));

// The probe loop re-checks tile statuses every probe_interval_s (default 300 s, shared/probe-limits.js), so
// polling every 60 s while the tab is visible catches a fresh pass without asking the server more
// often than the data can change: at most one probe pass is missed between two polls.
const POLL_INTERVAL_MS = 60_000;

let pollTimer = null;

function armPolling() {
  if (pollTimer !== null) return; // a visible tab keeps one timer; never stack
  pollTimer = setInterval(() => {
    if (document.visibilityState === "visible") load();
  }, POLL_INTERVAL_MS);
}

function disarmPolling() {
  if (pollTimer === null) return;
  clearInterval(pollTimer);
  pollTimer = null;
}

function onVisibilityChange() {
  if (document.visibilityState === "visible") {
    load(); // refresh whatever the probe loop changed while the tab was away
    armPolling();
  } else {
    disarmPolling(); // a hidden tab polls nothing
  }
}

onMounted(() => {
  load();
  document.addEventListener("visibilitychange", onVisibilityChange);
  if (document.visibilityState === "visible") armPolling();
});

onUnmounted(() => {
  document.removeEventListener("visibilitychange", onVisibilityChange);
  disarmPolling();
});

async function load() {
  try {
    state.value = await api.getState();
    if (activeTab.value >= (state.value?.tabs.length ?? 0)) activeTab.value = 0;
  } catch (error) {
    notify.notify({ type: "negative", message: error.message });
  }
}

function tilesOf(tabId) {
  return (state.value?.tiles ?? []).filter((tile) => tile.tab_id === tabId);
}
</script>

<template>
  <q-layout view="hHh lpR fFf">
    <q-header elevated v-if="state && !isAdmin">
      <q-toolbar>
        <q-toolbar-title>{{ state.app_name }}</q-toolbar-title>
        <!-- href, not `to`: no vue-router is installed, so Quasar drops `to` and renders a dead button. -->
        <q-btn flat icon="mdi-cog" label="Admin" :href="state.admin_path" />
        <q-btn flat :icon="darkMode ? 'mdi-weather-sunny' : 'mdi-weather-night'"
          :aria-label="darkMode ? 'Switch to day mode' : 'Switch to night mode'"
          :title="darkMode ? 'Switch to day mode' : 'Switch to night mode'"
          @click="toggleTheme" />
      </q-toolbar>
    </q-header>

    <q-page-container>
      <AdminPanel v-if="isAdmin" :state="state" @changed="load" />

      <q-page v-else-if="state" padding>
        <q-tabs v-model="activeTab" dense class="bg-grey-2">
          <q-tab v-for="(tab, index) in state.tabs" :key="tab.id" :name="index" :label="tab.label" />
        </q-tabs>

        <div v-if="state.tabs.length" class="grid">
          <!-- The probe switch arrives with the tiles, from the same payload: while the loop is paused
               the tiles render no status, so a paused dashboard cannot show a stale result. -->
          <TileCard v-for="tile in tilesOf(state.tabs[activeTab]?.id)" :key="tile.id" :tile="tile"
            :probe-enabled="state.probe_enabled" />
        </div>
        <q-banner v-else class="text-grey">No tabs yet. Open Admin to add one.</q-banner>
      </q-page>

      <q-page v-else padding>
        <q-linear-progress indeterminate color="grey" />
      </q-page>
    </q-page-container>
  </q-layout>
</template>

<style scoped>
.grid { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 20px; }
</style>

<style>
/* Quasar flips the page and dark-aware components at night, but its colour utilities are fixed
   light-mode colours marked !important (.bg-grey-2 = #f5f5f5), q-tabs has no dark variant, and
   body--dark/.q-dark only set non-important backgrounds — so the night counterpart of the tab
   strips (the dashboard bar and the admin bar share this class) must outrank the utility itself.
   Tab text and the active indicator need nothing: .q-tab inherits colour and the indicator uses
   currentColor, so both follow body.body--dark's #fff once the strip is dark. */
body.body--dark .bg-grey-2 { background-color: var(--q-dark) !important; }

/* Quasar's text utilities are fixed the same way: .text-grey stays #9e9e9e in day mode, where it
   measures 2.68:1 on white — below WCAG AA for normal text — on every secondary-text surface (tile
   server lines, admin captions, the empty-tab banner). One named value keeps them all readable:
   #666 by day (5.74:1 on white), and night unchanged at Quasar's own #9e9e9e (6.29:1+ on dark).
   The body-prefixed selector outranks the !important utility, so no template carries a second class. */
:root { --dd-secondary-text: #666; }
body.body--dark { --dd-secondary-text: #9e9e9e; }
body .text-grey { color: var(--dd-secondary-text) !important; }
</style>
