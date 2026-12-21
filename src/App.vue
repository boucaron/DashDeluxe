<script setup>
// Root component: loads state, shows the tab bar and tile grid, or the admin panel at its path.

import { computed, onMounted, ref } from "vue";
import { useQuasar } from "quasar";
import TileCard from "./components/TileCard.vue";
import AdminPanel from "./admin/AdminPanel.vue";
import * as api from "./api.js";

const notify = useQuasar();
const state = ref(null);
const activeTab = ref(0);

// The admin path is published by the API, so this only picks which view to show; access is the session.
const isAdmin = computed(() => window.location.pathname === (state.value?.admin_path ?? "/panel"));

onMounted(load);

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
      </q-toolbar>
    </q-header>

    <q-page-container>
      <AdminPanel v-if="isAdmin" :state="state" @changed="load" />

      <q-page v-else-if="state" padding>
        <q-tabs v-model="activeTab" dense class="bg-grey-2">
          <q-tab v-for="(tab, index) in state.tabs" :key="tab.id" :name="index" :label="tab.label" />
        </q-tabs>

        <div v-if="state.tabs.length" class="grid">
          <TileCard v-for="tile in tilesOf(state.tabs[activeTab]?.id)" :key="tile.id" :tile="tile" />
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
